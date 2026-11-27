// `view` from a project: hand the project to the running live window, or start the server first. A browser
// window is opened only when no window is polling, so running `view` in another project switches the open
// window instead of adding a tab.

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { liveDir, readServerInfo } from "./server.ts";

export interface OpenLiveOptions {
  /** folder with server.json (default liveDir()) */
  dir?: string;
  /** start the server in the background (the CLI passes defaultStartServer: itself with `view --serve`, detached) */
  startServer: () => void;
  /** show a URL in the browser */
  openUrl?: (url: string) => Promise<void>;
  /** how long to wait for a server that was just started */
  timeoutMs?: number;
}

export interface OpenLiveResult {
  url: string;
  /** a window was already open and now shows this project */
  switched: boolean;
  started: boolean;
}

export function defaultStartServer(cliPath: string, env: NodeJS.ProcessEnv = process.env): () => void {
  return () => spawn(process.execPath, [cliPath, "view", "--serve"], { detached: true, stdio: "ignore", env }).unref();
}

export async function openInBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "rundll32" : "xdg-open";
  await promisify(execFile)(command, process.platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url]);
}

async function handOver(dir: string, root: string): Promise<{ url: string; connected: boolean } | null> {
  const info = await readServerInfo(dir);
  if (!info) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root, token: info.token }),
      signal: AbortSignal.timeout(2_000),
    });
    return res.ok ? ((await res.json()) as { url: string; connected: boolean }) : null;
  } catch {
    return null; // a server that is gone left its address behind
  }
}

export async function openLive(root: string, opts: OpenLiveOptions): Promise<OpenLiveResult> {
  const dir = opts.dir ?? liveDir();
  const openUrl = opts.openUrl ?? openInBrowser;
  let started = false;
  let answer = await handOver(dir, root);
  if (!answer) {
    opts.startServer();
    started = true;
    const until = Date.now() + (opts.timeoutMs ?? 5_000);
    while (!answer && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      answer = await handOver(dir, root);
    }
    if (!answer) throw new Error("the live view server did not start; `view --snapshot` writes a file instead");
  }
  if (!answer.connected) await openUrl(answer.url);
  return { url: answer.url, switched: answer.connected, started };
}
