import { expect, test } from 'claude-code/testing'

import { cellsOf, Choices, fitCells, fitRow, visibleRows, wrapRows, type Chooser } from '../hooks/register.tsx'
import type { Detail } from '../types'
import shop from './shop.ts'

// A synthetic project (shop: product → cart, search) as `kipu map --format rows` prints it; no real ledger is read.
const PANE = {
  plugin: 'ledger-map',
  component: 'Pane',
  requestId: 'ledger-map',
  props: { title: 'Goal map', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

test('the pane draws the project map from the map command, what waits on the person first, folding next-action rows, on every surface', async ($, on) => {
  const runs: string[][] = []
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('fs.stat', () => ({ value: { isFile: true } }))
  on('fs.read', () => ({ value: JSON.stringify({ name: '@hundredeuk2/kipu-mcp' }) }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'kipu') return { value: { exitCode: 127, stdout: '', stderr: 'not found', isStdoutTruncated: false, isStderrTruncated: false } } // not on PATH
    if (e.argv[0] === 'git') return { value: { exitCode: 0, stdout: '/work/shop\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    return { value: { exitCode: 0, stdout: JSON.stringify(shop), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  expect(runs).toContainEqual(['node', '/work/shop/dist/cli/main.js', 'map', '--format', 'rows'])

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /장바구니/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Ledger started · shop/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /^Waiting on you$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /결제사 선택/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Recorded as active · 결제 연동/ })).toBeTruthy() // the head says what to do now
    expect(await ui.find({ type: 'Text', text: /Next action changed/ })).toBeFalsy() // next-action changes, folded
    if (surface === 'desktop') {
      // a desktop: the graph in its monospaced face, apart from the row's text
      const graph = await ui.find({ type: 'Text', text: /◉/ })
      expect(graph?.props.mono).toBe(true)
      expect(graph!.text).not.toMatch(/Recorded as active/)
    }
    await ui.press({ key: 'fold' })
    expect(await ui.find({ type: 'Text', text: /Next action changed · 결제 연동/ })).toBeTruthy()
    await ui.press({ key: 'fold' })
    await ui.unmount()
  }
})

test("another project's dist/cli/main.js is never run", async ($, on) => {
  const runs: string[][] = []
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/other' }))
  on('fs.stat', () => ({ value: { isFile: true } }))
  on('fs.read', () => ({ value: JSON.stringify({ name: 'some-other-cli' }) }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    if (e.argv[0] === 'kipu') return { value: { exitCode: 127, stdout: '', stderr: 'not found', isStdoutTruncated: false, isStderrTruncated: false } }
    return { value: { exitCode: 0, stdout: '/work/other\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/work/other', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  expect(runs.some(argv => argv[0] === 'node')).toBe(false)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No kipu here/ })).toBeTruthy()
  await ui.unmount()
})

test('a project with no records says so instead of drawing an empty pane', async ($, on) => {
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/empty' }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'kipu' && e.argv[1] === '--help') return { value: { exitCode: 0, stdout: 'kipu', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    const empty = { status: 'ok', version: 'e3b0c44298fc1c14', format: 'rows', root: 'empty', lanes: 0, rows: [], waiting: [] }
    return { value: { exitCode: 0, stdout: JSON.stringify(empty), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/work/empty', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /No kipu records in this project yet/ })).toBeTruthy()
  await ui.unmount()
})

test('folding next-action changes leaves no doubled straight connector rows', async () => {
  const node = (kind: string) => ({ kind: 'node' as const, cells: [{ text: '●', lane: 0 }], node: { work: 'a', kind, label: kind, title: '', at: null, lane: 0, glyph: '●', head: false } })
  const line = { kind: 'link' as const, cells: [{ text: '│', lane: 0 }] }
  const rows = [node('work_current'), line, node('next_changed'), line, node('work_created')]
  expect(visibleRows(rows, true).map(r => r.kind)).toEqual(['node', 'link', 'node'])
  expect(visibleRows(rows, false)).toHaveLength(5)
  const turn = { kind: 'link' as const, cells: [{ text: '├', lane: 0 }, { text: '╮', lane: 1 }] }
  // folding leaves a straight row right above a turn row: the turn row alone carries the lines
  expect(visibleRows([node('work_current'), line, node('next_changed'), turn, node('work_created')], true).map(r => r.cells[0]!.text)).toEqual(['●', '├', '●'])
})

test('Enter on a row opens that record above the map, as `kipu show` prints it, and close puts it away', async ($, on) => {
  const runs: string[][] = []
  const map = structuredClone(shop)
  map.rows[0]!.node!.ref = 'cart'
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[1] === '--help') return ok('kipu')
    if (e.argv[1] === 'show' && e.argv[2] === 'wide') return ok(`chain        ${'A'.repeat(1900)}END`) // one logical line, 26 rows at the 76 cells inside the frame
    if (e.argv[1] === 'show') return ok(e.argv[2] === 'long' ? Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') : 'cart · work active\npurpose      장바구니\nnext         결제 연동\n')
    return ok(JSON.stringify(map))
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'row:0' })
  expect(runs).toContainEqual(['kipu', 'show', 'cart'])
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^▸ $/ })).toBeTruthy() // the open row is marked
  await ui.press({ key: 'close' })
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /^▸ $/ })).toBeFalsy()
  // Enter on the open row again puts it away too: back to the map alone
  await ui.press({ key: 'row:0' })
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeTruthy()
  await ui.press({ key: 'row:0' })
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeFalsy()
  // a long record pages: the first window, then n shows the rest, and the kind travels with the id
  map.rows[1]!.node!.ref = 'long'
  map.rows[1]!.node!.refKind = 'work'
  await $.command.run({ command: 'goal-map' })
  await ui.press({ key: 'row:1' })
  expect(runs).toContainEqual(['kipu', 'show', 'long', '--kind', 'work'])
  expect(await ui.find({ type: 'Text', text: /^line 0$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^line 19$/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /lines 1–9 of 20/ })).toBeTruthy()
  await ui.press({ key: 'detail-next' })
  await ui.press({ key: 'detail-next' })
  expect(await ui.find({ type: 'Text', text: /^line 19$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^line 0$/ })).toBeFalsy()
  // one very long line is cut into rows of the pane's width and paged like any other: its end is reachable
  map.rows[1]!.node!.ref = 'wide'
  await $.command.run({ command: 'goal-map' })
  await ui.press({ key: 'row:1' })
  expect(await ui.find({ type: 'Text', text: /lines 1–9 of 26/ })).toBeTruthy() // 76 cells inside the frame
  expect(await ui.find({ type: 'Text', text: /END$/ })).toBeFalsy()
  await ui.press({ key: 'detail-next' })
  await ui.press({ key: 'detail-next' })
  expect(await ui.find({ type: 'Text', text: /END$/ })).toBeTruthy()
  await ui.unmount()
})

test('rows are cut by terminal cells: a wide character takes two', async () => {
  expect(wrapRows(['abcdefghijklmnop'], 10)).toEqual(['abcdefghij', 'klmnop'])
  expect(wrapRows(['가나다라마바사아자차카'], 10)).toEqual(['가나다라마', '바사아자차', '카'])
  expect(wrapRows(['', 'x'], 10)).toEqual(['', 'x'])
})

test('a row keeps to one line: text is cut to the cells left, with …', async () => {
  expect(fitCells('short', 10)).toBe('short')
  expect(fitCells('abcdefghijkl', 10)).toBe('abcdefghi…')
  expect(fitCells('가나다라마바', 7)).toBe('가나다…')
  expect(fitCells('가나다', 6)).toBe('가나다')
})

test("a lane whose head is on a newer page is named on its topmost row here with ↑; one with no head row listed, without", async ($, on) => {
  let map = structuredClone(shop)
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv[1] === '--help' ? 'kipu' : JSON.stringify(map), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  // a short pane: the map pages, and product's head is on the first page
  const short = { ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 8 } } }
  let ui = await $.ui.mount({ ...short, surface: 'terminal' })
  let found = false
  for (let page = 0; page < 10 && !found; page++) {
    found = !!(await ui.find({ type: 'Text', text: /^ product ↑$/ }))
    if (!found && (await ui.find({ type: 'Button', key: 'older' }))) await ui.press({ key: 'older' })
  }
  expect(found).toBe(true)
  await ui.unmount()
  // no head row for product at all (as when nothing lists it): its name is carried without an arrow
  map = structuredClone(shop)
  for (const r of map.rows) if (r.node?.work === 'product') r.node.head = false
  await $.command.run({ command: 'goal-map' })
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^ product $/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /product ↑/ })).toBeFalsy()
  await ui.unmount()
})

test('a work and a decision sharing an id are two rows: Enter on the other one opens it, and only the pressed point is marked', async ($, on) => {
  const runs: string[][] = []
  const map = structuredClone(shop)
  map.rows[0]!.node!.ref = 'x'
  map.rows[0]!.node!.refKind = 'work'
  const decisionRow = map.rows.findIndex((r, i) => i > 0 && r.node)
  map.rows[decisionRow]!.node!.ref = 'x'
  map.rows[decisionRow]!.node!.refKind = 'decision'
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[1] === '--help') return ok('kipu')
    if (e.argv[1] === 'show') return ok(`x · ${e.argv[4]}`)
    return ok(JSON.stringify(map))
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'row:0' })
  await ui.press({ key: `row:${decisionRow}` })
  expect(runs).toContainEqual(['kipu', 'show', 'x', '--kind', 'work'])
  expect(runs).toContainEqual(['kipu', 'show', 'x', '--kind', 'decision'])
  expect(await ui.find({ type: 'Text', text: /^x · decision$/ })).toBeTruthy()
  expect((await ui.findAll({ type: 'Text', text: /^▸ $/ })).length).toBe(1)
  await ui.unmount()
})

test('a whole row stays within the pane: narrow panes and the longest work names', async () => {
  const at = '2026-11-28T01:00:00.000+09:00'
  const node = (work: string) => ({ work, kind: 'decision_recorded', label: 'Decision recorded', title: '아주 긴 결정 제목이 여기에 들어갑니다 '.repeat(5), at, lane: 0, glyph: '●', head: true, waiting: '결정 필요' })
  const row = (lanes: number, work: string) => ({ kind: 'node' as const, cells: Array.from({ length: lanes * 2 }, () => ({ text: '│', lane: 0 })), node: node(work) })
  const width = (r: ReturnType<typeof row>, columns: number, open: boolean, name: string) => {
    const p = fitRow(r, columns, open, name)
    return r.cells.length + cellsOf(p.mark + p.time + p.chip + p.waiting + p.text)
  }
  for (const columns of [20, 30, 40, 80]) {
    for (const lanes of [1, 3, 6]) {
      for (const name of [' cart ', ` ${'w'.repeat(64)} `, ' 한글작업이름 ↑']) expect(width(row(lanes, 'w'), columns, true, name)).toBeLessThanOrEqual(Math.max(columns - 1, lanes * 2))
    }
  }
  expect(fitCells('abc', 0)).toBe('')
})

test('a slower record still loading does not replace a later move to another row of the open record', async () => {
  let state: Detail = { status: 'closed' }
  const pending = new Map<string, (lines: string[]) => void>()
  const c: Chooser = {
    get: async () => state,
    set: async next => (state = next(state)),
    rewind: async () => undefined,
    show: (ref) => (ref === 'B' ? new Promise(resolve => pending.set('B', resolve)) : Promise.resolve([`record ${ref}`])),
  }
  const choices = new Choices()
  await choices.choose(c, 'A', 'work', 0, 'A1')
  const slow = choices.choose(c, 'B', 'work', 1, 'B1') // B is still loading
  for (let i = 0; i < 50 && !pending.has('B'); i++) await Promise.resolve()
  await choices.choose(c, 'A', 'work', 0, 'A2') // the person moves to another row of A, which is open
  pending.get('B')!(['record B'])
  await slow
  expect(state).toMatchObject({ status: 'open', ref: 'A', point: 'A2', lines: ['record A'] })
  // and closing while a record loads keeps it closed
  pending.clear()
  const late = choices.choose(c, 'B', 'work', 1, 'B1')
  for (let i = 0; i < 50 && !pending.has('B'); i++) await Promise.resolve() // B has started loading
  await choices.close(c)
  pending.get('B')!(['record B'])
  await late
  expect(state).toEqual({ status: 'closed' })
})

test('a close during the last step of opening still wins', async () => {
  let state: Detail = { status: 'closed' }
  let releaseRewind: (() => void) | null = null
  const c: Chooser = {
    get: async () => state,
    set: async next => (state = next(state)),
    rewind: () => new Promise<void>(resolve => (releaseRewind = resolve)),
    show: async ref => [`record ${ref}`],
  }
  const choices = new Choices()
  const opening = choices.choose(c, 'B', 'work', 1, 'B1')
  for (let i = 0; i < 50 && !releaseRewind; i++) await Promise.resolve() // B has loaded, its page is being rewound
  await choices.close(c)
  releaseRewind!()
  await opening
  expect(state).toEqual({ status: 'closed' })
})

test('on a desktop the row text is the button (a native button drops its colours): pressing it opens the record', async ($, on) => {
  const runs: string[][] = []
  const map = structuredClone(shop)
  map.rows[0]!.node!.ref = 'cart'
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (e.argv[1] === '--help') return ok('kipu')
    if (e.argv[1] === 'show') return ok('cart · work active\npurpose      장바구니\n')
    return ok(JSON.stringify(map))
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const row = await ui.find({ key: 'row:0' })
  expect(row?.type).toBe('Button')
  expect(row!.text).toMatch(/Recorded as active/)
  expect(row!.text).not.toMatch(/[◉●│]/) // the coloured graph stays outside it
  await ui.press({ key: 'row:0' })
  expect(runs).toContainEqual(['kipu', 'show', 'cart'])
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^▸ $/ })).toBeTruthy() // the open row is marked here too
  expect((await ui.find({ key: 'row:0' }))!.text).not.toMatch(/^ /) // the button's text does not lean on a leading space
  await ui.press({ key: 'row:0' })
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeFalsy()
  // a name long enough to use up the row still leaves something to press
  map.rows[0]!.node!.work = 'w'.repeat(64)
  await $.command.run({ command: 'goal-map' })
  const long = await ui.find({ key: 'row:0' })
  expect(long?.type).toBe('Button')
  await ui.press({ key: 'row:0' })
  expect(await ui.find({ type: 'Text', text: /purpose\s+장바구니/ })).toBeTruthy()
})
