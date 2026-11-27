// Browser evidence harness; Playwright is a local development tool, not a package dependency.
import { createRequire } from 'node:module';
import { readFileSync,writeFileSync,mkdirSync,mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { renderGoalMap } from '../src/view/render.ts';
const require=createRequire(import.meta.url);
const {chromium}=require('@playwright/test');
const out=mkdtempSync(join(tmpdir(),'goal-map-198-out-'));
const temp=mkdtempSync(join(tmpdir(),'goal-map-198-browser-')),browser=await chromium.launch({headless:true});
const metrics=[],errors=[],external=[];
try {
 for(const name of ['changes','large','unknown-kind']){
  const graph=JSON.parse(readFileSync(new URL(`./fixtures/graph-v1/${name}.json`,import.meta.url),'utf8'));
  const start=performance.now(),html=renderGoalMap(graph),renderMs=performance.now()-start,file=join(temp,name+'.html');writeFileSync(file,html);writeFileSync(join(out,name+'.html'),html);
  const context=await browser.newContext({offline:true,viewport:{width:1400,height:1000}}),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()))external.push(r.url());});
  const opened=performance.now();await page.goto(pathToFileURL(file).href);await page.waitForSelector('.row');const openMs=performance.now()-opened;
  assert.equal(await page.locator('.current-card').count(),graph.works.filter(w=>w.status==='active').length);
  if(name==='changes'){
   assert.match(await page.locator('.day.gap').first().innerText(),/No ledger record/);assert.match(await page.locator('#current').innerText(),/Stale record/);
   await page.locator('#expand').click();assert.equal(await page.locator('.row').count(),graph.events.length);assert.equal(await page.locator('path.replacement').count(),1);assert.ok(await page.locator('path.parent').count()>0);assert.ok(await page.locator('path.supersession').count()>0);await page.locator('.timeline-head').evaluate(el=>el.scrollIntoView({block:'start'}));await page.screenshot({path:join(out,'changes-expanded.png')});
   await page.locator('[data-filter=decisions]').click();assert.equal(await page.locator('.row').count(),3);await page.locator('.row').filter({hasText:'SQLite 대신'}).first().click();assert.match(await page.locator('#detail').innerText(),/synthetic-session/);assert.match(await page.locator('#detail').innerText(),/does not mean the person reviewed/);await page.screenshot({path:join(out,'changes-evidence.png')});
   await page.keyboard.press('Escape');assert.equal(await page.locator('#detail').isVisible(),false);await page.locator('#collapse').click();
  }
  const expandStart=performance.now();await page.locator('#expand').click();await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const expandMs=performance.now()-expandStart;
  assert.equal(await page.locator('.row').count(),graph.events.length-(name==='unknown-kind'?1:0));if(name==='unknown-kind')assert.match(await page.locator('.coverage').innerText(),/Unsupported events omitted 1/);await page.locator('.row').last().scrollIntoViewIfNeeded();assert.equal(await page.locator('.row').last().isVisible(),true);const scrollY=await page.evaluate(()=>scrollY);await page.evaluate(()=>scrollTo(0,0));await page.locator('#collapse').click();
  for(const width of [1400,390])for(const scheme of ['light','dark']){
   await page.setViewportSize({width,height:1000});await page.emulateMedia({colorScheme:scheme});await page.waitForTimeout(150);await page.evaluate(()=>scrollTo(0,0));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);await page.screenshot({path:join(out,`${name}-${width}-${scheme}.png`)});
  }
  metrics.push({name,works:graph.works.length,decisions:graph.decisions.length,events:graph.events.length,bytes:Buffer.byteLength(html),renderMs,openMs,expandMs,scrollY});await context.close();
 }
 // Executable injection test, including record quotes, metadata, ids and raw script closing tags.
 const graph=JSON.parse(readFileSync(new URL('./fixtures/graph-v1/changes.json',import.meta.url),'utf8')),attack='</script><img src="https://invalid.test/x" onerror="globalThis.PWNED=1"><script>globalThis.PWNED=1</script>';
 graph.root=attack;graph.works[0].purpose=attack;graph.decisions[1].evidence[0].quote=attack;graph.decisions[1].choice=attack;graph.coverage.files_skipped[0].reason=attack;
 const file=join(temp,'attack.html');writeFileSync(file,renderGoalMap(graph));const p=await browser.newPage();p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(/^https?:/.test(r.url()))external.push(r.url());});await p.context().setOffline(true);await p.goto(pathToFileURL(file).href);await p.locator('#expand').click();await p.locator('.row').filter({hasText:attack}).first().click();assert.equal(await p.evaluate(()=>globalThis.PWNED),undefined);assert.equal(await p.locator('img').count(),0);assert.ok((await p.locator('#detail').innerText()).includes(attack));assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 writeFileSync(join(out,'browser-results.json'),JSON.stringify({metrics,errors,external,checks:'filters, collapse, details, keyboard Escape, typed edges, missing parent, stale, activity gaps, overflow, scroll and executable XSS passed'},null,2));
 console.log(JSON.stringify(metrics,null,2));
}finally{await browser.close();}
