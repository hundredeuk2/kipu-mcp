import { appendFile, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { STORE_DIR } from '../name.ts';
import { renderGoalMap } from './render.ts';

async function noLink(path:string) {
  const stat=await lstat(path).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(stat?.isSymbolicLink())throw Error(`Refusing symlink: ${path}`);
}

async function prepare(root:string) {
  const dir=join(root,STORE_DIR);
  await noLink(dir);await mkdir(dir,{recursive:true});
  const ignore=join(dir,'.gitignore');await noLink(ignore);
  const old=await readFile(ignore,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
  const missing=['/view.html','/usage.jsonl'].filter(line=>!old.split(/\r?\n/).includes(line));
  if(missing.length)await appendFile(ignore,`${old&&!old.endsWith('\n')?'\n':''}${missing.join('\n')}\n`);
  return dir;
}
export async function logViewUsage(root:string,ok:boolean,options:{purpose?:'dev';client?:string}) {
  const dir=await prepare(root),usage=join(dir,'usage.jsonl');await noLink(usage);
  await appendFile(usage,JSON.stringify({tool:'view',at:new Date().toISOString(),client:options.client??'cli',count:ok?1:0,ok,...(options.purpose?{purpose:options.purpose}:{})})+'\n',{mode:0o600});
}
/** Only derived output; never loads core or reads session logs. CLI logs success/failure separately. */
export async function writeView(root:string,input:unknown,options:{open?:boolean}={}) {
  const html=renderGoalMap(input),dir=await prepare(root);
  const output=join(dir,'view.html'),temporary=join(dir,`.view-${randomUUID()}.tmp`);
  await writeFile(temporary,html,{flag:'wx',mode:0o600});await rename(temporary,output);
  if(options.open!==false){const command=process.platform==='darwin'?'open':process.platform==='win32'?'rundll32':'xdg-open';const url=pathToFileURL(output).href;await promisify(execFile)(command,process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url]);}
  return output;
}
