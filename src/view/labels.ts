import type { GoalGraph } from './model.ts';

type LabelCopy = { ledgerStart:string; transitionMissing:string; currentRecord:string; kinds:Record<string,string> };

/**
 * A map row's kind and title. Self-contained like layoutGoalMap: the browser runs this same source (render.ts
 * inlines it), and every other host (the terminal rows in text.ts) imports it, so a row reads the same everywhere.
 */
export function nodeLabel(node:{kind:string;work:string;eventIndex:number|null}, g:GoalGraph, c:LabelCopy) {
  const work=g.works.find(w=>w.id===node.work),event=node.eventIndex===null?null:g.events[node.eventIndex];
  const decision=event?.ref?g.decisions.find(d=>d.id===event.ref):undefined;
  const kind=node.kind==='ledger_start'?c.ledgerStart:node.kind==='transition_missing'?c.transitionMissing:node.kind==='work_current'?c.currentRecord:(c.kinds[node.kind]??node.kind);
  const replacement=node.kind==='replaced_by_changed'?(g.works.find(w=>w.id===event?.to)?.purpose||event?.to):null;
  // an open work's current point says what to do now (its next action); its purpose is on its creation row
  const now=node.kind==='work_current'&&work&&!['done','dropped'].includes(work.status)?work.next_action:'';
  const title=node.kind==='ledger_start'?g.root:decision?.choice||replacement||now||(node.kind==='work_current'||node.kind==='work_created'?work?.purpose:event?.to)||work?.purpose||node.work;
  return {kind,title};
}
