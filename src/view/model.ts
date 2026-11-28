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
export function parseGraph(value:unknown):GoalGraph {
  const g=graphSchema.parse(value);
  if(g.coverage&&'activity_unavailable' in g.coverage){
    const reason=g.coverage.activity_unavailable;
    g.coverage.activity_unavailable=['git_not_found','not_a_repository','unsafe_repository','git_timeout','git_failed'].includes(String(reason))?reason:'git_failed';
  }
  for(const list of [g.works,g.decisions])if(new Set(list.map(x=>x.id)).size!==list.length)throw Error('Duplicate graph id');
  return g;
}
