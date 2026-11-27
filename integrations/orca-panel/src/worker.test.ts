// Runs src/worker.ts's activate(orca) over a mock host and a stand-in `map` command (KIPU_CLI: a script
// that answers like the CLI and logs its calls); no ledger is read.
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

async function fakeCli() {
  const dir = await mkdtemp(join(tmpdir(), 'ledger-map-'))
  const log = join(dir, 'calls.log')
  const cli = join(dir, 'cli.mjs')
  await writeFile(
    cli,
    `import { appendFileSync, readFileSync } from 'node:fs'
const since = process.argv.includes('--since') ? process.argv[process.argv.indexOf('--since') + 1] : undefined
appendFileSync(${JSON.stringify(log)}, process.cwd() + ' ' + process.argv.slice(2).join(' ') + '\\n')
const page = readFileSync(${JSON.stringify(join(dir, 'page'))}, 'utf8')
const version = 'v-' + page.length
console.log(JSON.stringify(since === version ? { status: 'unchanged', version } : { status: 'ok', version, format: 'html', html: page }))
`
  )
  const setPage = (p: string) => writeFile(join(dir, 'page'), p)
  await setPage('<p>map one</p>')
  process.env.KIPU_CLI = cli
  return { dir, setPage, calls: async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean) }
}

const workspaces = (path: string) => ({
  'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'repo', terminals: [] },
  'workspace.list': { workspaces: [{ id: 'w1', kind: 'worktree', name: 'repo', path, branch: 'main', hostId: 'local' }], truncated: false }
})

test("runs the map command in the focused workspace's folder and sends the map only when it changed", async () => {
  const cli = await fakeCli()
  const worker = await mountWorker(main, { host: mockHost({ results: workspaces(cli.dir) }) })
  const first = (await worker.request('map.get', {})) as { status: string; version: string; html?: string }
  assert.equal(first.status, 'ok')
  assert.equal(first.html, '<p>map one</p>')
  const same = (await worker.request('map.get', { known: first.version })) as { html?: string }
  assert.equal(same.html, undefined)
  await cli.setPage('<p>map two!</p>')
  const next = (await worker.request('map.get', { known: first.version })) as { html?: string }
  assert.equal(next.html, '<p>map two!</p>')
  const calls = await cli.calls()
  assert.equal(calls.length, 3)
  assert.ok(calls.every((c) => c.includes('map --format html')))
  assert.ok(calls[1]!.endsWith(`--since ${first.version}`))
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('no focused workspace: says so and runs nothing', async () => {
  const cli = await fakeCli()
  const worker = await mountWorker(main, { host: mockHost({ results: { 'workspace.readContext': null } }) })
  assert.deepEqual(await worker.request('map.get', {}), { status: 'no_workspace' })
  assert.deepEqual(await cli.calls(), [])
  await worker.deactivate()
})
