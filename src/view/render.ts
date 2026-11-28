import { createHash } from 'node:crypto';
import { copy } from './copy.ts';
import { clientScript } from './client.ts';
import { styles } from './styles.ts';
import { parseGraph } from './model.ts';
import { layoutGoalMap } from './layout.ts';
import { compactionLabel, nodeLabel } from './labels.ts';
export const escapeHtml=(text:unknown)=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const scriptJson=(value:unknown)=>JSON.stringify(value).replace(/[<>&\u2028\u2029]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
export function renderGoalMap(input:unknown):string {
 const graph=parseGraph(input),h=escapeHtml,c=copy;
 const script=`const graph=${scriptJson(graph)};const copy=${scriptJson(copy)};const layoutGoalMap=${layoutGoalMap.toString().replace(/[ \t]+$/gm,'')};const nodeLabel=${nodeLabel.toString().replace(/[ \t]+$/gm,'')};const compactionLabel=${compactionLabel.toString().replace(/[ \t]+$/gm,'')};\n${clientScript}`;
 const hash=createHash('sha256').update(script).digest('base64');
 const cov=graph.coverage,source=cov?{...cov,...(cov.activity_unavailable?{activity_unavailable:c.activityReasons[cov.activity_unavailable as keyof typeof c.activityReasons]}:{})}:cov;
 // what open works wait for the person to answer: above the map, drawn without the script
 const asks=graph.works.filter(w=>w.waiting_on_user&&!['done','dropped'].includes(w.status));
 const waiting=asks.length?`<section id="waiting" aria-label="${h(c.waitingOnYou)}"><strong>${h(c.waitingOnYou)}</strong><ul>${asks.map(w=>`<li><span class="waiting-work">${h(w.id)}</span> ${h(w.waiting_on_user)}</li>`).join('')}</ul></section>`:'';
 const stat=(label:string,value:unknown)=>`<span>${h(label)} <strong>${h(value??c.unknown)}</strong></span>`;
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${h(c.title)} · ${h(graph.root)}</title><style>${styles}</style></head><body>
 <button id="info-toggle" aria-controls="info" aria-expanded="false">${h(c.info)}</button>
 <main id="map-scroll" tabindex="-1" aria-label="${h(c.title)}">${waiting}<div id="map"></div></main>
 <div id="tooltip" role="tooltip" hidden></div>
 <aside id="info" hidden aria-label="${h(c.info)}"><header><h1>${h(c.title)}</h1><button id="info-close">${h(c.back)}</button></header><p>${h(graph.root)}</p><p>${h(c.graphHelp)}</p>
 <label>${h(c.theme)} <select id="theme"><option value="auto">${h(c.auto)}</option><option value="light">${h(c.light)}</option><option value="dark">${h(c.dark)}</option></select></label>
 <section class="coverage">${stat(c.generated,graph.generated_at)}${stat(c.lastRecord,cov?.last_record_at)}${stat(c.read,cov?.files_read)}${stat(c.skipped,cov?.files_skipped?.length)}${stat(c.entriesSkipped,cov?.entries_skipped?.reduce((sum,e)=>sum+e.count,0))}${stat(c.truncated,cov?.truncated?cov.truncated.works+cov.truncated.decisions+cov.truncated.events:undefined)}${stat(c.unsupported,layoutGoalMap(graph).ignoredEvents)}<details><summary>${h(c.source)}</summary><pre>${h(JSON.stringify(source??{},null,2))}</pre></details></section>
 <section><h2>${h(c.current)}</h2><div id="current"></div></section>
 <section><h2>${h(c.activity)}</h2><div id="activity-strip"></div><p>${h(c.activityNote)}</p></section>
 <nav class="toolbar">${(['all','active','decisions'] as const).map(k=>`<button data-filter="${k}" aria-pressed="${k==='all'}">${h(k==='active'?c.activeFilter:c[k])}</button>`).join('')}<button id="expand">${h(c.expand)}</button><button id="collapse">${h(c.collapse)}</button></nav>
 <section><h2>${h(c.branches)}</h2><div id="branch-list"></div></section><section><h2>${h(c.legend)}</h2><p>${h(c.simpleLegend)}</p><p>${h(c.gapLegend)}</p><p>${h(c.compactionLegend)}</p><p>${h(c.legendNote)}</p><p>${h(c.exportNote)}</p></section></aside>
 <aside id="detail" hidden role="dialog" aria-modal="false" aria-label="${h(c.detail)}" tabindex="-1"></aside><script>${script}</script></body></html>`;
}
