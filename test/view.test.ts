import { readFile, writeFile } from 'node:fs/promises';
import { Ledger, readUsage, summarizeUsage } from '../src/core/index.ts';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe,it,expect } from 'vitest';
import { parseGraph } from '../src/view/model.ts';
import { layoutGoalMap } from '../src/view/layout.ts';
import { textGraph } from '../src/view/text.ts';
import { makeWorld,PKG_DIR } from './helpers.ts';
const exec=promisify(execFile);
const fixture=async(name='changes')=>parseGraph(JSON.parse(await readFile(join(PKG_DIR,'test/fixtures/graph-v1',name+'.json'),'utf8')));
const rowsOf=(g:ReturnType<typeof parseGraph>)=>textGraph(layoutGoalMap(g,Date.parse(g.generated_at)),g).rows;

describe('the graph model a panel reads',()=>{
 it('accepts v1 without its optional parts and rejects another version or duplicate works',async()=>{
  const g=await fixture();
  expect(()=>parseGraph({...g,minor:undefined,coverage:undefined,activity:undefined})).not.toThrow();expect(()=>parseGraph({...g,version:2})).toThrow();expect(()=>parseGraph({...g,works:[g.works[0],g.works[0]]})).toThrow();
  expect(g.works.find(w=>w.id==='database')!.replaced_by).toBe('files');expect(g.decisions[1]!.supersedes).toBe('d-sql');
 });
 it('keeps the five activity_unavailable codes and reduces anything else to git_failed',async()=>{
  const g=await fixture();
  for(const code of ['git_not_found','not_a_repository','unsafe_repository','git_timeout','git_failed']){g.coverage!.activity_unavailable=code;expect(parseGraph(g).coverage!.activity_unavailable).toBe(code);}
  g.coverage!.activity_unavailable='/Users/private/git stderr secret';expect(parseGraph(g).coverage!.activity_unavailable).toBe('git_failed');
 });
 it('draws 200 works and 1000 decisions as rows without dropping a record',async()=>{
  const g=await fixture('large');expect(g.works).toHaveLength(200);expect(g.decisions).toHaveLength(1000);
  const layout=layoutGoalMap(g,Date.parse(g.generated_at));expect(layout.nodes.filter(n=>n.eventIndex!==null)).toHaveLength(g.events.length);
  expect(rowsOf(g).filter(r=>r.kind==='node').length).toBeGreaterThanOrEqual(g.events.length);
 });
 it('leaves unknown event kinds out and accepts nullable producer evidence and previous values',async()=>{
  const g=await fixture('unknown-kind');expect(layoutGoalMap(g).ignoredEvents).toBe(1);
  expect(rowsOf(g).some(r=>r.node?.kind==='future_goal_reconciled')).toBe(false);
 });
 it('draws each kind of point with its mark; an active or blocked work gone quiet is hollow',async()=>{
  const at=(h:number)=>new Date(Date.parse('2026-11-20T00:00:00.000Z')+h*3600000).toISOString();
  const work=(id:string,status:string,last:number)=>({id,purpose:id,status,parent:null,replaced_by:null,next_action:'n',created_at:at(0),updated_at:at(last),top_level_confirmed:true,last_event_at:at(last),parent_linked_late:false});
  const created=(id:string)=>({at:at(0),kind:'work_created',work:id,ref:null,from:null,to:'active',reason:'',client:'cli'});
  const ids=['fresh','quiet','later-commit','same-day','held','held-quiet','paused','paused-quiet','done','dropped'];
  const status:Record<string,string>={held:'blocked','held-quiet':'blocked',paused:'paused','paused-quiet':'paused',done:'done',dropped:'dropped'};
  // now is hour 100; 'later-commit' is 40 hours old (inside three days) with a commit the next day, 'same-day' has a commit on its own day
  const last:Record<string,number>={quiet:0,'later-commit':60,'held-quiet':0,'paused-quiet':0};
  const base={version:1,minor:1,root:'r',generated_at:at(100),decisions:[],coverage:{ledger_started_at:at(0)}};
  const g=parseGraph({...base,works:ids.map(id=>work(id,status[id]??'active',last[id]??99)),events:ids.map(created),activity:[{date:at(84).slice(0,10),commits:1,commits_linked:0,ledger_events:0},{date:at(99).slice(0,10),commits:1,commits_linked:0,ledger_events:0}]});
  const marks=Object.fromEntries(textGraph(layoutGoalMap(g,Date.parse(at(100))),g).rows.filter(r=>r.node?.kind==='work_current').map(r=>[r.node!.work,r.node!.glyph]));
  // fresh: recorded hours ago; quiet: four days without a record; later-commit: a commit on a day after its last record
  expect(marks).toEqual({fresh:'◉',quiet:'○','later-commit':'○','same-day':'◉',held:'◉','held-quiet':'○',paused:'●','paused-quiet':'●',done:'■',dropped:'✕'}); // only active or blocked work goes hollow
  expect(textGraph(layoutGoalMap(g,Date.parse(at(100))),g).rows.at(-1)!.node!.glyph).toBe('◆');
 });
 it('integrates goalGraph v1.1, graph --json, the rows, and dev usage',async()=>{
  const world=await makeWorld({logs:false}),ledger=new Ledger(world.root,{logs:world.logs}),cli=join(PKG_DIR,'src/cli/main.ts');
  await ledger.setWorkContext({work_id:'goal',purpose:'Integration goal',top_level:true},'cli');
  await ledger.setWorkContext({work_id:'child',purpose:'Integration child'},'cli');
  await ledger.setWorkContext({work_id:'child',parent:'goal'},'cli');
  const file=join(world.root,'.kipu/work/child.md'),content=await readFile(file,'utf8');
  await writeFile(file,content.replace(/- at: "[^"]+"/,'- at: "invalid"'));
  await exec('git',['init'],{cwd:world.root,env:world.env});
  await exec('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','fixture\n\nKipu-Work: child'],{cwd:world.root,env:world.env});
  const g=await ledger.goalGraph();expect(g.minor).toBe(1);expect(g.works.find(w=>w.id==='goal')!.top_level_confirmed).toBe(true);expect(g.works.find(w=>w.id==='child')!.parent_linked_late).toBe(true);expect(g.works.every(w=>!!w.last_event_at)).toBe(true);expect(g.coverage.entries_skipped?.[0]?.count).toBe(1);expect(g.activity?.some(a=>a.commits===1&&a.commits_linked===1)).toBe(true);
  const run=async(args:string[])=>exec(process.execPath,[cli,...args,'--root',world.root,'--purpose','dev'],{env:world.env});
  expect((await run(['graph'])).stdout).toContain('Integration goal');
  const json=(await run(['graph','--json'])).stdout;expect(JSON.parse(json).minor).toBe(1);
  expect(rowsOf(parseGraph(JSON.parse(json))).some(r=>r.node?.title==='Integration goal')).toBe(true);
  const usage=await readUsage(join(world.root,'.kipu/usage.jsonl'));expect(usage.filter(e=>e.tool==='goal_graph')).toHaveLength(2);expect(summarizeUsage(usage)).toMatchObject({total:0,dev_excluded:2});
 });
});
