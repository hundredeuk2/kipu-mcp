// One goal-map window for every project, like VS Code's Git Graph: a local page with a project picker that shows
// one project's graph at a time and redraws it when that project's ledger changes. `view` from any project (or a
// worktree of it: the root resolves to the main checkout, so sub-agents share the project's graph) adds the
// project and switches the window to it instead of opening another snapshot.
//
// The graph itself is the existing offline renderer (src/view), served in a frame; this file only picks the
// project and refreshes. Local only: it listens on 127.0.0.1, answers only to its own Host, and adding a project
// needs the token written next to the address in a private folder.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { Ledger } from "../core/ledger.ts";
import { ENV_LIVE_DIR, ENV_VIEW_PORT, PRODUCT_NAME } from "../name.ts";
import { escapeHtml } from "../view/render.ts";
import { MapReader } from "./map.ts";

export const DEFAULT_VIEW_PORT = 47615;
const INFO_FILE = "server.json";
/** a page that polled this recently counts as an open window (a background tab's timers run about once a minute) */
const CONNECTED_MS = 75_000;

export interface LiveServerInfo {
  port: number;
  token: string;
  pid: number;
}

export function liveDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[ENV_LIVE_DIR] || join(tmpdir(), `${PRODUCT_NAME}-live`);
}

export function viewPort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env[ENV_VIEW_PORT]);
  return Number.isInteger(n) && n >= 0 && n < 65536 && env[ENV_VIEW_PORT] !== "" && env[ENV_VIEW_PORT] !== undefined ? n : DEFAULT_VIEW_PORT;
}

export async function readServerInfo(dir: string): Promise<LiveServerInfo | null> {
  try {
    const s = JSON.parse(await readFile(join(dir, INFO_FILE), "utf8")) as Partial<LiveServerInfo>;
    return typeof s.port === "number" && typeof s.token === "string" && typeof s.pid === "number" ? (s as LiveServerInfo) : null;
  } catch {
    return null;
  }
}

/** a header only the window's own script sends */
const PAGE_HEADER = `x-${PRODUCT_NAME}`;

const projectId = (root: string) => createHash("sha256").update(root).digest("hex").slice(0, 12);

const SHELL_SCRIPT = String.raw`
const sel=document.getElementById('project'),frame=document.getElementById('graph'),note=document.getElementById('note');
let shown=null,shownVersion=null;
const api=(path,body)=>fetch(path,{method:body?'POST':'GET',headers:{'content-type':'application/json','${PAGE_HEADER}':'1'},body:body?JSON.stringify(body):undefined}).then(r=>{if(!r.ok)throw Error(String(r.status));return r.json();});
function show(id,version,force){shown=id;shownVersion=version;frame.src='/graph/'+encodeURIComponent(id)+(force?'?force=1':'');}
async function tick(){
 try{
  const s=await api('/state');
  const ids=s.projects.map(p=>p.id).join();
  if(sel.dataset.ids!==ids){sel.replaceChildren(...s.projects.map(p=>{const o=document.createElement('option');o.value=p.id;o.textContent=p.name;o.title=p.hint;return o;}));sel.dataset.ids=ids;}
  if(s.current){sel.value=s.current;if(s.current!==shown||s.version!==shownVersion)show(s.current,s.version,false);}
  note.textContent=s.projects.length?'':'No project yet: run ${PRODUCT_NAME} view in one.';
 }catch{note.textContent='Disconnected: run ${PRODUCT_NAME} view again.';}
}
sel.addEventListener('change',()=>api('/select',{id:sel.value}).then(tick,tick));
document.getElementById('refresh').addEventListener('click',()=>{if(shown)show(shown,shownVersion,true);});
setInterval(tick,2000);tick();`;

function shellPage(): string {
  const hash = createHash("sha256").update(SHELL_SCRIPT).digest("base64");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(PRODUCT_NAME)}</title><style>
:root{color-scheme:light dark}html,body{margin:0;height:100%;font:13px system-ui,sans-serif;background:Canvas;color:CanvasText}
body{display:flex;flex-direction:column}header{display:flex;gap:8px;align-items:center;padding:6px 12px;border-bottom:1px solid color-mix(in srgb,CanvasText 15%,transparent)}
select,button{font:inherit}#note{opacity:.7}iframe{flex:1;border:0;width:100%}</style></head><body>
<header><label>Project <select id="project" aria-label="Project"></select></label><button id="refresh" title="Read the ledger again">Refresh</button><span id="note" role="status"></span></header>
<iframe id="graph" title="Goal map"></iframe><script>${SHELL_SCRIPT}</script></body></html>`;
}

export interface LiveServerOptions {
  /** port to try first; 0 = any. Taken by something else: any free port */
  port?: number;
  /** folder for server.json (address + token) */
  dir?: string;
  /** stop after this long with no window polling and no `view` (default 30 minutes) */
  idleMs?: number;
  /** tests: a Ledger with synthetic log folders */
  ledger?: (root: string) => Ledger;
}

export interface LiveServer extends LiveServerInfo {
  close(): Promise<void>;
}

export async function startLiveServer(opts: LiveServerOptions = {}): Promise<LiveServer> {
  const dir = opts.dir ?? liveDir();
  const token = randomBytes(24).toString("hex");
  const makeLedger = opts.ledger ?? ((root: string) => new Ledger(root));
  const projects = new Map<string, string>(); // id → root, in the order added
  const cache = new Map<string, { version: string; html: string }>();
  let current: string | null = null;
  let lastPoll = 0;
  let lastActivity = Date.now();
  let port = 0;

  const names = () => {
    const base = new Map<string, number>();
    for (const root of projects.values()) base.set(basename(root), (base.get(basename(root)) ?? 0) + 1);
    return [...projects].map(([id, root]) => ({
      id,
      name: base.get(basename(root))! > 1 ? `${basename(root)} (${basename(dirname(root))})` : basename(root),
      hint: root,
    }));
  };
  const send = (res: ServerResponse, code: number, type: string, body: string) => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
    res.end(body);
  };
  const json = (res: ServerResponse, code: number, value: unknown) => send(res, code, "application/json; charset=utf-8", JSON.stringify(value));
  const body = (req: IncomingMessage) =>
    new Promise<unknown>((resolve) => {
      let text = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        text += chunk;
        if (text.length > 64 * 1024) req.destroy();
      });
      req.on("end", () => {
        try {
          resolve(JSON.parse(text));
        } catch {
          resolve(null);
        }
      });
      req.on("error", () => resolve(null));
    });
  const tokenOk = (given: unknown) => {
    if (typeof given !== "string") return false;
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  const server = createServer(async (req, res) => {
    try {
      // another site's page can reach 127.0.0.1 through a DNS name it controls; such requests carry its Host
      if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) return send(res, 403, "text/plain", "forbidden");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      // a custom header: a cross-site page cannot send it without a CORS preflight, which is never answered
      const fromPage = req.headers[PAGE_HEADER] === "1";
      if (req.method === "GET" && url.pathname === "/") return send(res, 200, "text/html; charset=utf-8", shellPage());
      if (req.method === "GET" && url.pathname === "/ping") return json(res, 200, { product: PRODUCT_NAME });
      if (req.method === "GET" && url.pathname === "/state" && fromPage) {
        lastPoll = lastActivity = Date.now();
        return json(res, 200, { current, version: current ? await new MapReader(projects.get(current)!).version() : null, projects: names() });
      }
      if (req.method === "POST" && url.pathname === "/select" && fromPage) {
        const id = ((await body(req)) as { id?: unknown } | null)?.id;
        if (typeof id !== "string" || !projects.has(id)) return json(res, 404, { error: "unknown project" });
        current = id;
        return json(res, 200, { current });
      }
      if (req.method === "POST" && url.pathname === "/open") {
        const given = (await body(req)) as { root?: unknown; token?: unknown } | null;
        if (!tokenOk(given?.token)) return json(res, 403, { error: "bad token" });
        const root = given?.root;
        if (typeof root !== "string" || !isAbsolute(root)) return json(res, 400, { error: "root must be an absolute path" });
        const id = projectId(root);
        projects.set(id, root);
        current = id;
        lastActivity = Date.now();
        return json(res, 200, { url: `http://127.0.0.1:${port}/`, project: id, connected: Date.now() - lastPoll < CONNECTED_MS });
      }
      const graph = url.pathname.match(/^\/graph\/([0-9a-f]{12})$/);
      if (req.method === "GET" && graph) {
        const root = projects.get(graph[1]!);
        if (!root) return send(res, 404, "text/plain", "unknown project");
        const cached = url.searchParams.has("force") ? undefined : cache.get(graph[1]!);
        const answer = await new MapReader(root, makeLedger(root)).read({ format: "html", ...(cached?.version ? { since: cached.version } : {}) });
        const entry = answer.status === "ok" && answer.format === "html" ? { version: answer.version, html: answer.html } : cached!;
        cache.set(graph[1]!, entry);
        return send(res, 200, "text/html; charset=utf-8", entry.html);
      }
      return send(res, 404, "text/plain", "not found");
    } catch (e) {
      // the message is the ledger's own (a bad file, git missing), not a stack; escaped like every record value
      return send(res, 500, "text/html; charset=utf-8", `<!doctype html><meta charset="utf-8"><p>${escapeHtml((e as Error).message)}</p>`);
    }
  });

  await new Promise<void>((resolve, reject) => {
    const listen = (p: number) => {
      server.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" && p !== 0 ? listen(0) : reject(e)));
      server.listen(p, "127.0.0.1", () => resolve());
    };
    listen(opts.port ?? DEFAULT_VIEW_PORT);
  });
  port = (server.address() as { port: number }).port;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, INFO_FILE), JSON.stringify({ port, token, pid: process.pid } satisfies LiveServerInfo), { mode: 0o600 });

  const close = async () => {
    clearInterval(idle);
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections(); // the window polls over keep-alive connections
    await closed;
    // leave a newer server's address alone
    if ((await readServerInfo(dir))?.token === token) await rm(join(dir, INFO_FILE), { force: true });
  };
  const idleMs = opts.idleMs ?? 30 * 60_000;
  const idle = setInterval(() => {
    if (Date.now() - lastActivity > idleMs) void close();
  }, Math.min(60_000, idleMs));
  idle.unref();
  return { port, token, pid: process.pid, close };
}
