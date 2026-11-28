// The goal map as terminal text: the layout (layoutGoalMap), turned from pixels into cells.
// One node row per record, newest on top, and a connector row between two node rows where a line turns or where
// two records of one lane follow each other.
// Each lane is two cells wide: the lane's own glyph, then a filler that carries a horizontal line to the right.

import { copy as viewCopy } from './copy.ts';
import { compactionLabel, nodeLabel } from './labels.ts';
import type { layoutGoalMap } from './layout.ts';
import type { GoalGraph } from './model.ts';

/** One cell of the graph part of a row: a glyph and the lane whose colour it takes. */
export interface MapCell { text:string; lane:number|null }
/** `ref`: the record behind the point, for the CLI's `show` (a decision's id, else its work's id); none on a marker row. */
export interface MapNode { work:string|null; kind:string; label:string; title:string; at:string|null; lane:number|null; glyph:string|null; head:boolean; waiting?:string; ref?:string; refKind?:'decision'|'work' }
export interface MapRow { kind:'node'|'link'; cells:MapCell[]; node?:MapNode|null }
/** What an open work waits for the person to answer: shown above the map, not only on the work's row. */
export interface MapWaiting { work:string; ask:string; lane:number|null }
export interface TextMap { lanes:number; rows:MapRow[]; waiting:MapWaiting[] }

type Layout = ReturnType<typeof layoutGoalMap>;
type Cell = { dirs:Set<string>; solid:boolean; dotted:boolean; lane:number|null };

const GLYPH:Record<string,string> = { '':' ', ud:'│', lr:'─', dr:'╭', dl:'╮', ur:'╰', ul:'╯', udr:'├', udl:'┤', dlr:'┬', ulr:'┴', udlr:'┼', u:'│', d:'│', l:'─', r:'─' };
const DOTTED = new Set(['structure-unrecorded','uncertain','preparation','former','gap','parent-late']);

function glyph(c:Cell) {
  const key=['u','d','l','r'].filter(d=>c.dirs.has(d)).join('');
  if(c.dotted&&!c.solid){
    if(key==='ud'||key==='u'||key==='d')return '┆';
    if(key==='lr'||key==='l'||key==='r')return '┄';
  }
  return GLYPH[key]??'┼';
}

export function textGraph(layout:Layout, graph:GoalGraph, copy:typeof viewCopy=viewCopy):TextMap {
  const { left, laneWidth } = layout;
  const laneOf=(x:number)=>Math.round((x-left)/laneWidth);
  const points=[...layout.nodes.map(n=>n.y),...layout.gaps.map(g=>g.y),...layout.compactions.map(c=>c.y)];
  if(!points.length)return {lanes:0,rows:[],waiting:[]};
  const top=Math.min(...points),step=32;
  const rowOf=(y:number)=>Math.round((y-top)/step);
  const rowCount=Math.max(...points.map(rowOf))+1;
  const laneCount=Math.max(1,...layout.nodes.map(n=>laneOf(n.x)+1),...layout.edges.flatMap(e=>[laneOf(e.x1)+1,laneOf(e.x2)+1]));

  // grid[2r] is node row r, grid[2r+1] the connector row below it
  const grid:Cell[][]=Array.from({length:rowCount*2},()=>Array.from({length:laneCount*2},()=>({dirs:new Set<string>(),solid:false,dotted:false,lane:null})));
  const mark=(gr:number,col:number,dirs:string[],kind:string,lane:number)=>{
    const c=grid[gr]?.[col];
    if(!c)return;
    for(const d of dirs)c.dirs.add(d);
    if(DOTTED.has(kind))c.dotted=true;else c.solid=true;
    if(c.lane===null)c.lane=lane;
  };
  const vertical=(lane:number,fromGr:number,toGr:number,kind:string)=>{
    for(let gr=fromGr;gr<=toGr;gr++)mark(gr,lane*2,gr===fromGr?['d']:gr===toGr?['u']:['u','d'],kind,lane);
  };

  for(const e of layout.edges){
    if(e.kind==='supersession')continue; // decision-to-decision arcs: a detail, not the shape
    let a={lane:laneOf(e.x1),row:rowOf(e.y1)},b={lane:laneOf(e.x2),row:rowOf(e.y2)};
    if(a.row>b.row)[a,b]=[b,a]; // a on top
    const color=e.kind==='merge'?laneOf(e.x1):laneOf(e.x2);
    if(a.lane===b.lane){if(a.row!==b.row)vertical(a.lane,a.row*2,b.row*2,e.kind);continue;}
    if(a.row===b.row)continue; // a same-row link has no line to draw in text
    // up from the lower end on its own lane, then turn in the connector row under the top row
    const turn=a.row*2+1;
    vertical(b.lane,turn,b.row*2,e.kind);
    const [lo,hi]=a.lane<b.lane?[a.lane,b.lane]:[b.lane,a.lane];
    for(let col=lo*2;col<=hi*2;col++){
      const dirs:string[]=[];
      if(col>lo*2)dirs.push('l');
      if(col<hi*2)dirs.push('r');
      mark(turn,col,dirs,e.kind,col%2===0?col/2:color);
    }
    mark(turn,a.lane*2,['u'],e.kind,a.lane);
    mark(a.row*2,a.lane*2,['d'],e.kind,a.lane);
  }

  const works=new Map(graph.works.map(w=>[w.id,w]));
  const nodeAt=new Map<number,MapNode>();
  for(const n of layout.nodes){
    const work=works.get(n.work);
    const {kind:label,title}=nodeLabel(n,graph,copy);
    // an active or blocked work that has gone quiet (no record for days, or commits on a later day) is hollow
    const end=work?.status==='done'?'■':work?.status==='dropped'?'✕':n.current&&(work?.status==='active'||work?.status==='blocked')?(n.uncertain?'○':'◉'):'●';
    const mark=n.kind==='ledger_start'?'◆':n.kind==='work_current'?end:n.uncertain?'○':'●';
    const event=n.eventIndex===null?undefined:graph.events[n.eventIndex];
    const isDecision=!!(event?.kind.startsWith('decision_')&&event.ref);
    const ref=n.kind==='ledger_start'?undefined:isDecision?event!.ref!:n.work;
    nodeAt.set(rowOf(n.y),{work:n.work,kind:n.kind,label:n.kind==='work_current'&&work?copy.statuses[work.status]:label,title,at:n.at,lane:laneOf(n.x),glyph:mark,head:false,...(ref?{ref,refKind:isDecision?'decision' as const:'work' as const}:{})});
  }
  const waiting:MapWaiting[]=[];
  for(const h of layout.heads){
    const node=nodeAt.get(rowOf(h.y));
    if(!node||node.work!==h.work)continue;
    node.head=true;
    const w=works.get(h.work);
    if(w?.waiting_on_user&&!['done','dropped'].includes(w.status)){node.waiting=w.waiting_on_user;waiting.push({work:w.id,ask:w.waiting_on_user,lane:node.lane});}
  }
  for(const g of layout.gaps)nodeAt.set(rowOf(g.y),{work:null,kind:'gap',label:copy.gap,title:g.date,at:null,lane:null,glyph:null,head:false});
  const marked=new Map<number,Set<number>|null>();
  for(const c of layout.compactions){marked.set(rowOf(c.y),c.xs?new Set(c.xs.map(laneOf)):null);const x=graph.compactions![c.index]!;nodeAt.set(rowOf(c.y),{work:null,kind:'compaction',label:copy.compacted,title:compactionLabel(x,copy),at:c.at,lane:null,glyph:null,head:false});}

  const rows:MapRow[]=[];
  for(let gr=0;gr<grid.length;gr++){
    const isNode=gr%2===0,line=grid[gr]!;
    const node=isNode?nodeAt.get(gr/2):undefined;
    // a connector row with only straight lines adds nothing, except between two records of one lane: without it
    // the two nodes sit on adjacent rows with no line between them
    if(!isNode&&line.every(c=>!c.dirs.has('l')&&!c.dirs.has('r'))){
      const above=nodeAt.get((gr-1)/2),below=nodeAt.get((gr+1)/2),lane=above?.lane;
      if(!(above?.glyph&&below?.glyph&&lane!=null&&below.lane===lane&&line[lane*2]?.dirs.has('u')))continue;
    }
    const cells=line.map((c,col):MapCell=>{
      // a compaction row crosses the lanes of what its session wrote with a dashed mark (┄┼┄); other lanes run on
      if(node?.kind==='compaction'){
        const lanes=marked.get(gr/2),vertical=c.dirs.has('u')||c.dirs.has('d');
        if(lanes===null)return vertical?{text:glyph(c),lane:c.lane??col/2}:{text:'┄',lane:null};
        const near=[col/2,(col-1)/2,(col+1)/2].find(l=>Number.isInteger(l)&&lanes?.has(l));
        if(near!==undefined)return col%2===0?{text:vertical?'┼':'┄',lane:near}:{text:'┄',lane:near};
      }
      if(node?.glyph&&node.lane!==null&&col===node.lane*2)return {text:node.glyph,lane:node.lane};
      if(col%2===1)return {text:c.dirs.has('l')||c.dirs.has('r')?glyph({...c,dirs:new Set(['l','r'])}):' ',lane:c.lane};
      return {text:glyph(c),lane:c.lane??col/2};
    });
    rows.push(isNode?{kind:'node',cells,node:node??null}:{kind:'link',cells});
  }
  return {lanes:laneCount,rows,waiting};
}
