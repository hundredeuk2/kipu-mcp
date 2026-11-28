// The map page's interactions: record values enter the DOM only through textContent.
export const clientScript=String.raw`
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;};
const works=new Map(graph.works.map(w=>[w.id,w])),decisions=new Map(graph.decisions.map(d=>[d.id,d]));
const layout=layoutGoalMap(graph),selectedWorks=new Set(graph.works.map(w=>w.id));
let filter='all',lastTrigger=null;
const needsUpdate=w=>Array.isArray(w.needs_update)&&w.needs_update.includes('closed_with_old_next');
const badge=(label,cls='')=>el('span',label,'badge '+cls);
const appendPair=(dl,label,value,missing)=>{if(value==null||[copy.notRecorded,copy.noNext,copy.noReason,copy.noEvidence].includes(value)){missing.push(label);return;}dl.append(el('dt',label),el('dd',value));};
const actor=(event,decision)=>decision?(decision.decided_by==='user'?(copy.ownerLabels[decision.provenance]||copy.hoverHuman):copy.hoverAI):(copy.clients[event?.client]||event?.client||copy.notRecorded);
const kind=node=>nodeLabel(node,graph,copy).kind;
const data=node=>{const event=node.eventIndex===null?null:graph.events[node.eventIndex];return {work:works.get(node.work),event,decision:event?.ref?decisions.get(event.ref):null};};
const title=node=>nodeLabel(node,graph,copy).title;
const readableTime=value=>value?value.slice(5,16).replace('T',' '):copy.notRecorded;
const goalPath=id=>{const path=[],seen=new Set();let current=id;while(current){if(seen.has(current)||!works.has(current)){path.unshift(copy.pathUnknown);break;}seen.add(current);const work=works.get(current);path.unshift(current);if(!work.parent){if(!work.top_level_confirmed)path.unshift(copy.pathUnknown);break;}current=work.parent;}return path.join(' › ');};
function hideTooltip(){$('tooltip').hidden=true;}
function tooltip(node,button){
 const record=data(node),tip=$('tooltip');tip.replaceChildren(el('strong',title(node,record).slice(0,100)),el('p',kind(node)),el('p',readableTime(node.at)+' · '+(node.kind==='work_current'?copy.snapshot:actor(record.event,record.decision))));
 if(node.uncertain)tip.append(el('p',node.kind==='transition_missing'?copy.transitionMissing:["work_created","parent_changed"].includes(node.kind)?copy.hoverLate:copy.hoverStale));
 if(["work_created","parent_changed"].includes(node.kind)&&record.work.parent&&Date.parse(works.get(record.work.parent)?.created_at)>Date.parse(record.work.created_at))tip.append(el('p',copy.parentNewer));
 if(node.kind==="work_current"){tip.append(el("p",copy.statuses[record.work.status]));if(record.work.waiting_on_user&&!['done','dropped'].includes(record.work.status))tip.append(el('p',copy.waitingOnYou+': '+record.work.waiting_on_user));if(needsUpdate(record.work))tip.append(el('p',copy.closedOldNext));}
 if(record.decision?.superseded_by){const next=decisions.get(record.decision.superseded_by);tip.append(el("p",copy.successor+" "+record.decision.superseded_by+" · "+(next?.choice||"").slice(0,40)));}
 if(node.kind==="parent_changed")tip.append(el("p",record.work.id+": "+(record.event.from||copy.unlinked)+" → "+(record.event.to||copy.unlinked)));
 tip.hidden=false;const r=button.getBoundingClientRect();tip.style.left=Math.max(12,Math.min(innerWidth-tip.offsetWidth-12,r.right+12))+'px';tip.style.top=Math.max(12,Math.min(innerHeight-tip.offsetHeight-12,r.top))+'px';
 button.setAttribute('aria-describedby','tooltip');
}
function closeDetail(){ $('detail').hidden=true;lastTrigger?.focus({preventScroll:true});hideTooltip(); }
function openDetail(node,trigger){
 hideTooltip();$('info').hidden=true;$('info-toggle').setAttribute('aria-expanded','false');
 const missing=[];const pair=(dl,label,value)=>appendPair(dl,label,value,missing);
 const {work,event,decision}=data(node),panel=$('detail');panel.replaceChildren();panel.hidden=false;lastTrigger=[...$('map').querySelectorAll('.node')].find(b=>b.dataset.node===node.id)||$('info-toggle');
 const header=el('header');header.append(el('h2',copy.detail));const close=el('button',copy.close);close.id='detail-close';close.onclick=closeDetail;header.append(close);panel.append(header,el('h3',title(node,{work,event,decision})));
 if(decision){panel.append(badge(actor(event,decision),decision.decided_by==='user'?'user':'agent'),...(decision.provenance==='agent'?[]:[badge(copy.provenanceLabels[decision.provenance]||decision.provenance)]));if(decision.provenance==='user·log')panel.append(el('p',copy.provenanceNote,'muted'));}
 const dl=el('dl');pair(dl,copy.work,work.id);pair(dl,copy.purpose,work.purpose);pair(dl,copy.status,copy.statuses[work.status]);pair(dl,copy.parent,work.parent||(work.top_level_confirmed?copy.top:copy.unlinked));pair(dl,copy.next,work.next_action||copy.noNext);pair(dl,copy.lastRecord,work.last_event_at??work.updated_at);if(work.parent&&Date.parse(works.get(work.parent)?.created_at)>Date.parse(work.created_at))pair(dl,copy.parentNewer,works.get(work.parent).created_at);
 if(work.replaced_by)pair(dl,copy.replacement,work.replaced_by);
 if(node.kind==='transition_missing')pair(dl,copy.at,copy.transitionMissing);
 if(node.kind==='ledger_start')pair(dl,copy.at,node.at||copy.notRecorded);
 if(event){pair(dl,copy.at,event.at);pair(dl,copy.client,actor(event,null));pair(dl,copy.from,event.from);if(event.to!==title(node,{work,event,decision}))pair(dl,copy.to,event.to);if(!decision||event.reason!==decision.reason)pair(dl,copy.reason,event.reason||copy.noReason);}
 if(decision){pair(dl,copy.reason,decision.reason||copy.noReason);pair(dl,copy.alternatives,decision.alternatives?.length?decision.alternatives.join('\n'):copy.notRecorded);pair(dl,copy.provenance,decision.provenance);if(decision.supersedes)pair(dl,copy.supersedes,decision.supersedes);if(decision.superseded_by)pair(dl,copy.successor,decision.superseded_by);}
 panel.append(dl);
 if(decision){panel.append(el('h2',copy.quote));if(!decision.evidence.length)missing.push(copy.quote);for(const ev of decision.evidence){if(ev.quote)panel.append(el('blockquote',ev.quote));else missing.push(copy.quote);const ids=el('dl');pair(ids,copy.client,copy.clients[ev.client]||ev.client);pair(ids,copy.session,ev.session);pair(ids,copy.message,ev.message);panel.append(ids);}panel.append(el('p',copy.logLocation,'muted'));}
 if(missing.length){const section=el('details',undefined,'missing-fields'),values=el('dl');section.append(el('summary',copy.missingFields+' ('+missing.length+')'));for(const label of missing)values.append(el('dt',label),el('dd',copy.notRecorded));section.append(values);panel.append(section);}
 panel.scrollTop=0;panel.focus({preventScroll:true});
}
// Git-graph colours: one per lane, so a branch reads as one line from where it starts to where it merges or stops.
const palette=['#4c8dff','#e0529c','#3fb950','#f0883e','#a371f7','#2bb5b5','#d4a72c'];
const colorAt=x=>palette[Math.max(0,Math.round((x-layout.left)/layout.laneWidth))%palette.length];
function draw(){
 const map=$('map');map.replaceChildren();map.style.width=layout.width+'px';map.style.height=layout.height+'px';
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('width',layout.width);svg.setAttribute('height',layout.height);svg.setAttribute('viewBox','0 0 '+layout.width+' '+layout.height);svg.setAttribute('aria-hidden','true');
 for(const edge of layout.edges){if(!selectedWorks.has(edge.from)&&!selectedWorks.has(edge.to)&&edge.kind!=='supersession')continue;const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('class',edge.kind);path.dataset.from=edge.from;path.dataset.to=edge.to;if(edge.kind!=='supersession')path.style.stroke=colorAt(edge.kind==='merge'?edge.x1:edge.x2);path.setAttribute('d',(edge.kind==='supersession'||(edge.kind==='uncertain'&&edge.x1===edge.x2))?'M '+edge.x1+' '+edge.y1+' C '+(edge.x1-28)+' '+edge.y1+', '+(edge.x2-28)+' '+edge.y2+', '+edge.x2+' '+edge.y2:'M '+edge.x1+' '+edge.y1+' C '+edge.x1+' '+((edge.y1+edge.y2)/2)+', '+edge.x2+' '+((edge.y1+edge.y2)/2)+', '+edge.x2+' '+edge.y2);svg.append(path);}
 for(const c of layout.compactions)for(const [a,b] of c.xs?c.xs.map(x=>[x-12,x+12]):[[layout.left-16,layout.textX-8]]){const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('class','compaction');path.setAttribute('d','M '+a+' '+c.y+' H '+b);svg.append(path);}
 map.append(svg);
 const headLabel=(id,cls)=>{const w=works.get(id),chars=[...w.purpose];const label=el('span',id+' · '+chars.slice(0,20).join('')+(chars.length>20?'…':''),'stem-label '+cls);label.dataset.work=id;label.tabIndex=0;const summarize=()=>{const tip=$('tooltip');tip.replaceChildren(el('p',goalPath(id),'goal-path'),el('strong',id+' · '+w.purpose),el('p',copy.summaryDecisions+graph.decisions.filter(d=>d.work===id&&d.status==='superseded').length),el('p',copy.summaryTransitions+(graph.events.filter(e=>e.work===id&&e.kind==='replaced_by_changed'&&e.to).length||layout.transitions.filter(t=>t.from===id).length)),el('p',copy.summaryParents+graph.events.filter(e=>e.work===id&&e.kind==='parent_changed').length));if(needsUpdate(w))tip.append(el('p',copy.needsUpdate+' · '+copy.closedOldNext));tip.hidden=false;const r=label.getBoundingClientRect();tip.style.left=Math.max(12,Math.min(innerWidth-tip.offsetWidth-12,r.left))+'px';tip.style.top=Math.max(12,Math.min(innerHeight-tip.offsetHeight-12,r.bottom+8))+'px';};label.onmouseenter=summarize;label.onfocus=summarize;label.onmouseleave=hideTooltip;label.onblur=hideTooltip;return label;};
 // the text column: one row per record, right of every lane (a name never covers a line)
 const rows=new Map();const rowAt=(id,y,x)=>{if(rows.has(id))return rows.get(id);const row=el('div',undefined,'row');row.style.left=layout.textX+'px';row.style.top=y+'px';row.style.setProperty('--lane',colorAt(x));map.append(row);rows.set(id,row);return row;};

 for(const node of layout.nodes){const record=data(node);if(!selectedWorks.has(node.work))continue;if(filter==='decisions'&&!record.decision)continue;if(filter==='active'&&record.work.status!=='active')continue;
  const b=el('button',undefined,'node'+(record.decision?.decided_by==='agent'?' agent':'')+(node.uncertain?' uncertain':'')+(layout.transitions.some(t=>t.from===node.work&&node.order>t.order)?' former':'')+(record.decision?.superseded_by?' superseded':'')+(node.kind==='work_current'?' endpoint state-'+record.work.status+(node.current?' current':''):''));
  b.dataset.node=node.id;b.dataset.work=node.work;b.style.left=node.x+'px';b.style.top=node.y+'px';b.setAttribute('aria-label',title(node,record)+' · '+kind(node));b.setAttribute('aria-pressed','false');
  if(node.kind==='work_current'&&record.work.waiting_on_user&&!['done','dropped'].includes(record.work.status)){b.append(el('span','?','waiting-mark'));b.setAttribute('aria-label',b.getAttribute('aria-label')+' · '+copy.waitingOnYou+' · '+record.work.waiting_on_user);}
  if(node.kind==='work_current'&&needsUpdate(record.work)){b.append(el('span','!','needs-update-mark'));b.setAttribute('aria-label',b.getAttribute('aria-label')+' · '+copy.needsUpdate+' · '+copy.closedOldNext);}
  b.onmouseenter=()=>tooltip(node,b);b.onmouseleave=hideTooltip;b.onfocus=()=>tooltip(node,b);b.onblur=hideTooltip;b.onclick=()=>{for(const other of map.querySelectorAll('.node'))other.setAttribute('aria-pressed','false');b.setAttribute('aria-pressed','true');openDetail(node,b);};b.style.setProperty('--lane',colorAt(node.x));map.append(b);
  const row=rowAt(node.id,node.y,node.x);row.append(el('span',kind(node)+' · '+title(node,record).slice(0,90),'row-text'),el('span',readableTime(node.at),'row-time'));row.onclick=e=>{if(!e.target.classList.contains('stem-label'))b.click();};
 }
 for(const c of layout.compactions){const row=rowAt('compaction-'+c.index,c.y,layout.left);row.classList.add('compaction-row');row.append(el('span',copy.compacted+' · '+compactionLabel(graph.compactions[c.index],copy),'row-text'),el('span',readableTime(c.at),'row-time'));}
 for(const head of layout.heads)if(selectedWorks.has(head.work))rowAt(head.node,head.y,head.x).prepend(headLabel(head.work,'start-label'));
 if(!layout.nodes.length)map.append(el('p',copy.empty,'empty'));
 for(const b of document.querySelectorAll('[data-filter]'))b.setAttribute('aria-pressed',String(b.dataset.filter===filter));
}
function info(open){$('info').hidden=!open;$('info-toggle').setAttribute('aria-expanded',String(open));hideTooltip();if(open){$('detail').hidden=true;$('info-close').focus();}else $('info-toggle').focus();}
$('info-toggle').onclick=()=>info($('info').hidden);$('info-close').onclick=()=>info(false);
for(const w of graph.works.filter(w=>w.status==='active')){const b=el('button',undefined,'current-card');b.append(el('strong',w.purpose),el('p',copy.active),el('p',copy.next+': '+w.next_action));b.onclick=()=>openDetail(layout.nodes.find(n=>n.id==='work-'+w.id),b);$('current').append(b);}
if(!$('current').children.length)$('current').append(el('p',copy.noActive));
for(const a of graph.activity??[]){const before=!!graph.coverage?.ledger_started_at&&a.date<graph.coverage.ledger_started_at.slice(0,10),gap=!before&&a.commits>0&&a.ledger_events===0;const day=el('p',a.date+' · '+a.commits+' '+copy.commits+' · '+a.ledger_events+' '+copy.ledgerEvents+' · '+copy.linked+': '+a.commits_linked,'day'+(before?' before-ledger':gap?' gap':''));if(before||gap)day.append(el('span',' · '+(before?copy.beforeLedger:copy.gap)));$('activity-strip').append(day);}
if(!graph.activity)$('activity-strip').append(el('p',copy.activityReasons[graph.coverage?.activity_unavailable]||copy.activityUnknown));
if(!graph.coverage?.ledger_started_at)$('activity-strip').append(el('p',copy.startUnknown));
const ordered=[],seen=new Set();function visit(w,depth){if(seen.has(w.id))return;seen.add(w.id);ordered.push({w,depth});for(const child of graph.works.filter(c=>c.parent===w.id))visit(child,depth+1);}for(const w of graph.works.filter(w=>!w.parent||!works.has(w.parent)))visit(w,0);for(const w of graph.works)visit(w,0);
for(const {w,depth} of ordered){const b=el('button',(depth?'↳ ':'')+w.id,'branch');b.style.marginLeft=Math.min(depth*12,100)+'px';b.style.width='calc(100% - '+Math.min(depth*12,100)+'px)';b.setAttribute('aria-expanded','true');b.append(el('span',copy.statuses[w.status]+' · '+(w.parent|| (w.top_level_confirmed?copy.top:copy.unlinked))));if(w.parent_linked_late)b.append(el('span',copy.late));if(layout.transitions.some(t=>t.from===w.id&&!t.at))b.append(el('span',copy.transitionMissing));b.onclick=()=>{selectedWorks.has(w.id)?selectedWorks.delete(w.id):selectedWorks.add(w.id);b.setAttribute('aria-expanded',String(selectedWorks.has(w.id)));draw();};$('branch-list').append(b);}
for(const b of document.querySelectorAll('[data-filter]'))b.onclick=()=>{filter=b.dataset.filter;draw();};
$('expand').onclick=()=>{for(const w of graph.works)selectedWorks.add(w.id);filter='all';draw();};
$('collapse').onclick=()=>{selectedWorks.clear();for(const w of graph.works.filter(w=>w.status==='active')){let key=w.id;const visited=new Set();while(key&&!visited.has(key)){visited.add(key);selectedWorks.add(key);key=works.get(key)?.parent;}}filter='all';draw();};
$('theme').onchange=e=>{if(e.target.value==='auto')delete document.documentElement.dataset.theme;else document.documentElement.dataset.theme=e.target.value;};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(!$('detail').hidden)closeDetail();else if(!$('info').hidden)info(false);hideTooltip();}});
function refreshTooltip(){const b=document.activeElement;const name=document.querySelector('.stem-label:hover')||(b?.classList.contains('stem-label')?b:null);if(name){name.onfocus();return;}if(b?.classList.contains('node')&&$('detail').hidden&&$('info').hidden){const n=layout.nodes.find(n=>n.id===b.dataset.node);if(n)tooltip(n,b);}else hideTooltip();}
const scrollHint=el('div','↔','scroll-cue');scrollHint.setAttribute('aria-label',copy.scrollMore);document.body.append(scrollHint);const updateCue=()=>{const sc=$('map-scroll');scrollHint.hidden=sc.scrollWidth<=sc.clientWidth;scrollHint.textContent=sc.scrollLeft<2?copy.moreRight:sc.scrollLeft+sc.clientWidth>=sc.scrollWidth-2?copy.moreLeft:copy.moreBoth;};$('map-scroll').addEventListener('scroll',()=>{refreshTooltip();updateCue();});addEventListener('resize',updateCue);requestAnimationFrame(updateCue);addEventListener('resize',refreshTooltip);draw();
`;
