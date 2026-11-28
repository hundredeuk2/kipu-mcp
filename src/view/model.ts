import { z } from 'zod';

const stamp = z.string().refine(s => Number.isFinite(Date.parse(s)), 'Invalid timestamp');
const link = z.string().nullable().optional();
export const graphSchema = z.object({
  version: z.literal(1), minor: z.number().optional(), root: z.string(), generated_at: stamp,
  works: z.array(z.object({id:z.string(),purpose:z.string(),status:z.enum(['active','paused','blocked','done','dropped']),parent:link,replaced_by:link,next_action:z.string(),waiting_on_user:z.string().optional(),created_at:stamp,updated_at:stamp,top_level_confirmed:z.boolean().optional(),last_event_at:stamp.nullable().optional(),parent_linked_late:z.boolean().optional(),needs_update:z.array(z.string()).optional()}).passthrough()),
  decisions: z.array(z.object({id:z.string(),work:z.string(),choice:z.string(),reason:z.string(),decided_by:z.enum(['user','agent']),provenance:z.enum(['user·log','user·manual','user·unconfirmed','user·unverified','agent']),status:z.enum(['current','superseded']),supersedes:link,superseded_by:link,created_at:stamp,alternatives:z.array(z.string()).optional(),evidence:z.array(z.object({client:z.string(),session:z.string().nullable().optional(),message:z.string().nullable().optional(),quote:z.string().optional()}).passthrough())}).passthrough()),
  events:z.array(z.object({at:stamp,kind:z.string(),work:z.string(),ref:link,from:z.string().nullable(),to:z.string(),reason:z.string(),client:z.string()}).passthrough()),
  coverage:z.object({ledger_started_at:stamp.nullable().optional(),generated_at:stamp.optional(),last_record_at:stamp.nullable().optional(),files_read:z.number().nonnegative().optional(),entries_skipped:z.array(z.object({path:z.string(),reason:z.string(),count:z.number().int().nonnegative()})).optional(),files_skipped:z.array(z.object({path:z.string(),reason:z.string()})).optional(),truncated:z.object({works:z.number(),decisions:z.number(),events:z.number()}).optional()}).passthrough().optional(),
  activity:z.array(z.object({date:z.string(),commits:z.number().nonnegative(),commits_linked:z.number().nonnegative(),ledger_events:z.number().nonnegative()}).passthrough()).optional(),
  compactions:z.array(z.object({at:stamp,client:z.string(),works:z.array(z.string()).optional(),trigger:z.enum(['auto','manual']).nullable(),tokens_before:z.number().nullable(),tokens_after:z.number().nullable()}).passthrough()).optional(),
}).passthrough();
export type GoalGraph = z.infer<typeof graphSchema>;
export type Filter = 'all' | 'active' | 'decisions';

/** Self-contained so the exact same projection runs in the map page and unit tests. */
export function projectGraph(g:GoalGraph, filter:Filter, expanded:string[], now=Date.now()) {
  const supported=new Set(['work_created','status_changed','next_changed','parent_changed','decision_recorded','decision_superseded','purpose_changed','replaced_by_changed','top_level_changed']);
  const works=new Map(g.works.map(w=>[w.id,w]));
  const decisions=new Map(g.decisions.map(d=>[d.id,d]));
  const active=new Set<string>();
  for(const w of g.works.filter(w=>w.status==='active')) {
    let id:string|undefined=w.id;const seen=new Set<string>();
    while(id && !seen.has(id)) {seen.add(id);active.add(id);id=works.get(id)?.parent??undefined;}
  }
  const visible=new Set(filter==='active'?active:expanded);
  const rows=g.events.map((e,index)=>({e,index,w:works.get(e.work),d:e.ref?decisions.get(e.ref):undefined})).filter(r=>supported.has(r.e.kind)&&visible.has(r.e.work)&&(filter!=='decisions'||r.e.kind.startsWith('decision_'))).sort((a,b)=>Date.parse(a.e.at)-Date.parse(b.e.at)||a.index-b.index);
  if(filter!=='active')for(const w of g.works.filter(w=>!visible.has(w.id))){
    rows.push({e:{at:w.created_at,kind:'folded',work:w.id,ref:null,from:null,to:'',reason:'',client:''},index:-1-g.works.indexOf(w),w,d:undefined});
  }
  rows.sort((a,b)=>Date.parse(a.e.at)-Date.parse(b.e.at)||a.index-b.index);
  // Reuse lanes only when lifetimes do not overlap. No done-to-parent merge is inferred.
  const lanes=new Map<string,number>(), slots:{start:number;end:number}[][]=[];
  const pending=new Set(g.works.map(w=>w.id));
  const times=new Map<string,{start:number;end:number}>();
  for(const w of g.works) {
    const events=g.events.filter(e=>supported.has(e.kind)&&e.work===w.id).map(e=>Date.parse(e.at));
    times.set(w.id,{start:Math.min(Date.parse(w.created_at),...events),end:['done','dropped'].includes(w.status)?Math.max(Date.parse(w.updated_at),...events):Infinity});
  }
  function place(id:string,seen:Set<string>) {
    if(!pending.has(id)||seen.has(id))return;seen.add(id);
    const w=works.get(id)!;if(w.parent&&works.has(w.parent))place(w.parent,seen);
    const interval=times.get(id)!;let lane=w.parent&&lanes.has(w.parent)?lanes.get(w.parent)!+1:0;
    while(slots[lane]?.some(s=>s.start<=interval.end&&interval.start<=s.end))lane++;
    (slots[lane]??=[]).push(interval);lanes.set(id,lane);pending.delete(id);
  }
  for(const w of [...g.works].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)))place(w.id,new Set());
  const stale=g.works.filter(w=>{
    if(!['active','blocked'].includes(w.status)||!w.last_event_at)return false;
    const t=Date.parse(w.last_event_at);
    // Daily activity cannot locate a commit within the same day: only later days count.
    return now-t>3*86400000 || !!g.activity?.some(a=>a.commits>0&&a.date>w.last_event_at!.slice(0,10));
  }).map(w=>w.id);
  return {rows,defaultExpanded:[...active],stale,lanes:Object.fromEntries(lanes),laneCount:slots.length,ignoredEvents:g.events.filter(e=>!supported.has(e.kind)).length};
}

export function parseGraph(value:unknown):GoalGraph {
  const g=graphSchema.parse(value);
  if(g.coverage&&'activity_unavailable' in g.coverage){
    const reason=g.coverage.activity_unavailable;
    g.coverage.activity_unavailable=['git_not_found','not_a_repository','unsafe_repository','git_timeout','git_failed'].includes(String(reason))?reason:'git_failed';
  }
  for(const list of [g.works,g.decisions])if(new Set(list.map(x=>x.id)).size!==list.length)throw Error('Duplicate graph id');
  return g;
}
