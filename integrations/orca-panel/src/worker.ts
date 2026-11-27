// The plugin's worker: a Node process on the Orca host. Orca's panel frames may not fetch or frame
// anything (CSP connect-src and frame-src 'none'), so the worker reads the map and hands the panel its HTML.
//
// It asks the ledger the one question every host asks: `kipu map --format html --since <version>`,
// run in the focused Orca workspace's folder (so a worktree reads its main checkout's ledger, as the CLI
// does). An unchanged ledger answers only its version, so polling is cheap. No live server is involved:
// the browser window of `kipu view` is never switched by the panel.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'

type MapAnswer =
  | { status: 'ok'; version: string; html: string }
  | { status: 'unchanged'; version: string }
  | { status: 'no_project' }

/** The package's own CLI next to this plugin (build the package first); KIPU_CLI points elsewhere. */
function packageCli(): string | null {
  if (process.env.KIPU_CLI) return process.env.KIPU_CLI
  try {
    const cli = resolve(dirname(fileURLToPath(import.meta.url)), '../../../dist/cli/main.js')
    return existsSync(cli) ? cli : null
  } catch {
    return null
  }
}

function readMap(cli: string, cwd: string, since: string | undefined): Promise<MapAnswer> {
  const args = [cli, 'map', '--format', 'html', ...(since ? ['--since', since] : [])]
  return new Promise((done, fail) => {
    // Orca's worker runs on Electron's Node; ELECTRON_RUN_AS_NODE makes its binary a plain node.
    execFile(process.execPath, args, { cwd, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }, (error, stdout, stderr) => {
      if (error) return fail(new Error(String(stderr).trim().split('\n')[0] || error.message))
      try {
        done(JSON.parse(String(stdout)) as MapAnswer)
      } catch {
        fail(new Error('the map command did not answer JSON'))
      }
    })
  })
}

async function focusedRoot(orca: OrcaWorkerApi): Promise<string | null> {
  const context = await orca.host.call('workspace.readContext', {})
  if (!context?.workspaceId) return null
  const { workspaces } = await orca.host.call('workspace.list', {})
  return workspaces.find((w) => w.id === context.workspaceId)?.path ?? null
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('map.get', async ({ known }) => {
    const root = await focusedRoot(orca)
    if (!root) return { status: 'no_workspace' as const }
    const cli = packageCli()
    if (!cli) return { status: 'error' as const, reason: 'kipu is not built next to this plugin: run npm run build in the package' }
    try {
      const answer = await readMap(cli, root, known)
      if (answer.status === 'no_project') return { status: 'no_project' as const }
      return { status: 'ok' as const, version: answer.version, ...(answer.status === 'ok' ? { html: answer.html } : {}) }
    } catch (e) {
      orca.log(`map.get: ${(e as Error).message}`)
      return { status: 'error' as const, reason: (e as Error).message }
    }
  })
}
