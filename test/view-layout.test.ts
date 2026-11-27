import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {describe,it,expect} from 'vitest';
import {parseGraph} from '../src/view/model.ts';
import {layoutGoalMap} from '../src/view/layout.ts';
import {PKG_DIR} from './helpers.ts';
const fixture=async(name:string)=>parseGraph(JSON.parse(await readFile(join(PKG_DIR,'test/fixtures/graph-v1',name+'.json'),'utf8')));
describe('202 replacement geometry',()=>{
 it('puts newest records above older records and names the latest point',async()=>{
  const m=layoutGoalMap(await fixture('goal-chain'));const dated=[...m.nodes].sort((a,b)=>a.order-b.order);for(let i=1;i<dated.length;i++)expect(dated[i]!.y).toBeLessThanOrEqual(dated[i-1]!.y);
  for(const h of m.heads){const latest=m.nodes.filter(n=>n.work===h.work).sort((a,b)=>b.order-a.order)[0]!;expect([h.node,h.x,h.y]).toEqual([latest.id,latest.x,latest.y]);}
 });
 it('links a later-created parent at the latest parent_changed time on both trunks',async()=>{
  const g=await fixture('goal-late-parent'),m=layoutGoalMap(g),link=m.parentLinks[0]!;
  expect(link).toMatchObject({from:'A',to:'child',kind:'parent-late',parentCreatedLater:true,at:'2026-11-24T10:00:00+09:00'});
  const event=m.nodes.find(n=>n.eventIndex===link.eventIndex)!;expect(link.y1).toBe(event.y);expect(link.y2).toBe(event.y);expect(link.x1).toBe(m.lanes.A);expect(link.x2).toBe(m.lanes.child);
  const first=m.nodes.filter(n=>n.work==='child').sort((a,b)=>a.order-b.order)[0]!;
  expect(m.edges.some(e=>e.from==='A'&&e.to==='child'&&e.y2===first.y&&e.kind==='structure-unrecorded')).toBe(true);
  const prelink=m.edges.filter(e=>e.from==='child'&&e.to==='child'&&e.y2>=event.y);expect(prelink.length).toBeGreaterThanOrEqual(2);expect(prelink.every(e=>e.kind==='structure-unrecorded')).toBe(true);
 });
 it('branches at the oldest child point and never extends a stopped parent above its endpoint',async()=>{
  for(const dropped of [false,true]){const g=await fixture('goal-child');g.activity=[];if(dropped){const root=g.works.find(w=>w.id==='root')!;root.status='dropped';root.last_event_at=root.created_at;g.events=g.events.filter(e=>e.work!=='root'||e.kind==='work_created');}
  const m=layoutGoalMap(g);for(const id of ['A','B']){const first=m.nodes.filter(n=>n.work===id).sort((a,b)=>a.order-b.order)[0]!;expect(m.edges.some(e=>e.from==='root'&&e.to===id&&e.x2===first.x&&e.y2===first.y)).toBe(true);}
  for(const w of g.works){const end=m.nodes.find(n=>n.id==='work-'+w.id)!;for(const edge of m.edges.filter(e=>e.from===w.id&&e.to===w.id))expect(Math.min(edge.y1,edge.y2)).toBeGreaterThanOrEqual(end.y);}}
 });
 for(const [name,last] of [['goal-replacement','B'],['goal-chain','C'],['goal-child','B']] as const)it(name+' forks at the recorded event and continues on the final goal',async()=>{
  const g=await fixture(name),map=layoutGoalMap(g);expect(map.transitions).toHaveLength(name==='goal-chain'?2:1);
  for(const t of map.transitions){const event=map.nodes.find(n=>n.eventIndex===t.eventIndex)!;expect(t.at).toBe(g.events[t.eventIndex!]!.at);expect([t.x,t.y]).toEqual([event.x,event.y]);expect(t.x).toBe(map.lanes[last]);
   expect(map.edges.some(e=>e.from===t.to&&((e.x1===t.x&&e.y1===t.y)||(e.x2===t.x&&e.y2===t.y)))).toBe(true);
   const old=map.nodes.find(n=>n.id==='work-'+t.from)!;expect(old.x).toBeGreaterThan(t.x);expect(old.current).toBe(false);
  }
  expect(map.nodes.find(n=>n.id==='work-'+last)!.y).toBeLessThan(map.transitions.at(-1)!.y);expect(map.nodes.find(n=>n.id==='work-'+last)).toMatchObject({current:true,x:map.lanes[last]});if(name!=='goal-child')expect(map.lanes[last]).toBe(56);else expect(map.lanes.root).toBeLessThan(map.lanes[last]!);
 });
 it('reads like a git graph: branches curve off one row below, finished work merges back, ended lanes are reused',async()=>{
  const g=await fixture('goal-child'),at=(d:string)=>'2026-11-'+d+'T10:00:00+09:00';g.activity=[];
  const work=(id:string,status:string,parent:string|null,created:string,last:string)=>({...g.works[0]!,id,purpose:id,status,parent,next_action:'',created_at:at(created),updated_at:at(last),last_event_at:at(last),top_level_confirmed:!parent,parent_linked_late:false,replaced_by:null});
  const ev=(w:string,kind:string,d:string,to='')=>({...g.events[0]!,work:w,kind,at:at(d),from:null,to,ref:null});
  g.works=[work('root','active',null,'20','25') as never,work('C','done',null,'21','22') as never,work('D','active',null,'23','24') as never];g.works[1]!.parent='root';g.works[2]!.parent='root';
  g.events=[ev('root','work_created','20'),ev('C','work_created','21'),ev('C','status_changed','22','done'),ev('D','work_created','23'),ev('D','next_changed','24','다음'),ev('root','next_changed','25','다음')] as never;g.decisions=[];
  const m=layoutGoalMap(g),first=(id:string)=>m.nodes.filter(n=>n.work===id).sort((a,b)=>a.order-b.order)[0]!,row=m.nodes[1]!.y-m.nodes[0]!.y; // the step to the next newer row (negative: newest on top)
  for(const id of ['C','D']){const f=first(id),fork=m.edges.find(e=>e.from==='root'&&e.to===id)!;expect([fork.x1,fork.y1,fork.x2,fork.y2]).toEqual([m.lanes.root,f.y-row,f.x,f.y]);} // the fork starts one row older on the goal
  const end=m.nodes.find(n=>n.id==='work-C')!,merge=m.edges.find(e=>e.kind==='merge')!;expect(merge).toMatchObject({from:'C',to:'root',x1:end.x,y1:end.y,x2:m.lanes.root,y2:end.y+row});
  expect(m.edges.some(e=>e.kind==='merge'&&e.from==='D')).toBe(false); // active: not merged
  const start=m.nodes.find(n=>n.kind==='ledger_start')!;expect(start).toMatchObject({work:'root',x:m.lanes.root,y:Math.max(...m.nodes.map(n=>n.y))}); // the origin, under everything
  expect(first('D').x).toBe(first('C').x);expect(m.lanes.root).toBeLessThan(first('C').x); // C ended before D started: one lane
 });
 it('does not invent transition times; retains pre-existing target history',async()=>{
  const g=await fixture('goal-missing-transition'),m=layoutGoalMap(g),t=m.transitions[0]!;expect(t.at).toBeNull();expect(t.eventIndex).toBeNull();expect(m.nodes.find(n=>n.kind==='transition_missing')!.y).toBeLessThan(m.nodes.find(n=>n.work==='A'&&n.eventIndex!==null)!.y);expect(m.edges.some(e=>e.from==='B'&&e.kind==='uncertain')).toBe(true);expect(m.edges.some(e=>e.from==='B'&&e.kind==='trunk')).toBe(true);
  const known=layoutGoalMap(await fixture('goal-replacement'));expect(known.edges.some(e=>e.kind==='preparation')).toBe(true);
 });
 it('preserves independent history and puts post-start gaps on the trunk without a solid underlay',async()=>{
  const m=layoutGoalMap(await fixture('goal-no-replacement'));expect(m.transitions).toEqual([]);expect(m.gaps.map(g=>g.date)).toEqual(['2026-11-24']);
  for(const gap of m.edges.filter(e=>e.kind==='gap'))expect(m.edges.some(e=>e.kind==='trunk'&&e.x1===gap.x1&&Math.min(e.y1,e.y2)<Math.max(gap.y1,gap.y2)&&Math.max(e.y1,e.y2)>Math.min(gap.y1,gap.y2))).toBe(false);
 });
});
