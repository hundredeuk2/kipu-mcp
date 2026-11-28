import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Detail, MapCell, MapRow, MapView, MapWaiting } from '../types'

// The goal map of the session's project, beside the chat. The map itself comes from the ledger's own
// `kipu map` command (rows format): the map's layout and labels, as rows of cells. It is
// asked again every few seconds with the last version, so an unchanged ledger costs one directory walk. A row is a
// button: Enter (or a click) on it opens that record in full in a framed box above the map, as `kipu show` prints it;
// Enter on the same row again, or x, closes it.

const PANE = 'ledger-map'
const TITLE = 'Goal map'
// `kipu` on PATH, else the package built inside the session's repository
const IN_REPO_CLI = 'dist/cli/main.js'
// the in-repo build runs only in kipu's own repository: any other project's dist/cli/main.js is not ours to run
const KIPU_PACKAGE = '@hundredeuk2/kipu-mcp'
const POLL_MS = 3_000
const PALETTE = ['#4c8dff', '#e0529c', '#3fb950', '#f0883e', '#a371f7', '#2bb5b5', '#d4a72c']

// Change the tag when MapView changes: it declines what an earlier version stored, which outlives a reload.
const view = atom({ plugin: 'ledger-map', key: 'view' } as const, { status: 'none', reason: 'Reading the ledger…' } as MapView, { shape: 'view-2' })
const folded = atom({ plugin: 'ledger-map', key: 'folded' } as const, true)
const offset = atom({ plugin: 'ledger-map', key: 'offset' } as const, 0)
const detail = atom({ plugin: 'ledger-map', key: 'detail' } as const, { status: 'closed' } as Detail, { shape: 'detail-4' })
/** the first line of the opened record shown, paged with n/p */
const detailStart = atom({ plugin: 'ledger-map', key: 'detailStart' } as const, 0)

type MapAnswer =
  | { status: 'unchanged'; version: string }
  | { status: 'no_project' }
  | { status: 'ok'; version: string; root: string; rows: MapRow[]; waiting?: MapWaiting[] }

const laneColor = (lane: number | null) => (lane === null ? undefined : PALETTE[lane % PALETTE.length])

/** A connector row that only carries straight down lines (no turn): it adds nothing next to another one. */
const isStraight = (row: MapRow) => row.kind === 'link' && row.cells.every(c => c.text === ' ' || c.text === '│' || c.text === '┆')

/** The rows to draw: folded next-action changes leave out their row, and the straight connector it leaves twice. */
export function visibleRows(rows: MapRow[], isFolded: boolean): MapRow[] {
  const out: MapRow[] = []
  for (const row of rows) {
    if (isFolded && row.node?.kind === 'next_changed') continue
    const last = out[out.length - 1]
    if (isStraight(row) && last && isStraight(last)) continue
    if (row.kind === 'link' && last && isStraight(last)) out.pop() // a turn row already carries the lines down
    out.push(row)
  }
  return out
}

/** Cells a character takes on a terminal: two for wide (CJK, Hangul, fullwidth, most emoji), else one. */
function cellWidth(ch: string) {
  const c = ch.codePointAt(0) ?? 0
  const wide =
    (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd)
  return wide ? 2 : 1
}

/** Lines cut into screen rows of at most `width` cells, so paging counts what the pane shows. */
export function wrapRows(lines: string[], width: number): string[] {
  const out: string[] = []
  const max = Math.max(10, width)
  for (const line of lines) {
    let row = ''
    let used = 0
    for (const ch of line) {
      const w = cellWidth(ch)
      if (used + w > max) {
        out.push(row)
        row = ''
        used = 0
      }
      row += ch
      used += w
    }
    out.push(row)
  }
  return out
}

/** Text cut to at most `max` terminal cells, ending in … when cut. */
export function fitCells(text: string, max: number): string {
  if (max <= 0) return ''
  let used = 0
  let out = ''
  for (const ch of text) {
    const w = cellWidth(ch)
    if (used + w > max - 1) {
      // room for the ellipsis only if something follows
      const rest = text.slice(out.length)
      const restWidth = [...rest].reduce((n, c) => n + cellWidth(c), 0)
      return used + restWidth <= max ? text : `${out}…`
    }
    out += ch
    used += w
  }
  return out
}

export const cellsOf = (text: string) => [...text].reduce((n, c) => n + cellWidth(c), 0)

/**
 * The parts of one map row after the graph, each budgeted against the pane's width in order of what matters: the
 * open mark, the time, the work's name, the waiting mark, then the text. Together with the graph cells they never
 * exceed `columns - 1`, so a row is one terminal line.
 */
export function fitRow(row: MapRow, columns: number, isOpen: boolean, name: string) {
  let left = columns - 1 - row.cells.length
  // two cells for the open mark on every row that has room, so the open row's time stays in line with the others
  const mark = left >= 2 ? (isOpen ? '▸ ' : '  ') : ''
  left -= cellsOf(mark)
  const time = row.node && left >= 13 + 4 ? ` ${shortTime(row.node.at)} ` : ''
  left -= cellsOf(time)
  const chip = fitCells(name, Math.max(0, left))
  left -= cellsOf(chip)
  const waiting = row.node?.waiting && left >= 3 ? ' ? ' : ''
  left -= cellsOf(waiting)
  const text = row.node && left > 1 ? ` ${fitCells(`${row.node.label} · ${row.node.title}`, left - 1)}` : ''
  return { mark, time, chip, waiting, text }
}

/** Consecutive cells of one colour as one run, so a row is a handful of texts, not one per cell. */
function runs(cells: MapCell[]) {
  const out: { text: string; lane: number | null }[] = []
  for (const c of cells) {
    const last = out[out.length - 1]
    const lane = c.text.trim() ? c.lane : null
    if (last && last.lane === lane) last.text += c.text
    else out.push({ text: c.text, lane })
  }
  return out
}

const shortTime = (at: string | null) => {
  if (!at) return '           '
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function show($: EngineInterface, next: MapView) {
  return update($, view, () => next)
}

let version = ''
let command: { cwd: string; argv: string[] | null } | null = null

/** How to run the CLI for this folder, found once per folder. */
async function mapCommand($: EngineInterface, cwd: string): Promise<string[] | null> {
  if (command?.cwd === cwd) return command.argv
  let argv: string[] | null = null
  const onPath = await $.process.run(['kipu', '--help'], { cwd, timeoutMs: 5_000 }).catch(() => null)
  if (onPath?.exitCode === 0) argv = ['kipu']
  else {
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd, timeoutMs: 5_000 }).catch(() => null)
    const root = top?.exitCode === 0 ? top.stdout.trim() : null
    const pkg = root ? await $.fs.read(`${root}/package.json`).then(t => JSON.parse(String(t)) as { name?: unknown }).catch(() => null) : null
    const cli = root && pkg?.name === KIPU_PACKAGE ? `${root}/${IN_REPO_CLI}` : null
    if (cli && (await $.fs.stat(cli).catch(() => null))) argv = ['node', cli]
  }
  command = { cwd, argv }
  return argv
}
let lastCwd = ''

/** What choosing a row needs: the open record's state, and how to read a record. */
export interface Chooser {
  get(): Promise<Detail>
  set(next: (d: Detail) => Detail): Promise<unknown>
  /** what `kipu show` printed for the record, as lines; throws when it cannot be read */
  show(ref: string, kind: 'decision' | 'work' | undefined): Promise<string[]>
  /** the page of the opened record goes back to its start */
  rewind(): Promise<unknown>
}

/** The row last chosen wins: every choice (and every close) makes any read still running for an older one stale. */
export class Choices {
  #seq = 0

  close(c: Chooser) {
    this.#seq++ // a show still running for the old record does not reopen it
    return c.set(() => ({ status: 'closed' }))
  }

  /** Enter on a row: open its record; on the open point, close it; on another point of the open record, move the mark. */
  async choose(c: Chooser, ref: string, kind: 'decision' | 'work' | undefined, lane: number | null, point: string) {
    const now = await c.get()
    if (now.status === 'open' && now.ref === ref && now.kind === kind) {
      if (now.point === point) return this.close(c)
      this.#seq++ // this is now the latest choice: an older record still loading must not replace it
      return c.set(d => (d.status === 'open' ? { ...d, point } : d))
    }
    const seq = ++this.#seq
    let lines: string[]
    try {
      lines = await c.show(ref, kind)
    } catch (error) {
      lines = [`Could not open ${ref}: ${String(error).slice(0, 200)}`]
    }
    if (seq !== this.#seq) return
    await c.rewind()
    // checked again after every wait: a close or another choice may have come in meanwhile
    if (seq !== this.#seq) return
    await c.set(() => ({ status: 'open', ref, kind, lane, point, lines }))
  }
}

const choices = new Choices()

/** The pane's state and the CLI, as the chooser sees them. */
function chooser($: EngineInterface): Chooser {
  return {
    get: () => read($, detail),
    set: next => update($, detail, next),
    rewind: () => update($, detailStart, () => 0),
    async show(ref, kind) {
      const cwd = await $.session.cwd()
      const command = await mapCommand($, cwd)
      if (!command) throw new Error('no kipu here')
      const ran = await $.process.run([...command, 'show', ref, ...(kind ? ['--kind', kind] : [])], { cwd, timeoutMs: 20_000 })
      return (ran.exitCode === 0 ? ran.stdout : ran.stderr || `exit ${ran.exitCode}`).trimEnd().split('\n')
    },
  }
}

const closeDetail = ($: EngineInterface) => choices.close(chooser($))
const openDetail = ($: EngineInterface, ref: string, kind: 'decision' | 'work' | undefined, lane: number | null, point: string) => choices.choose(chooser($), ref, kind, lane, point)

let running: Promise<void> | null = null

/** One read at a time; a forced refresh (`/goal-map`) waits for the read in flight, then reads again. */
function refresh($: EngineInterface, force = false): Promise<void> {
  if (running) return force ? running.then(() => refresh($, true)) : running
  running = readMap($, force).finally(() => {
    running = null
  })
  return running
}

async function readMap($: EngineInterface, force: boolean) {
  try {
    const cwd = await $.session.cwd()
    if (cwd !== lastCwd || force) version = ''
    // another project's record does not stay open over this one's map
    if (cwd !== lastCwd) await closeDetail($)
    lastCwd = cwd
    const command = await mapCommand($, cwd)
    if (!command) {
      await show($, { status: 'none', reason: `No kipu here: install it on PATH, or build the package (${IN_REPO_CLI}).` })
      return
    }
    const ran = await $.process.run([...command, 'map', '--format', 'rows', ...(version ? ['--since', version] : [])], { cwd, timeoutMs: 20_000 })
    if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n')[0] || `exit ${ran.exitCode}`)
    const answer = JSON.parse(ran.stdout) as MapAnswer
    if (answer.status === 'unchanged') return
    if (answer.status === 'no_project') {
      version = ''
      await closeDetail($)
      await show($, { status: 'none', reason: 'This folder is not a git repository.' })
      return
    }
    version = answer.version
    const readAt = await $.clock.now()
    await show($, { status: 'ok', root: answer.root, rows: answer.rows, waiting: answer.waiting ?? [], readAt })
  } catch (error) {
    version = ''
    await show($, { status: 'none', reason: `The map could not be read: ${String(error).slice(0, 200)}` })
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'goal-map', description: "Show this project's kipu goal map beside the chat" })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    $.clock.every(POLL_MS, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'goal-map' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($, true)

    return { text: 'Goal map pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const map = await read($, view)
    if (map.status !== 'ok') return <Text dimColor>{map.reason}</Text>

    const isFolded = await read($, folded)
    const opened = await read($, detail)
    // the pane's own body: rows and cells it may draw in
    const paneRows = e.props.scroll?.bodyRows ?? e.viewport?.rows ?? 30
    const paneColumns = e.props.bodyColumns ?? e.viewport?.columns ?? 80
    // an opened record takes up to half the pane and pages with n/p, counted in screen rows: long lines are cut into
    // rows that fit the width first, so one long line spans pages rather than overflowing one
    // inside a rounded frame with one cell of padding: four cells narrower; frame, header and a gap take four rows
    const all = opened.status === 'open' ? wrapRows(opened.lines, paneColumns - 4) : []
    const window = Math.max(4, Math.floor((paneRows - 6) / 2) - 3)
    const from = Math.min(await read($, detailStart), Math.max(0, all.length - window))
    const lines = all.slice(from, from + window)
    // Folded: next-action changes stay in the work's own line; the map keeps creation, decisions, state and links.
    // a desktop draws text in a proportional face: the graph needs its monospaced face, and its rows drawn with no
    // space between them, so the lines run on from row to row
    const cellGrid = e.surface === 'terminal'
    const rows = visibleRows(map.rows, isFolded)
    // what the person has to answer stays on top, whatever page of the map is shown
    const room = Math.max(3, paneRows - 3 - (map.waiting.length ? map.waiting.length + 1 : 0) - (opened.status === 'open' ? lines.length + 4 : 0))
    const start = Math.min(await read($, offset), Math.max(0, rows.length - room))
    const shown = rows.slice(start, start + room)
    const hidden = isFolded ? map.rows.filter(r => r.node?.kind === 'next_changed').length : 0
    // every lane on this page is named: a work whose own head row is on another page gets its name on its topmost
    // row here, so a page that starts below a head still says whose line it is
    const namedHere = new Set(shown.flatMap(r => (r.node?.head && r.node.work ? [r.node.work] : [])))
    // a head another page shows is pointed to (↑); one folding hides has no page to point to
    const headListed = new Set(rows.flatMap(r => (r.node?.head && r.node.work ? [r.node.work] : [])))
    const nameAt = new Set<number>()
    shown.forEach((r, i) => {
      const w = r.node?.kind === 'ledger_start' ? null : r.node?.work // the origin marker names the repository, not a work
      if (w && !namedHere.has(w)) {
        namedHere.add(w)
        nameAt.add(i)
      }
    })

    return (
      <Box flexDirection="column">
        <Box>
          <Text weight="bold">{map.root} </Text>
          <Button key="fold" hotkey="f" label={isFolded ? `next actions folded (${hidden})` : 'next actions shown'} onPress={() => update($, folded, f => !f)} />
          <Text> </Text>
          {start > 0 && <Button key="newer" hotkey="k" label="▲ newer" onPress={() => update($, offset, o => Math.max(0, o - room))} />}
          {start + room < rows.length && <Button key="older" hotkey="j" label={`▼ older (${rows.length - start - room})`} onPress={() => update($, offset, o => o + room)} />}
        </Box>
        {opened.status === 'open' && (
          <Box flexDirection="column" borderStyle="round" borderColor={laneColor(opened.lane)} paddingX={1} marginBottom={1}>
            <Box>
              <Button key="close" hotkey="x" plain label="close" onPress={() => closeDetail($)} />
              {paneColumns >= 72 && <Text dimColor>{'  (Enter on the row again closes it)'}</Text>}
              {all.length > window && <Text dimColor>{`  lines ${from + 1}–${from + lines.length} of ${all.length} `}</Text>}
              {from > 0 && <Button key="detail-prev" hotkey="p" plain label="prev" onPress={() => update($, detailStart, s => Math.max(0, s - window))} />}
              {from + window < all.length && <Button key="detail-next" hotkey="n" plain label="next" onPress={() => update($, detailStart, s => s + window)} />}
            </Box>
            {lines.map((line, i) => (
              <Text key={`d${from + i}`} wrap="truncate-end" weight={from + i === 0 ? 'bold' : undefined}>
                {line}
              </Text>
            ))}
          </Box>
        )}
        {map.waiting.length > 0 && (
          <Box flexDirection="column">
            <Text weight="bold">Waiting on you</Text>
            {map.waiting.map(w => (
              <Box key={`w-${w.work}`}>
                <Text wrap="truncate-end">
                  {cellGrid ? <Text color={laneColor(w.lane)} inverse>{` ${w.work} `}</Text> : <Text color="#ffffff" backgroundColor={laneColor(w.lane)}>{` ${w.work} `}</Text>}
                  <Text> {w.ask}</Text>
                </Text>
              </Box>
            ))}
          </Box>
        )}
        {map.rows.length === 0 && (
          <Text dimColor>No kipu records in this project yet. They appear here once an agent calls set_work_context (or you run `kipu work set`).</Text>
        )}
        <Box flexDirection="column" rowGap={0}>
        {shown.map((row, i) => {
          const ref = row.node?.ref
          // the row whose record is open is marked, so the box above says which point it is
          // the exact point pressed: a work's record is behind several of its rows
          const point = row.node ? `${row.node.kind}@${row.node.at ?? ''}` : ''
          const isOpen = !!ref && opened.status === 'open' && opened.ref === ref && opened.kind === row.node?.refKind && opened.point === point
          const isHead = !!(row.node?.head && row.node.work)
          // a name carried down from a head on a newer page points up to it
          const carried = row.node?.work ? (headListed.has(row.node.work) ? ` ${row.node.work} ↑` : ` ${row.node.work} `) : ''
          const fullChip = row.node?.work && (isHead || nameAt.has(i)) ? (isHead ? ` ${row.node.work} ` : carried) : ''
          // one terminal line, never wrapped under the graph; the open mark goes after the graph, so the lanes never shift
          // on a desktop the text is the row's button: two cells stay for it, so a long name never leaves nothing to press
          const { mark, time, chip, waiting, text } = fitRow(row, cellGrid || !ref ? paneColumns : paneColumns - 2, isOpen, fullChip)
          if (!cellGrid) {
            // a desktop draws a Button natively and its children's colours with it: the coloured parts stay outside, and
            // only the row's text is the button
            return (
              // the graph keeps its width; the button takes what is left, its text cut there rather than wrapped
              <Box key={`r${start + i}`} columnGap={1}>
                <Box flexShrink={0}>
                <Text mono wrap="truncate-end">
                  {runs(row.cells).map(run => (
                    <Text color={laneColor(run.lane)}>{run.text}</Text>
                  ))}
                  {mark && <Text weight="bold">{mark}</Text>}
                  {time && <Text dimColor>{time}</Text>}
                  {chip && (isHead ? <Text color="#ffffff" backgroundColor={laneColor(row.node!.lane)}>{chip}</Text> : <Text color={laneColor(row.node!.lane)} dimColor>{chip}</Text>)}
                  {waiting && <Text weight="bold">{waiting}</Text>}
                </Text>
                </Box>
                {ref ? (
                  <Button key={`row:${start + i}`} plain label={text ? undefined : `open ${ref}`} dimColor={row.node?.kind === 'next_changed'} onPress={() => openDetail($, ref, row.node?.refKind, row.node?.lane ?? null, point)}>
                    <Text wrap="truncate-end">{text.trimStart() || '›'}</Text>
                  </Button>
                ) : (
                  text && <Text wrap="truncate-end" dimColor={row.node?.kind === 'next_changed'}>{text.trimStart()}</Text>
                )}
              </Box>
            )
          }
          const line = (
            <Text wrap="truncate-end">
              {runs(row.cells).map(run => (
                <Text color={laneColor(run.lane)}>{run.text}</Text>
              ))}
              {mark && <Text weight="bold">{mark}</Text>}
              {time && <Text dimColor>{time}</Text>}
              {chip && (
                <Text color={laneColor(row.node!.lane)} inverse={isHead} dimColor={!isHead}>
                  {chip}
                </Text>
              )}
              {waiting && <Text weight="bold">{waiting}</Text>}
              {text && <Text dimColor={row.node?.kind === 'next_changed'}>{text}</Text>}
            </Text>
          )
          return (
            <Box key={`r${start + i}`}>
              {ref ? (
                <Button key={`row:${start + i}`} plain onPress={() => openDetail($, ref, row.node?.refKind, row.node?.lane ?? null, point)}>
                  {line}
                </Button>
              ) : (
                line
              )}
            </Box>
          )
        })}
        </Box>
      </Box>
    )
  })
}
