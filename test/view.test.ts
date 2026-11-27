import { readFile, writeFile } from 'node:fs/promises';
import { Ledger, readUsage, summarizeUsage } from '../src/core/index.ts';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe,it,expect } from 'vitest';
import { parseGraph,projectGraph } from '../src/view/model.ts';
import { escapeHtml,renderGoalMap,scriptJson } from '../src/view/render.ts';
import { makeWorld,PKG_DIR } from './helpers.ts';
const exec=promisify(execFile);
const fixture=async(name='changes')=>parseGraph(JSON.parse(await readFile(join(PKG_DIR,'test/fixtures/graph-v1',name+'.json'),'utf8')));

describe('goal map projection',()=>{
 it('expands active work and ancestors; folds completed and dropped work',async()=>{
  const g=await fixture(),p=projectGraph(g,'all',[]);expect(p.defaultExpanded).toEqual(['product','files']);
  const visible=projectGraph(g,'all',p.defaultExpanded);expect(visible.rows.filter(r=>r.e.kind!=='folded').every(r=>['product','files'].includes(r.e.work))).toBe(true);
  expect(projectGraph(g,'all',g.works.map(w=>w.id)).rows).toHaveLength(g.events.length);
  expect(projectGraph(g,'decisions',g.works.map(w=>w.id)).rows.every(r=>r.e.kind.startsWith('decision_'))).toBe(true);
  expect(projectGraph(g,'active',g.works.map(w=>w.id)).rows).toHaveLength(visible.rows.filter(r=>r.e.kind!=='folded').length);
 });
 it('retains typed relations, uncertain roots, and stale / late metadata',async()=>{
  const g=await fixture();expect(g.works.find(w=>w.id==='unlinked')!.top_level_confirmed).toBe(false);
  const p=projectGraph(g,'all',g.works.map(w=>w.id),Date.parse(g.generated_at));expect(p.stale).toContain('files');
  expect(p.lanes.product).not.toEqual(p.lanes.files);expect(p.rows.find(r=>r.e.to==='done')!.e.kind).toBe('status_changed');
  expect(g.works.find(w=>w.id==='database')!.replaced_by).toBe('files');expect(g.decisions[1]!.supersedes).toBe('d-sql');
 });
 it('uses later-day commits conservatively, accepts v1 and rejects invalid input',async()=>{
  const g=await fixture();g.works[0]!.last_event_at='2026-11-25T10:00:00+09:00';g.activity=[{date:'2026-11-25',commits:1,commits_linked:0,ledger_events:0}];
  expect(projectGraph(g,'all',[],Date.parse('2026-11-26T10:00:00+09:00')).stale).not.toContain('product');g.activity[0]!.date='2026-11-26';expect(projectGraph(g,'all',[],Date.parse('2026-11-26T10:00:00+09:00')).stale).toContain('product');
  expect(()=>parseGraph({...g,minor:undefined,coverage:undefined,activity:undefined})).not.toThrow();expect(()=>parseGraph({...g,version:2})).toThrow();expect(()=>parseGraph({...g,works:[g.works[0],g.works[0]]})).toThrow();
 });
 it('renders 200 works and 1000 decisions without dropping records',async()=>{
  const g=await fixture('large');expect(g.works).toHaveLength(200);expect(g.decisions).toHaveLength(1000);
  const p=projectGraph(g,'all',g.works.map(w=>w.id));expect(p.rows).toHaveLength(g.events.length);expect(renderGoalMap(g)).toContain('200 works / 1,000 decisions');
 });
 it('ignores unknown event kinds and accepts nullable producer evidence / previous values',async()=>{
  const g=await fixture('unknown-kind'),p=projectGraph(g,'all',g.works.map(w=>w.id));expect(p.ignoredEvents).toBe(1);expect(p.rows).toHaveLength(g.events.length-1);expect(p.rows.some(r=>r.e.kind==='future_goal_reconciled')).toBe(false);expect(renderGoalMap(g)).toContain('Unsupported events omitted');
  const known={...g,events:[{...g.events[0]!,kind:'top_level_changed',from:null,to:'true'}]};expect(projectGraph(known,'all',['product']).rows.filter(r=>r.e.kind!=='folded')).toHaveLength(1);
 });
});
describe('offline renderer and CLI',()=>{
 it('preserves five activity error categories with distinct safe copy',async()=>{
  const g=await fixture(),messages=['Git is not installed','Not a Git repository','Git blocked this repository as unsafe','Git activity lookup timed out','Git activity could not be read'];
  for(const [i,code] of ['git_not_found','not_a_repository','unsafe_repository','git_timeout','git_failed'].entries()){g.coverage!.activity_unavailable=code;expect(parseGraph(g).coverage!.activity_unavailable).toBe(code);expect(renderGoalMap(g)).toContain(escapeHtml('"activity_unavailable": "'+messages[i]+'"'));}
 });

 it('asserts graph-only defaults, replacement forks, accessible summaries and literal DOM insertion in Chromium',async()=>{
  await exec(process.execPath,[join(PKG_DIR,'test/view-dom.mjs')],{timeout:30000});
 },40000);
 it('limits stale to active/blocked and keeps collapsed parent anchors',async()=>{
  const g=await fixture();for(const w of g.works)w.last_event_at='2020-01-01T00:00:00Z';
  const p=projectGraph(g,'all',['files']);expect(p.stale.sort()).toEqual(g.works.filter(w=>['active','blocked'].includes(w.status)).map(w=>w.id).sort());expect(p.rows.find(r=>r.e.work==='product')?.e.kind).toBe('folded');
  const secret='/Users/private/git stderr secret';g.coverage!.activity_unavailable=secret;expect(renderGoalMap(g)).not.toContain(secret);
  g.coverage!.entries_skipped=[];expect(renderGoalMap(g)).toContain('History entries skipped <strong>0</strong>');delete g.coverage!.entries_skipped;expect(renderGoalMap(g)).toContain('History entries skipped <strong>Not provided</strong>');
 });

 it('integrates real goalGraph v1.1, direct view, graph JSON pipeline and dev usage',async()=>{
  const world=await makeWorld({logs:false}),ledger=new Ledger(world.root,{logs:world.logs}),cli=join(PKG_DIR,'src/cli/main.ts');
  await ledger.setWorkContext({work_id:'goal',purpose:'Integration goal',top_level:true},'cli');
  await ledger.setWorkContext({work_id:'child',purpose:'Integration child'},'cli');
  await ledger.setWorkContext({work_id:'child',parent:'goal'},'cli');
  const file=join(world.root,'.kipu/work/child.md'),content=await readFile(file,'utf8');
  await writeFile(file,content.replace(/- at: "[^"]+"/,'- at: "invalid"'));
  await exec('git',['init'],{cwd:world.root,env:world.env});
  await exec('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','fixture\n\nLedger-Work: child'],{cwd:world.root,env:world.env});
  const g=await ledger.goalGraph();expect(g.minor).toBe(1);expect(g.works.find(w=>w.id==='goal')!.top_level_confirmed).toBe(true);expect(g.works.find(w=>w.id==='child')!.parent_linked_late).toBe(true);expect(g.works.every(w=>!!w.last_event_at)).toBe(true);expect(g.coverage.entries_skipped?.[0]?.count).toBe(1);expect(g.activity?.some(a=>a.commits===1&&a.commits_linked===1)).toBe(true);expect(()=>renderGoalMap(g)).not.toThrow();
  const run=async(args:string[],stdin='')=>{const p=exec(process.execPath,[cli,...args,'--root',world.root,'--purpose','dev'],{env:world.env});p.child.stdin?.end(stdin);return p;};
  expect((await run(['graph'])).stdout).toContain('Integration goal');
  const json=(await run(['graph','--json'])).stdout;expect(JSON.parse(json).minor).toBe(1);
  await run(['view','--no-open'],json);expect(await readFile(join(world.root,'.kipu/view.html'),'utf8')).toContain('Integration goal');
  await run(['view','--no-open']);expect(await readFile(join(world.root,'.kipu/view.html'),'utf8')).toContain('History entries skipped <strong>1</strong>');
  const mixed=JSON.parse(json);mixed.events.push({...mixed.events[0],kind:'future_kind'});await run(['view','--no-open'],JSON.stringify(mixed));expect(await readFile(join(world.root,'.kipu/view.html'),'utf8')).toContain('Unsupported events omitted <strong>1</strong>');
  const usage=await readUsage(join(world.root,'.kipu/usage.jsonl'));expect(usage.filter(e=>e.tool==='goal_graph')).toHaveLength(2);expect(usage.filter(e=>e.tool==='view')).toHaveLength(3);expect(summarizeUsage(usage)).toMatchObject({total:0,dev_excluded:5});
 });
 it('escapes HTML and script-data in every record position, with no network dependencies',async()=>{
  const g=await fixture(),attack='</script><img src=x onerror="globalThis.PWNED=1">&\u2028';g.root=attack;g.works[0]!.purpose=attack;g.decisions[0]!.reason=attack;g.events[0]!.reason=attack;
  g.coverage!.entries_skipped=[{path:'bad.md',reason:'bad history',count:2}];const html=renderGoalMap(g);expect(html).toContain('History entries skipped <strong>2</strong>');expect(html).not.toContain(attack);expect(html.match(/<script>/g)).toHaveLength(1);expect(html.match(/<\/script>/g)).toHaveLength(1);expect(html).toContain('default-src \'none\'');expect(html).not.toMatch(/<script[^>]+src=|<link|@import|url\(https?:\/\//);
  expect(escapeHtml('<>&"\'')).toBe('&lt;&gt;&amp;&quot;&#39;');expect(scriptJson(attack)).not.toContain('</script>');
 });
 it('view --no-open accepts file / stdin, ignores output in git and marks dev usage',async()=>{
  const world=await makeWorld({logs:false}),cli=join(PKG_DIR,'src/cli/main.ts'),input=join(PKG_DIR,'test/fixtures/graph-v1/changes.json');
  await exec(process.execPath,[cli,'view','--root',world.root,'--input',input,'--no-open','--purpose','dev'],{env:world.env});
  const html=await readFile(join(world.root,'.kipu/view.html'),'utf8');expect(html).toContain('Goal map');expect(await readFile(join(world.root,'.kipu/.gitignore'),'utf8')).toContain('/view.html');
  const call=exec(process.execPath,[cli,'view','--root',world.root,'--no-open','--purpose','dev'],{env:world.env});call.child.stdin?.end(await readFile(input));await call;
  const usage=(await readFile(join(world.root,'.kipu/usage.jsonl'),'utf8')).trim().split('\n').map(l=>JSON.parse(l));expect(usage).toHaveLength(2);expect(usage.every(e=>e.tool==='view'&&e.purpose==='dev')).toBe(true);
  const failed=exec(process.execPath,[cli,'view','--root',world.root,'--no-open','--purpose','dev'],{env:world.env});failed.child.stdin?.end('invalid json');await expect(failed).rejects.toThrow();const last=JSON.parse((await readFile(join(world.root,'.kipu/usage.jsonl'),'utf8')).trim().split('\n').at(-1)!);expect(last).toMatchObject({tool:'view',purpose:'dev',ok:false,count:0});expect(await readFile(join(world.root,'.kipu/view.html'),'utf8')).toBe(html);
 });
});
