import type { GoalGraph } from './model.ts';

/** Pure geometry of the goal map: lanes, rows and lines. Times are never inferred for missing transitions. */
export function layoutGoalMap(g:GoalGraph, now=Date.now()) {
  // Git-graph proportions: one compact row per record, narrow lanes reused once a branch has ended.
  const ROW=32,LANE=24,LEFT=56;
  const known=new Set(['work_created','status_changed','next_changed','parent_changed','decision_recorded','decision_superseded','purpose_changed','replaced_by_changed','top_level_changed']);
  const works=new Map(g.works.map(w=>[w.id,w]));
  // a goal link or top-level mark written with the work itself (the creating call stamps them with the work's own
  // creation time) is part of its creation row; one set by a later call, even a second later, keeps its row
  const atCreation=(e:GoalGraph['events'][number])=>{const w=works.get(e.work);return !!w&&((e.kind==='parent_changed'&&!e.from&&!!e.to&&!w.parent_linked_late)||(e.kind==='top_level_changed'&&(!e.from||e.from==='false')&&e.to==='true'))&&Date.parse(e.at)===Date.parse(w.created_at);};
  const readable=g.events.map((e,index)=>({e,index})).filter(r=>known.has(r.e.kind)&&works.has(r.e.work));
  const events=readable.filter(r=>!atCreation(r.e));
  const outgoing=new Map<string,string>();
  for(const w of g.works)if(w.status==='dropped'&&w.replaced_by&&works.has(w.replaced_by)&&w.replaced_by!==w.id)outgoing.set(w.id,w.replaced_by);
  const terminal=(id:string)=>{const seen=new Set<string>();while(outgoing.has(id)&&!seen.has(id)){seen.add(id);id=outgoing.get(id)!;}return id;};
  // Invalid cycles remain independent; do not invent a current winner.
  for(const id of outgoing.keys()){let next=outgoing.get(id);const seen=new Set([id]);while(next&&!seen.has(next)){seen.add(next);next=outgoing.get(next);}if(next)for(const key of seen)outgoing.delete(key);}
  const groups=new Map<string,string[]>();
  for(const w of g.works){const key=terminal(w.id);groups.set(key,[...(groups.get(key)??[]),w.id]);}
  const transitions=[...outgoing].map(([from,to])=>{
    const found=events.filter(r=>r.e.work===from&&r.e.kind==='replaced_by_changed'&&r.e.to===to).sort((a,b)=>Date.parse(b.e.at)-Date.parse(a.e.at))[0];
    const last=Math.max(Date.parse(works.get(from)!.created_at),...events.filter(r=>r.e.work===from).map(r=>Date.parse(r.e.at)));
    return {from,to,eventIndex:found?.index??null,at:found?.e.at??null,order:found?Date.parse(found.e.at):last+0.5,x:0,y:0};
  });
  const byFrom=new Map(transitions.map(t=>[t.from,t])),byTo=new Map(transitions.map(t=>[t.to,t]));
  const lanes=new Map<string,number>(),side=new Map<string,number>();let nextLane=0;
  const onSide=(id:string,time:number)=>{const before=byTo.get(id),after=byFrom.get(id);return !!((before&&time<before.order)||(after&&time>after.order));};
  const base=(id:string)=>LEFT+lanes.get(terminal(id))!*LANE;
  const position=(id:string,time:number)=>onSide(id,time)?LEFT+side.get(id)!*LANE:base(id);
  type Node={id:string;work:string;eventIndex:number|null;kind:string;at:string|null;order:number;x:number;y:number;current:boolean;uncertain:boolean};
  const nodes:Node[]=events.map(r=>({id:'event-'+r.index,work:r.e.work,eventIndex:r.index,kind:r.e.kind,at:r.e.at,order:Date.parse(r.e.at),x:0,y:0,current:false,uncertain:false}));
  for(const t of transitions)if(t.eventIndex===null)nodes.push({id:'transition-'+t.from,work:t.from,eventIndex:null,kind:'transition_missing',at:null,order:t.order,x:0,y:0,current:false,uncertain:true});
  for(const w of g.works){const live=!outgoing.has(w.id)&&['active','blocked'].includes(w.status);const order=Math.max(Date.parse(w.created_at),...events.filter(r=>r.e.work===w.id).map(r=>Date.parse(r.e.at)),byTo.get(w.id)?.order??0,byFrom.get(w.id)?.order??0,live?Date.parse(g.generated_at):0)+1;
    nodes.push({id:'work-'+w.id,work:w.id,eventIndex:null,kind:'work_current',at:live?g.generated_at:w.last_event_at??w.updated_at,order,x:0,y:0,current:!outgoing.has(w.id),uncertain:false});}
  // The origin (git's initial commit): one point under the main goal's lane, at the ledger's earliest stored time,
  // so the oldest branch grows out of it instead of out of an empty line end.
  const rootKey=[...groups.keys()].filter(k=>!works.get(k)?.parent||!works.has(works.get(k)!.parent!)).sort((a,b)=>Number(!!works.get(b)?.top_level_confirmed)-Number(!!works.get(a)?.top_level_confirmed)||Math.min(...nodes.filter(n=>groups.get(a)!.includes(n.work)).map(n=>n.order))-Math.min(...nodes.filter(n=>groups.get(b)!.includes(n.work)).map(n=>n.order)))[0];
  if(rootKey&&nodes.length){const first=Math.min(...nodes.map(n=>n.order));nodes.push({id:'start',work:rootKey,eventIndex:null,kind:'ledger_start',at:g.coverage?.ledger_started_at??null,order:first-1,x:0,y:0,current:false,uncertain:false});}
  const gaps=(g.activity??[]).filter(a=>!!g.coverage?.ledger_started_at&&a.date>=g.coverage.ledger_started_at.slice(0,10)&&a.commits>0&&a.ledger_events===0).map(a=>({date:a.date,order:Date.parse(a.date+'T12:00:00Z'),y:0}));
  // where an agent's context was compacted, while the ledger existed: a marker row of its own, like a gap
  const started=g.coverage?.ledger_started_at?Date.parse(g.coverage.ledger_started_at):-Infinity;
  // xs: the lanes of the works the compacted session wrote to (null: a producer that does not say, so across the map)
  const compactions=(g.compactions??[]).map((c,index)=>({index,at:c.at,order:Date.parse(c.at),y:0,xs:null as number[]|null})).filter(c=>c.order>=started);
  const ordered=[...nodes,...gaps,...compactions].sort((a,b)=>a.order-b.order);
  const historyTop=LEFT;
  ordered.forEach((n,i)=>{n.y=historyTop+i*ROW;});
  // Lanes: each trunk (a goal and the goals that replaced it) and each side branch takes the leftmost lane that is
  // free for its whole span, right of the lane it branches from. Spans include where children branch off and merge.
  const firstOf=(id:string)=>nodes.filter(n=>n.work===id).sort((a,b)=>a.order-b.order)[0]!;
  const endOf=(id:string)=>nodes.find(n=>n.id==='work-'+id)!;
  const spans=new Map<string,{lo:number;hi:number;parent:string|null}>();
  const grow=(key:string,y:number,parent:string|null=null)=>{const s=spans.get(key);if(s){s.lo=Math.min(s.lo,y);s.hi=Math.max(s.hi,y);}else spans.set(key,{lo:y,hi:y,parent});};
  for(const [key,ids] of groups){const parent=works.get(key)?.parent;grow(key,firstOf(key).y,parent&&works.has(parent)&&terminal(parent)!==key?'trunk:'+terminal(parent):null);
    for(const id of ids)for(const n of nodes)if(n.work===id){if(n.id!=='start'&&onSide(id,n.order))grow('side:'+id,n.y,'trunk:'+key);else grow(key,n.y);}}
  for(const t of transitions){const y=nodes.find(n=>t.eventIndex===null?n.id==='transition-'+t.from:n.eventIndex===t.eventIndex)!.y;grow(terminal(t.from),y);if(spans.has('side:'+t.from))grow('side:'+t.from,y);}
  for(const w of g.works){if(!w.parent||!works.has(w.parent))continue;const p=terminal(w.parent),first=firstOf(w.id),pEnd=endOf(w.parent);
    grow(p,first.order>pEnd.order?pEnd.y:first.y-ROW);const end=endOf(w.id);if(w.status==='done'&&!outgoing.has(w.id)&&pEnd.y>=end.y+ROW)grow(p,end.y+ROW);}
  const taken:{lane:number;lo:number;hi:number}[]=[];
  const pending=[...spans].map(([k,s])=>({key:k.startsWith('side:')?k:'trunk:'+k,...s}));
  const laneOf=new Map<string,number>();
  // oldest first, but never before the lane it branches from (a cut cycle has no placed parent: it starts anywhere)
  while(pending.length){const ready=pending.filter(s=>!s.parent||laneOf.has(s.parent)||!pending.some(o=>o.key===s.parent));
    const s=(ready.length?ready:pending).sort((a,b)=>a.lo-b.lo)[0]!;pending.splice(pending.indexOf(s),1);
    let lane=s.parent&&laneOf.has(s.parent)?laneOf.get(s.parent)!+1:0;
    while(taken.some(t=>t.lane===lane&&t.lo<=s.hi+ROW/2&&s.lo<=t.hi+ROW/2))lane++;
    taken.push({lane,lo:s.lo,hi:s.hi});laneOf.set(s.key,lane);nextLane=Math.max(nextLane,lane+1);}
  for(const [k,lane] of laneOf){if(k.startsWith('side:'))side.set(k.slice(5),lane);else lanes.set(k.slice(6),lane);}
  for(const id of groups.keys())if(!lanes.has(id))lanes.set(id,nextLane++);
  for(const w of g.works)if((byFrom.has(w.id)||byTo.has(w.id))&&!side.has(w.id))side.set(w.id,nextLane++);
  for(const n of nodes){n.x=n.id==='start'?base(n.work):position(n.work,n.order);const w=works.get(n.work)!;n.uncertain=n.uncertain||(!!w.parent_linked_late&&['work_created','parent_changed'].includes(n.kind))||(n.kind==='work_current'&&['active','blocked'].includes(w.status)&&!!w.last_event_at&&(now-Date.parse(w.last_event_at)>3*86400000||!!g.activity?.some(a=>a.commits>0&&a.date>w.last_event_at!.slice(0,10))));}
  // only where the work itself runs at that moment: a lane reused by another work is not this session's
  for(const c of compactions){const ids=g.compactions![c.index]!.works;if(ids?.length)c.xs=[...new Set(ids.filter(id=>works.has(id)&&firstOf(id).order<=c.order&&c.order<=endOf(id).order).map(id=>position(id,c.order)))].sort((a,b)=>a-b);}
  for(const t of transitions){const fork=nodes.find(n=>t.eventIndex===null?n.id==='transition-'+t.from:n.eventIndex===t.eventIndex)!;t.x=base(t.from);t.y=fork.y;fork.x=t.x;}
  type Edge={from:string;to:string;x1:number;y1:number;x2:number;y2:number;kind:string};
  const edges:Edge[]=[];
  // Undated heads show today's structure; dated records follow below them.
  // Staggered heads leave the label to their right clear of every later lane.
  const heads=g.works.map(w=>{const first=nodes.filter(n=>n.work===w.id).sort((a,b)=>a.order-b.order)[0]!;return {work:w.id,node:first.id,x:first.x,y:0};}).sort((a,b)=>a.x-b.x);
  heads.forEach(h=>{const incoming=byTo.get(h.work);if(incoming?.at===null&&h.x===base(h.work))h.x=LEFT+side.get(h.work)!*LANE;});
  const parentLinks=g.works.flatMap(w=>{
    if(!w.parent||!works.has(w.parent))return [];
    const parent=works.get(w.parent)!;
    const linked=events.filter(r=>r.e.work===w.id&&r.e.kind==='parent_changed'&&r.e.to===w.parent).sort((a,b)=>Date.parse(b.e.at)-Date.parse(a.e.at))[0];
    const first=nodes.filter(n=>n.work===w.id).sort((a,b)=>a.order-b.order)[0]!;
    const child=linked?nodes.find(n=>n.eventIndex===linked.index)!:w.parent_linked_late?nodes.find(n=>n.id==='work-'+w.id)!:first;
    const parentCreatedLater=Date.parse(parent.created_at)>Date.parse(w.created_at);
    const late=!!w.parent_linked_late||parentCreatedLater;
    // Attach at the relationship event's time, not at the parent's previous event.
    // A missing event remains an explicitly undated dotted link after both known starts.
    const parentFirst=nodes.filter(n=>n.work===parent.id).sort((a,b)=>a.order-b.order)[0]!;
    const y=linked?child.y:Math.max(child.y,parentFirst.y);
    return [{from:parent.id,to:w.id,x1:position(parent.id,child.order),y1:y,x2:position(w.id,child.order),y2:y,kind:late?'parent-late':'parent',eventIndex:linked?.index??null,at:linked?.e.at??(late?null:w.created_at),order:child.order,parentCreatedLater}];
  });
  const branches=parentLinks.map(link=>{
    const first=nodes.filter(n=>n.work===link.to).sort((a,b)=>a.order-b.order)[0]!;
    const parentEnd=nodes.find(n=>n.id==='work-'+link.from)!;
    const afterEnd=first.order>parentEnd.order,order=afterEnd?parentEnd.order:first.order-0.5;
    return {from:link.from,to:link.to,x1:position(link.from,order),y1:afterEnd?parentEnd.y:first.y-ROW,x2:first.x,y2:first.y,order,kind:link.kind==='parent-late'?'structure-unrecorded':'parent'};
  });
  // A finished work merges back into its goal one row after it ends (a dropped one just stops).
  const merges=parentLinks.flatMap(link=>{const w=works.get(link.to)!,end=nodes.find(n=>n.id==='work-'+link.to)!,parentEnd=nodes.find(n=>n.id==='work-'+link.from)!;
    if(w.status!=='done'||outgoing.has(w.id)||parentEnd.y<end.y+ROW)return [];const order=end.order+0.5;
    return [{from:link.to,to:link.from,x1:end.x,y1:end.y,x2:position(link.from,order),y2:end.y+ROW,order,kind:'merge'}];});
  for(const w of g.works){const route=nodes.filter(n=>n.work===w.id).map(n=>({x:n.x,y:n.y,order:n.order,id:n.id}));const incoming=byTo.get(w.id),head=heads.find(h=>h.work===w.id)!;
    if(incoming)route.push({x:incoming.x,y:incoming.y,order:incoming.order,id:'fork-'+incoming.from});
    for(const branch of branches)if(branch.from===w.id)route.push({x:branch.x1,y:branch.y1,order:branch.order,id:'parent-start-'+branch.to});
    for(const merge of merges)if(merge.to===w.id)route.push({x:merge.x2,y:merge.y2,order:merge.order,id:'merge-'+merge.from});
    route.sort((a,b)=>a.order-b.order||a.y-b.y);
    for(let i=1;i<route.length;i++){const a=route[i-1]!,b=route[i]!,old=byFrom.get(w.id),pre=incoming&&b.order<=incoming.order;
      const parentLink=parentLinks.find(l=>l.to===w.id),unrecordedUntil=parentLink?.kind==='parent-late'?(parentLink.at?Date.parse(parentLink.at):Infinity):Date.parse(w.created_at);
      // dotted only up to the moment the structure was recorded: records written in that same moment are solid
      const missingConnector=incoming?.at===null&&(a.id==='fork-'+incoming.from||b.id==='fork-'+incoming.from);
      edges.push({from:w.id,to:w.id,x1:a.x,y1:a.y,x2:b.x,y2:b.y,kind:missingConnector?'uncertain':pre?'preparation':old&&a.order>=old.order?'former':a.order<unrecordedUntil&&b.order<=unrecordedUntil?'structure-unrecorded':a.x===base(w.id)&&b.x===base(w.id)?(works.get(terminal(w.id))?.parent?'life':'trunk'):'life'});}
  }
  edges.push(...branches,...merges);
  for(const d of g.decisions)if(d.supersedes){const a=nodes.find(n=>n.eventIndex!==null&&g.events[n.eventIndex]?.ref===d.supersedes),b=nodes.find(n=>n.eventIndex!==null&&g.events[n.eventIndex]?.ref===d.id);if(a&&b)edges.push({from:d.supersedes,to:d.id,x1:a.x,y1:a.y,x2:b.x,y2:b.y,kind:'supersession'});}
  const mainGoals=[...groups.keys()].filter(key=>!works.get(key)?.parent||!works.has(works.get(key)!.parent!));
  // Cut the solid trunk underneath gap markers instead of painting dashes on a solid line.
  for(const gap of gaps)for(const key of mainGoals){
    const x=base(key),low=gap.y-22,high=gap.y+22;
    for(let i=edges.length-1;i>=0;i--){const e=edges[i]!;if(e.kind==='trunk'&&e.x1===x&&e.x2===x&&e.y1<high&&e.y2>low){edges.splice(i,1);if(e.y1<low)edges.push({...e,y2:low});if(e.y2>high)edges.push({...e,y1:high});}}
    edges.push({from:key,to:key,x1:x,y1:low,x2:x,y2:high,kind:'gap'});
  }
  // Reflect geometry as a whole: event order, forks and dotted intervals stay intact.
  const bottom=historyTop+Math.max(0,ordered.length-1)*ROW+LEFT;
  for(const node of nodes)node.y=bottom-node.y;
  for(const edge of edges){edge.y1=bottom-edge.y1;edge.y2=bottom-edge.y2;}
  for(const link of parentLinks){link.y1=bottom-link.y1;link.y2=bottom-link.y2;}
  for(const transition of transitions)transition.y=bottom-transition.y;
  for(const gap of gaps)gap.y=bottom-gap.y;
  for(const c of compactions)c.y=bottom-c.y;
  // One label beside each work's latest point, not its undated origin.
  for(const head of heads){const latest=nodes.filter(n=>n.work===head.work).sort((a,b)=>b.order-a.order)[0]!;head.node=latest.id;head.x=latest.x;head.y=latest.y;}

  const textX=LEFT+Math.max(1,nextLane)*LANE;
  return {nodes,edges,transitions,parentLinks,heads,gaps,compactions,mainGoals,lanes:Object.fromEntries([...lanes].map(([id,lane])=>[id,LEFT+lane*LANE])),laneWidth:LANE,left:LEFT,textX,width:Math.max(320,textX+640),height:Math.max(240,historyTop+ordered.length*ROW+LEFT),ignoredEvents:g.events.length-readable.length};
}
