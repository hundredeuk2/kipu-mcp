import { expect, test } from 'claude-code/testing'

import { fitCells, visibleRows, wrapRows } from '../hooks/register.tsx'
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

test("a lane whose head row is on another page is named on its topmost row here, pointing up", async ($, on) => {
  const map = structuredClone(shop)
  for (const r of map.rows) if (r.node?.work === 'product') r.node.head = false // product's head is off this page
  on('command.register', () => ({ value: { command: 'goal-map' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.every', () => ({ value: undefined }))
  on('clock.now', () => ({ value: 0 }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: e.argv[1] === '--help' ? 'kipu' : JSON.stringify(map), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'goal-map' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^ product ↑$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^ cart $/ })).toBeTruthy() // a head on this page keeps its own chip
  await ui.unmount()
})
