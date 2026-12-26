import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { commandKey } from '../hooks/eta'
import type { LogRow } from '../hooks/history'
import { PROGRESS_TOOL } from '../hooks/report'

const PLUGIN = 'session-progress'

type Clock = { advance: (ms: number) => Promise<void> }

/** The engine beneath the mod. A `slow …` Bash call, or a round of the `slow` model, answers only when the test releases it, so it takes the clock time the test gives it. */
/** Frames the frame loop painted, by Raster key. */
const blits: Record<string, number> = {}

function engineBottom(on: On, usage: () => Record<string, unknown> | null = () => ({})) {
  const held: (() => void)[] = []
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: '/repo' }))
  on('tool.register', ($, e) => ({ value: { tool: `mcp__${PLUGIN}__${e.name}` } }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.blit', ($, e) => {
    const key = String((e as { key?: unknown }).key)
    blits[key] = (blits[key] ?? 0) + 1
    return { value: {} }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine-band</Text>
  })
  on('turn.step', async function* ($, e) {
    if (e.model === 'slow') await new Promise<void>(resolve => held.push(resolve))
    const used = usage()
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'tool_use' as const,
      usage: used === null ? null : { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5', ...used },
    } as never
  })
  on('tool.call', async ($, e) => {
    if (e.tool === 'Bash' && typeof e.command === 'string' && e.command.startsWith('slow')) await new Promise<void>(resolve => held.push(resolve))
    if (e.tool === 'Bash' && typeof e.command === 'string' && e.command.includes('refused')) return { deny: 'refused' } as never
    if (e.tool === 'Agent') return { result: { agentId: 'a1', agentType: 'general-purpose' } } as never
    if (String(e.tool) === 'ExitPlanMode') {
      await new Promise<void>(resolve => held.push(resolve))
      if ((e as { plan?: unknown }).plan === 'turned down') return { result: 'The user wants changes.', isError: true } as never
    }
    return { result: e.tool === 'TodoWrite' ? { oldTodos: [], newTodos: e.todos } : 'ok' } as never
  })
  return { release: () => held.splice(0).forEach(resolve => resolve()) }
}

/** One model round: of the main loop's turn, or of a subagent's loop. */
async function round($: Engine, index: number, loop: { turnId?: string; agentId?: string; model?: string } = {}) {
  const turnId = loop.turnId ?? loop.agentId ?? 't1'
  const args = { turnId, index, model: loop.model ?? 'claude-opus-5-5', messageCount: 1, ...(loop.agentId === undefined ? {} : { agentId: loop.agentId }) }
  const s = $.turn.step(args as Parameters<Engine['turn']['step']>[0])
  for await (const _ of s) {
    // drain
  }
}

/** The mod's store in memory, holding `entries` at the start. */
const stored = (entries: Record<string, unknown>) => (on: On) => mock.store(on, entries)

/** A turn with two rounds 10 s apart, so its pace is 10 s; the clock stands 10 s into the turn. `store` answers the mod's store. */
async function pacedTurn($: Engine, on: On, store: (on: On) => void = stored({}), usage?: () => Record<string, unknown> | null) {
  const { release } = engineBottom(on, usage)
  store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'build it', turnId: 't1' })
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  return { clock, release }
}

/** Another turn on the same clock, its rounds 10 s apart too. */
async function pacedNext($: Engine, clock: Clock, turnId: string) {
  await $.turn.start({ text: 'go on', turnId })
  await round($, 0, { turnId })
  await clock.advance(10_000)
  await round($, 1, { turnId })
}

/** A Bash call that runs `ms` of the clock. */
async function slowBash($: Engine, clock: Clock, release: () => void, command: string, ms: number, isBackground = false) {
  const ran = $.tool.call({ tool: 'Bash', command, ...(isBackground ? { run_in_background: true } : {}) } as never)
  await clock.advance(0) // let the mod note the call's start before the clock moves
  await clock.advance(ms)
  release()
  await ran
}

/** A call of the mod's own tool, in the main loop or a subagent's. */
const report = async ($: Engine, input: Record<string, unknown>, agentId?: string) =>
  (await $.tool.call({ tool: PROGRESS_TOOL, ...input, ...(agentId === undefined ? {} : { agentId }) } as never)) as { result?: unknown }
const restart = ($: Engine) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const done = (turnId: string, durationMs: number) => ({ turnId, durationMs, answer: 'ok', isAborted: false, reason: 'answer' as const })
const aborted = (turnId: string, durationMs: number) => ({ turnId, durationMs, answer: '', isAborted: true, reason: 'aborted' as const })
const MS = { m: { do: 'fix the parser', size: 'm' }, s: { do: 'update the tests', size: 's' }, l: { do: 'rework the cache', size: 'l' } }
const todos = [
  { content: 'Write types', status: 'completed' as const, activeForm: 'Writing types' },
  { content: 'Write tests', status: 'in_progress' as const, activeForm: 'Writing tests' },
  { content: 'Validate', status: 'pending' as const, activeForm: 'Validating' },
]

/** The bar's cells read back as text: its track glyphs and its label. */
function rasterText(cells: string): string {
  const bytes = Uint8Array.from(atob(cells), c => c.charCodeAt(0))
  const words = new Uint32Array(bytes.buffer)
  let text = ''
  for (let i = 0; i < words.length; i += 3) text += String.fromCodePoint(words[i] ?? 0x20)
  return text
}

type Surface = 'terminal' | 'desktop'

const mountBand = ($: Engine, surface: Surface, isWorking: boolean, columns: number, view: { agentId?: string }) =>
  $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 30, bodyColumns: columns, scroll: { offset: 0, bodyRows: 30 }, view },
  })

/** Everything a band shows: its elements' text, the terminal's bars (not its spinner) read back, the desktop's bar described; and the colours of a `↑`. */
async function seen($: Engine, surface: Surface, isWorking = true, columns = 80, view: { agentId?: string } = {}) {
  const ui = await mountBand($, surface, isWorking, columns, view)
  const texts = (await ui.findAll({})).map(el => el.text)
  // The bars alone: the spinner is a Raster of a few cells too.
  const bars = (await ui.findAll({ type: 'Raster' })).filter(el => !/spin$/.test(el.key ?? '')).map(bar => rasterText(String(bar.props.cells)))
  const breaths = (await ui.findAll({ type: 'Raster' })).filter(el => /breath$/.test(el.key ?? '')).map(el => el.key)
  const svgs = (await ui.findAll({ type: 'Svg' })).map(svg => String(svg.props.alt))
  const colors = (await ui.findAll({ type: 'Text', text: /↑/ })).map(el => String(el.props.color))
  await ui.unmount()
  return { all: [...texts, ...bars, ...svgs], bars, breaths, colors }
}
const has = (shown: { all: string[] }, re: RegExp) => shown.all.some(t => re.test(t))

/** The desktop bar's fill in percent, read off its boxes: the fill and a span it just gained; -1 with no bar. */
function desktopFill(boxes: readonly { key: string | undefined; props: Record<string, unknown> }[]): number {
  if (!boxes.some(box => box.key === 'bar')) return -1
  const runs = boxes.filter(box => box.key === 'bar-fill' || box.key === 'bar-gain')
  return runs.reduce((sum, box) => sum + parseFloat(String(box.props.width)), 0)
}

/** The desktop bar's filled width, in percent; -1 for a band with no bar. */
async function fillWidth($: Engine) {
  const ui = await mountBand($, 'desktop', true, 80, {})
  const fill = desktopFill(await ui.findAll({ type: 'Box' }))
  await ui.unmount()
  return fill
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a report puts the countdown on the bar, at this turn's pace`, async ($, on) => {
    const { clock } = await pacedTurn($, on)
    await report($, { left: [MS.m, MS.s] })
    await clock.advance(1_000)
    expect(has(await seen($, surface), /~1m 20s left/)).toBe(true)
  })

  test(`${surface}: a countdown that grows turns amber with ↑ for 5 s`, async ($, on) => {
    const { clock } = await pacedTurn($, on)
    await report($, { left: [MS.s, MS.s] })
    await clock.advance(1_000)
    await report($, { left: [MS.s, MS.s, MS.l] })
    const grown = await seen($, surface)
    expect(has(grown, /~3m left \(2–4m\) ↑/)).toBe(true)
    if (surface === 'desktop') expect(grown.colors).toContain('#d8a64a')
    await clock.advance(6_000)
    const later = await seen($, surface)
    expect(has(later, /~3m left/)).toBe(true)
    expect(has(later, /left( \([^)]*\))? ↑/), 'the label, not the token count (20↑ 20↓)').toBe(false)
  })
}

test('the countdown runs down as time passes', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(31_000)
  expect(has(await seen($, 'terminal'), /~50s left/)).toBe(true)
})

test('a task list gets the countdown in place of its share done', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await $.tool.call({ tool: 'TodoWrite', todos })
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /~1m 50s left/)).toBe(true)
  expect(has(shown, /%/)).toBe(false)
})

test('a sized item that finishes is learned, and the next session reads it back from the store', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [{ do: 'a', size: 's' }] })
  await clock.advance(200_000) // 20 rounds at this pace
  await report($, { done: 1 })
  await $.turn.complete(done('t1', 210_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'b', size: 's' }, { do: 'c', size: 's' }] })
  await clock.advance(1_000)
  // With the seeds alone this reads ~50s; the learned 20 rounds lift the median of an `s` to 2.5.
  expect(has(await seen($, 'terminal'), /~1m left/)).toBe(true)
})

/** Rounds 10 s apart from `from` to `to`, the clock moving with them: Claude at work without reporting. */
async function rounds($: Engine, clock: Clock, from: number, to: number, loop: { turnId?: string; agentId?: string } = {}) {
  for (let i = from; i <= to; i++) {
    await clock.advance(10_000)
    await round($, i, loop)
  }
}

test('the one item still listed when Claude answers is learned, from when it came on top to the closing round', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [{ do: 'a', size: 's' }] })
  await rounds($, clock, 2, 21) // the closing round starts 200 s, 20 rounds, after the report
  await $.turn.complete(done('t1', 210_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'b', size: 's' }, { do: 'c', size: 's' }] })
  await clock.advance(1_000)
  // As when it is reported done: the learned 20 rounds lift the median of an `s` to 2.5.
  expect(has(await seen($, 'terminal'), /~1m left/)).toBe(true)
})

test('an item reported done before the answer is learned once, not again at the answer', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [{ do: 'a', size: 's' }, { do: 'b', size: 's' }] })
  await rounds($, clock, 2, 21)
  await report($, { done: 1 }) // `a` took 20 rounds; `b` comes on top now
  await rounds($, clock, 22, 22) // and the closing round starts 1 round later
  await $.turn.complete(done('t1', 220_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'c', size: 's' }, { do: 'd', size: 's' }] })
  await clock.advance(1_000)
  // Seeds with 20 and 1 added: [1, 1, 1.5, 2, 3, 4, 20], median 2. Learned twice, `a` would make it 2.5 (~1m).
  expect(has(await seen($, 'terminal'), /~50s left/)).toBe(true)
})

for (const [name, ended, left] of [
  ['with two items still listed, neither is learned', done, [{ do: 'a', size: 's' }, { do: 'b', size: 's' }]],
  ['an interrupted turn learns no open item', aborted, [{ do: 'a', size: 's' }]],
] as const) {
  test(`at the end of a turn: ${name}`, async ($, on) => {
    const { clock } = await pacedTurn($, on)
    await report($, { left: [...left] })
    await rounds($, clock, 2, 21)
    await $.turn.complete(ended('t1', 210_000))
    await restart($)
    await pacedNext($, clock, 't2')
    await report($, { left: [{ do: 'c', size: 's' }, { do: 'd', size: 's' }] })
    await clock.advance(1_000)
    // The seeds alone: 20 s, 20 s and a round, less the second spent.
    expect(has(await seen($, 'terminal'), /~50s left/)).toBe(true)
  })
}

test("a foreground command's time is learned for this project; a background one's is not", async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await slowBash($, clock, release, 'slow 30', 30_000)
  await slowBash($, clock, release, 'slow 5', 5_000, true)
  await $.turn.complete(done('t1', 50_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'run it', run: 'slow 30' }, { do: 'run that', run: 'slow 5' }] })
  await clock.advance(1_000)
  // `slow 30` by its one run (30 s), `slow 5` as an `m` (50 s), and a round: 1m 30s.
  expect(has(await seen($, 'terminal'), /~1m 30s left/)).toBe(true)
})

test("an interrupted turn keeps no command times: an interrupted command's time is not its run time", async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await slowBash($, clock, release, 'slow 30', 30_000)
  await $.turn.complete(aborted('t1', 40_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'run it', run: 'slow 30' }, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test("a refused command's wait is not learned as its run time", async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await slowBash($, clock, release, 'slow 30 refused', 30_000)
  await $.turn.complete(done('t1', 40_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'run it', run: 'slow 30 refused' }, MS.s] })
  await clock.advance(1_000)
  // As an `m` it reads 1m 20s; learned from the refusal it would read ~1m.
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test("a finished run item's long round stays out of the pace", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [{ do: 'run it', run: 'npm test' }, MS.s] })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  // The round after the command takes 180 s of the clock; holding the call itself that long runs past the kit's budget for a hook.
  await clock.advance(180_000)
  await round($, 2)
  await report($, { done: 1 })
  await clock.advance(1_000)
  // The pace is still 10 s: the `s` item's 20 s less the second spent, and a round. With the long round counted it reads minutes.
  expect(has(await seen($, 'terminal'), /~30s left/)).toBe(true)
})

test('a reload mid-turn keeps the countdown', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  await restart($)
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test('down to its answer, yet still at work two rounds later, Claude loses its countdown', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  await report($, { left: [] })
  expect(has(await seen($, 'terminal'), /~10s left/)).toBe(true)
  for (const index of [2, 3]) {
    await clock.advance(1_000)
    await round($, index)
  }
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/)).toBe(false)
})

test('done before any list is answered, and changes nothing', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  expect((await report($, { done: 1 })).result).toBe('ok')
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test('eta: off keeps the share done and draws no countdown', { options: { eta: 'off' } }, async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await $.tool.call({ tool: 'TodoWrite', todos })
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /50%/)).toBe(true)
  expect(has(shown, /left/)).toBe(false)
})

test('desktop: a redraw moves the fill alone and hands the page every image unchanged, so nothing on the band reloads', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const ui = await mountBand($, 'desktop', true, 80, {})
  const images = async () =>
    (await ui.findAll({ type: 'Svg' })).map(svg => ({ alt: String(svg.props.alt), source: String(svg.props.source), isInteractive: svg.props.isInteractive === true }))
  const first = await images()
  const fill = desktopFill(await ui.findAll({ type: 'Box' }))
  await clock.advance(5_000) // five of the band's once-a-second redraws, the countdown's fill moving on
  const later = await images()
  const moved = desktopFill(await ui.findAll({ type: 'Box' }))
  await ui.unmount()
  expect(fill).toBeGreaterThan(0)
  expect(moved, 'the fill moved on').toBeGreaterThan(fill)
  expect(later, 'the same markup in every image').toEqual(first)
  expect(first.filter(img => img.isInteractive).map(img => img.alt), 'the spinner alone is drawn in a frame').toEqual(['Working'])
})

test('a planned bar moves back when tasks are added, names them, and shows the span it gave back draining away', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await $.tool.call({ tool: 'TodoWrite', todos })
  await clock.advance(1_000)
  const before = await fillWidth($)
  expect(before).toBeGreaterThan(0)
  const more = ['Document', 'Release', 'Announce'].map(content => ({ content, status: 'pending' as const, activeForm: content }))
  await $.tool.call({ tool: 'TodoWrite', todos: [...todos, ...more] })
  const drop = async () => {
    const ui = await mountBand($, 'desktop', true, 80, {})
    const box = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'bar-drop')
    await ui.unmount()
    return box?.props
  }
  expect((await drop())?.backgroundColor, 'the span given back, in amber').toBe('#d8a64a')
  await clock.advance(1_000)
  expect(await fillWidth($)).toBeLessThan(before)
  await clock.advance(1_000)
  expect(await drop(), 'drained away').toBeUndefined()
  expect(has(await seen($, 'desktop'), /\+3 tasks · ~\d+m left/)).toBe(true)
  await clock.advance(6_000)
  expect(has(await seen($, 'desktop'), /\+3 tasks/), 'the note goes with the ↑').toBe(false)
})

test('on a narrow terminal the label shortens so the bar keeps its 20 cells', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const { bars } = await seen($, 'terminal', true, 30)
  const bar = bars.find(text => text.length > 1) ?? ''
  expect(bar.endsWith(' ~1m 20s')).toBe(true)
  expect(bar).not.toMatch(/left/)
  expect(bar.length).toBeLessThan(30)
})

test("the band lists Claude's items with an estimate on each, and names the one in progress", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const before = await seen($, 'terminal')
  expect(has(before, /^ fix the parser$/)).toBe(true)
  expect(before.breaths, 'its mark breathes').toEqual(['breath'])
  expect(has(before, /○ update the tests/)).toBe(true)
  expect(has(before, /~50s/)).toBe(true)
  expect(has(before, /~20s/)).toBe(true)
  expect(has(before, /Fix the parser/)).toBe(true)
  expect(has(before, /0\/2 items/)).toBe(true)

  await report($, { done: 1 })
  await clock.advance(1_000)
  const after = await seen($, 'terminal')
  expect(has(after, /✓ fix the parser/)).toBe(true)
  expect(has(after, /Update the tests/)).toBe(true)
  expect(has(after, /1\/2 items/)).toBe(true)
})

test('the mark of the item in progress breathes between redraws, and stops when no item is', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const painted = async () => {
    const ui = await mountBand($, 'terminal', true, 80, {})
    for (const key of Object.keys(blits)) delete blits[key]
    for (let i = 0; i < 14; i++) await clock.advance(70)
    const taken = blits.breath ?? 0
    await ui.unmount()
    return taken
  }
  expect(await painted()).toBeGreaterThan(7)
  await report($, { done: 2 })
  await clock.advance(1_000)
  expect(await painted(), 'every item done').toBe(0)
})

test("an item's estimate sits in a box that cannot shrink, so the estimate never wraps", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const ui = await mountBand($, 'terminal', true, 30, {})
  const trails = await ui.findAll({ type: 'Box', text: /^ ~\d/ })
  await ui.unmount()
  expect(trails).toHaveLength(2)
  expect(trails.every(box => box.props.flexShrink === 0)).toBe(true)
})

test('stepRows: never lists no items, and the headline still names the one in progress', { options: { stepRows: 'never' } }, async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /fix the parser/)).toBe(false)
  expect(shown.breaths).toEqual([])
  expect(has(shown, /Fix the parser/)).toBe(true)
})

test('a task list keeps its rows and count when Claude also reports: Claude Code draws its list', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await $.tool.call({ tool: 'TodoWrite', todos })
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /1\/3 tasks/)).toBe(true)
  expect(has(shown, /Writing tests/)).toBe(true)
  expect(has(shown, /fix the parser/)).toBe(false)
  expect(has(shown, /~1m 20s left/), 'the report still drives the countdown').toBe(true)
})

/** A main turn that starts subagent a1, whose own rounds are 10 s apart; the clock stands 10 s in. */
async function withSubagent($: Engine, on: On, store: (on: On) => void = stored({})) {
  engineBottom(on)
  store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'review the branch', turnId: 't1' })
  for (const command of ['git status', 'git log', 'git diff']) await $.tool.call({ tool: 'Bash', command })
  await $.tool.call({ tool: 'Agent', description: 'Review the branch', prompt: 'Review it.', subagent_type: 'general-purpose' })
  await round($, 0, { agentId: 'a1' })
  await clock.advance(10_000)
  await round($, 1, { agentId: 'a1' })
  return clock
}

test("a subagent's one item still listed when it answers is learned too", async ($, on) => {
  const clock = await withSubagent($, on)
  await report($, { left: [{ do: 'a', size: 's' }] }, 'a1')
  await rounds($, clock, 2, 21, { agentId: 'a1' })
  await $.turn.complete({ ...done('a1-turn', 210_000), agentId: 'a1' } as never)
  await $.turn.complete(done('t1', 220_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'b', size: 's' }, { do: 'c', size: 's' }] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~1m left/)).toBe(true)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a subagent's band counts down its own report and lists its items`, async ($, on) => {
    const clock = await withSubagent($, on)
    await report($, { left: [MS.m, MS.s] }, 'a1')
    await clock.advance(1_000)
    const shown = await seen($, surface, true, 80, { agentId: 'a1' })
    expect(has(shown, /~1m 20s left/)).toBe(true)
    if (surface === 'terminal') expect(has(shown, /^ fix the parser$/) && shown.breaths.includes('agent-breath'), 'its row, its mark breathing').toBe(true)
    else expect(has(shown, /^fix the parser$/) && has(shown, /^In progress$/), 'its row, with the in-progress icon').toBe(true)
    expect(has(shown, /0\/2 items/)).toBe(true)
  })

  test(`${surface}: a main turn waiting on its subagent shows that subagent's countdown`, async ($, on) => {
    const clock = await withSubagent($, on)
    await report($, { left: [MS.l] }, 'a1')
    await clock.advance(11_000)
    await $.turn.complete(done('t1', 21_000))
    await clock.advance(2_000)
    const shown = await seen($, surface, false)
    expect(has(shown, /Waiting for 1 subagent/)).toBe(true)
    expect(has(shown, /~2m left/)).toBe(true)
  })
}

test('a main turn with its own countdown shows none once it waits on a subagent that has none', async ($, on) => {
  engineBottom(on)
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'review the branch', turnId: 't1' })
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~1m 20s left/), 'its own countdown first').toBe(true)
  await $.tool.call({ tool: 'Agent', description: 'Review the branch', prompt: 'Review it.', subagent_type: 'general-purpose' })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/)).toBe(false)
})

test("an earlier turn's background subagent does not hold this turn's countdown", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await $.tool.call({ tool: 'Agent', description: 'Review the branch', prompt: 'Review it.', subagent_type: 'general-purpose' })
  await $.turn.complete(done('t1', 11_000))
  await clock.advance(1_000)
  await pacedNext($, clock, 't2')
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  // a1 runs on with no estimate, yet this turn did not start it.
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test('the summary compares the turn\'s time as first estimated with the time it took', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(done('t1', 75_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false), /^estimated ~1m 30s · took 1m 15s$/)).toBe(true)
})

test('after a re-plan the summary also says what the first estimate was for, what was added, and the last estimate', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(30_000)
  await report($, { left: [MS.m, MS.s, MS.l, { do: 'document it', size: 's' }] })
  await clock.advance(60_000)
  await $.turn.complete(done('t1', 105_000))
  await clock.advance(2_000)
  const shown = await seen($, 'terminal', false)
  expect(has(shown, /^estimated ~1m 30s for 2 items · took 1m 45s · re-planned \(\+2\) → (~[^·]+|a few seconds) left at 40s$/)).toBe(true)
})

/** `n` past turns first estimated at 1m (40 s–1m 30s), before calibration existed, that each took 2m. */
const logged = (n: number, row: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => ({ at: i, firstAtMs: 10_000, estimatedMs: 60_000, lowMs: 40_000, highMs: 90_000, tookMs: 120_000, source: 'progress', ...row }))

test('past turns that took twice their first estimate scale the countdown up', async ($, on) => {
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.log': logged(50) }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  // 79 s raw, times 2^(5/6): about 2m 21s, which reads in whole minutes.
  expect(has(await seen($, 'terminal'), /~2m left/)).toBe(true)
})

test('fewer than 5 past turns on record leave the countdown as it was', async ($, on) => {
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.log': logged(4) }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test('the calibration measures each past estimate before calibration, so a correction that worked is kept, not undone', async ($, on) => {
  // Shown at 2m and right, but 1m before calibration: turns still take twice the raw estimate.
  const right = logged(50, { estimatedMs: 120_000, lowMs: 80_000, highMs: 180_000, raw: { ms: 60_000, lowMs: 40_000, highMs: 90_000 } })
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.log': right }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /~2m left/)).toBe(true)
})

test("the summary's estimate is the calibrated one the band showed", async ($, on) => {
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.log': logged(50) }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(done('t1', 75_000))
  await clock.advance(2_000)
  // 80 s raw at the first look, times 2^(5/6), from 10 s in: about 2m 33s, read as ~3m.
  expect(has(await seen($, 'terminal', false), /^estimated ~3m/)).toBe(true)
})

/** A store in memory, as `mock.store` keeps one, holding `entries` at the start; it also hands back the last row the mod wrote to its log, and what it keeps by key. */
function loggingStore(entries: Record<string, unknown>) {
  let log: LogRow[] = []
  const data = new Map<string, unknown>(Object.entries(entries))
  const kept = (key: string) => data.get(key) as Record<string, unknown>[] | undefined
  const store = (on: On) => {
    on('store.get', ($, e) => ({ value: data.get(e.key) }))
    on('store.set', ($, e) => {
      data.set(e.key, JSON.parse(JSON.stringify(e.value)))
      if (e.key === 'eta.log') log = e.value as LogRow[]
      return { value: undefined }
    })
  }
  return { store, lastRow: () => log[log.length - 1], kept }
}

test('a turn logs its first estimate before calibration beside the calibrated one it showed', async ($, on) => {
  const { store, lastRow } = loggingStore({ 'eta.version': 1, 'eta.log': logged(50) })
  const { clock } = await pacedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(done('t1', 75_000))
  const row = lastRow()
  expect(row?.raw?.ms).toBe(80_000)
  expect(Math.round(row?.estimatedMs ?? 0)).toBe(Math.round(80_000 * 2 ** (5 / 6)))
})

test('a measured command keeps its own time: the correction scales only the rest', async ($, on) => {
  const commands = { '/repo': { [commandKey('npm test')]: { samples: [600_000, 600_000, 600_000, 600_000, 600_000], lastUsed: 1 } } }
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.log': logged(50), 'eta.commands': commands }))
  await report($, { left: [{ do: 'test', run: 'npm test' }, MS.s] })
  await clock.advance(1_000)
  // 599 s of npm test as measured, and 30 s more times 2^(5/6): ~11m. Scaling the command too would read ~19m.
  expect(has(await seen($, 'terminal'), /~11m left/)).toBe(true)
})

test('an interrupted turn has no accuracy line', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(aborted('t1', 75_000))
  await clock.advance(2_000)
  const shown = await seen($, 'terminal', false)
  expect(has(shown, /⏱/)).toBe(false)
  expect(shown.bars.some(text => /%/.test(text)), 'a bar paced by time has no share to name').toBe(false)
})

for (const [name, ended, headline, shares] of [
  ['an interrupted subagent names no percentage', aborted, /Subagent interrupted/, false],
  ['an answering subagent shows 100%', done, /Subagent complete/, true],
] as const) {
  test(`a finished subagent's band: ${name}`, async ($, on) => {
    const clock = await withSubagent($, on)
    await report($, { left: [MS.m, MS.s] }, 'a1')
    await clock.advance(1_000)
    await $.turn.complete({ ...ended('a1-turn', 20_000), agentId: 'a1' } as never)
    await clock.advance(1_000)
    const shown = await seen($, 'terminal', false, 80, { agentId: 'a1' })
    expect(has(shown, headline)).toBe(true)
    expect(shown.bars.some(text => /100%/.test(text))).toBe(shares)
    expect(shown.bars.some(text => /%/.test(text))).toBe(shares)
  })
}

test('a subagent resumed after it answered does not learn its open item again', async ($, on) => {
  const clock = await withSubagent($, on)
  await report($, { left: [{ do: 'a', size: 's' }] }, 'a1')
  await rounds($, clock, 2, 21, { agentId: 'a1' })
  await $.turn.complete({ ...done('a1-turn', 210_000), agentId: 'a1' } as never)
  // Sent another message: a call of its own, more rounds, another answer.
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' } as never)
  await rounds($, clock, 22, 41, { agentId: 'a1' })
  await $.turn.complete({ ...done('a1-turn-2', 200_000), agentId: 'a1' } as never)
  await $.turn.complete(done('t1', 420_000))
  await restart($)
  await pacedNext($, clock, 't2')
  await report($, { left: [{ do: 'b', size: 's' }, { do: 'c', size: 's' }] })
  await clock.advance(1_000)
  // Learned once, the 20 rounds make an `s` 2.5 (~1m); learned again from its first start, 20 and 40 make it 3 (~1m 10s).
  expect(has(await seen($, 'terminal'), /~1m left/)).toBe(true)
})

test("a main turn waiting on a subagent logs the subagent's estimate before calibration as its raw one", async ($, on) => {
  const { store, lastRow } = loggingStore({ 'eta.version': 1, 'eta.log': logged(50) })
  const clock = await withSubagent($, on, store)
  await report($, { left: [MS.l] }, 'a1')
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  await report($, { left: [MS.s] })
  await $.turn.complete({ ...done('a1-turn', 20_000), agentId: 'a1' } as never)
  await $.turn.complete(done('t1', 30_000))
  // a1's `l` at 10 s in: 110 s and a round, 120 s before calibration (about 3m 34s after it).
  expect(Math.round(lastRow()?.raw?.ms ?? 0)).toBe(120_000)
})

test("a finished item and its turn's rounds are sampled into the store", async ($, on) => {
  const { store, kept } = loggingStore({})
  const { clock } = await pacedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await rounds($, clock, 2, 3)
  await clock.advance(1_000)
  await report($, { done: 1 })
  await rounds($, clock, 4, 4)
  await $.turn.complete(done('t1', 41_000))
  const items = kept('eta.items') ?? []
  const first = { kind: 'm', model: 'claude-opus-5-5', isAgent: false, ms: 21_000, steps: 2, tokensOut: 20, ctxGrowth: 0, toolMs: 0, paceAtStart: 10_000 }
  expect(items[0]).toEqual(first)
  expect(kept('eta.rounds')).toHaveLength(5)
  expect(kept('eta.rounds')![1]).toEqual({ model: 'claude-opus-5-5', isAgent: false, out: 10, growth: 0 })
})

test('a turn with no estimate samples no rounds', async ($, on) => {
  const { store, kept } = loggingStore({})
  await pacedTurn($, on, store)
  await $.turn.complete(done('t1', 20_000))
  expect(kept('eta.rounds')).toBe(undefined)
})

test("a resumed subagent's earlier rounds are sampled once", async ($, on) => {
  const { store, kept } = loggingStore({})
  const clock = await withSubagent($, on, store) // rounds 0 and 1
  await report($, { left: [{ do: 'a', size: 's' }] }, 'a1')
  await rounds($, clock, 2, 4, { agentId: 'a1' })
  await $.turn.complete({ ...done('a1-turn', 40_000), agentId: 'a1' } as never)
  expect(kept('eta.rounds')).toHaveLength(5)
  expect(kept('eta.rounds')!.every(r => r.isAgent === true)).toBe(true)
  await $.tool.call({ tool: 'Bash', command: 'ls', agentId: 'a1' } as never)
  await rounds($, clock, 5, 6, { agentId: 'a1' })
  await $.turn.complete({ ...done('a1-turn-2', 20_000), agentId: 'a1' } as never)
  expect(kept('eta.rounds')).toHaveLength(7)
})

// An `m` and an `s` are 80 s: at 10 s a round, 8 rounds, which the seeds price at about $0.24.

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the cost counts toward a forecast, with its range`, async ($, on) => {
    const { clock } = await pacedTurn($, on)
    await report($, { left: [MS.m, MS.s] })
    await clock.advance(1_000)
    const shown = await seen($, surface, true, 120)
    expect(has(shown, /of ~\$0\.24 \(\$0\.\d\d–0\.\d\d\) · 20 in/)).toBe(true)
    expect(has(shown, /20 out/), 'the output tokens give way to the forecast').toBe(false)
  })
}

test("a narrower band drops the forecast's range, then its tokens", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const medium = await seen($, 'terminal', true, 80)
  expect(has(medium, /of ~\$0\.24 · 20 in/)).toBe(true)
  const narrow = await seen($, 'terminal', true, 60)
  expect(has(narrow, /<\$0\.01\/~\$0\.24/)).toBe(true)
  expect(has(narrow, /20 in/)).toBe(false)
})

test('the forecast holds through a long command, and moves with the next round', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(30_000)
  const held = await seen($, 'terminal')
  expect(has(held, /~50s left/)).toBe(true)
  expect(has(held, /of ~\$0\.24/)).toBe(true)
  await round($, 2)
  await clock.advance(1_000)
  const moved = await seen($, 'terminal')
  expect(has(moved, /of ~\$/)).toBe(true)
  expect(has(moved, /of ~\$0\.24/)).toBe(false)
})

test('a turn with no countdown shows the cost alone', async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await clock.advance(50_000)
  const shown = await seen($, 'terminal', true, 120)
  expect(has(shown, /20 in · 20 out/)).toBe(true)
  expect(has(shown, /~\$/)).toBe(false)
})

test('a model with no price shows no forecast', async ($, on) => {
  const { clock } = await pacedTurn($, on, undefined, () => ({ model: 'some-other-model' }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const shown = await seen($, 'terminal', true, 120)
  expect(has(shown, /~1m 20s left/)).toBe(true)
  expect(has(shown, /\$/)).toBe(false)
})

test("a subagent's own band shows its own forecast, and none once it has answered", async ($, on) => {
  const clock = await withSubagent($, on)
  await report($, { left: [MS.m, MS.s] }, 'a1')
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal', true, 120, { agentId: 'a1' }), /of ~\$0\.24/)).toBe(true)
  await $.turn.complete({ ...done('a1-turn', 20_000), agentId: 'a1' } as never)
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal', true, 120, { agentId: 'a1' }), /~\$/)).toBe(false)
})

test('a main turn waiting on a subagent forecasts both together, and nothing while the subagent has none', async ($, on) => {
  const clock = await withSubagent($, on)
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  await report($, { left: [MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal', true, 120), /~\$/)).toBe(false)
  await report($, { left: [MS.m, MS.s] }, 'a1')
  await clock.advance(1_000)
  // The subagent's 8 rounds and the main turn's own 3 (an `s` and the answer), which time would not add up.
  expect(has(await seen($, 'terminal', true, 120), /of ~\$0\.32/)).toBe(true)
})

test("the summary compares the turn's cost as first estimated with what it cost, and the log keeps both", async ($, on) => {
  const { store, lastRow } = loggingStore({})
  const { clock } = await pacedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(done('t1', 75_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false, 120), /estimated ~\$0\.24 \(\$0\.\d\d–0\.\d\d\) · 20 in/)).toBe(true)
  const cost = lastRow()!.cost!
  expect(cost.lowUsd < cost.usd && cost.usd < cost.highUsd).toBe(true)
  expect(Math.round(cost.tookUsd * 1e6)).toBe(480) // two rounds of 10 in and 10 out
  expect(cost.agentsUsd).toBe(0)
})

test("after a re-plan the summary's cost says what it came to", async ($, on) => {
  const { clock } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(30_000)
  await report($, { left: [MS.m, MS.s, MS.l] })
  await clock.advance(30_000)
  await $.turn.complete(done('t1', 75_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false, 120), /estimated ~\$0\.24 → ~\$\d\.\d\d after re-plan/)).toBe(true)
})

test("the log keeps apart what a turn's subagents cost", async ($, on) => {
  const { store, lastRow } = loggingStore({})
  const clock = await withSubagent($, on, store) // the subagent's two rounds
  await $.turn.complete({ ...done('a1-turn', 10_000), agentId: 'a1' } as never)
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  await report($, { left: [MS.s] })
  await round($, 2)
  await $.turn.complete(done('t1', 20_000))
  const cost = lastRow()!.cost!
  expect(Math.round(cost.tookUsd * 1e6)).toBe(1_200)
  expect(Math.round(cost.agentsUsd * 1e6)).toBe(480)
})

test('an interrupted turn compares no cost', async ($, on) => {
  const { store, lastRow } = loggingStore({})
  const { clock } = await pacedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(60_000)
  await $.turn.complete(aborted('t1', 75_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false, 120), /estimated/)).toBe(false)
  expect(lastRow()).toBe(undefined)
})

test("an item reported done by a round still under way counts that round", async ($, on) => {
  const { store, kept } = loggingStore({})
  const { clock, release } = await pacedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(10_000)
  // Claude Code runs a round's tool calls as it streams, before the round is over.
  const under = round($, 2, { model: 'slow' })
  await clock.advance(1_000)
  await report($, { done: 1 })
  release()
  await under
  await rounds($, clock, 3, 3)
  await $.turn.complete(done('t1', 31_000))
  expect(kept('eta.items')![0]).toEqual({
    kind: 'm',
    model: 'claude-opus-5-5',
    isAgent: false,
    ms: 11_000,
    steps: 1,
    tokensOut: 10,
    ctxGrowth: 0,
    toolMs: 0,
    paceAtStart: 10_000,
  })
})

/** The total the band's cost counts toward, as it reads; null with none. */
async function forecastIn($: Engine) {
  const texts = (await seen($, 'terminal', true, 80)).all
  return texts.map(t => / of ~(\$[\d.]+) /.exec(t)?.[1]).find(t => t !== undefined) ?? null
}

test('a round just recorded is not forecast again beside what it spent', async ($, on) => {
  // Every round the same, past ones too: $0.20 each, two of them spent and eight left.
  const past = Array.from({ length: 20 }, () => ({ model: 'claude-opus-5-5', isAgent: false, out: 10_000, growth: 0 }))
  const { clock } = await pacedTurn($, on, stored({ 'eta.version': 1, 'eta.rounds': past }), () => ({ output_tokens: 10_000 }))
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(10_000)
  expect(await forecastIn($)).toBe('$2.00')
  await round($, 2) // on time: one more spent, one fewer left
  expect(await forecastIn($), 'at once, not only at the next look').toBe('$2.00')
})

test('a forecast waits for the round under way, which neither what is spent nor what is left counts yet', async ($, on) => {
  const { clock, release } = await pacedTurn($, on, undefined, () => ({ output_tokens: 10_000 }))
  await report($, { left: [MS.m, MS.s, MS.l] })
  await clock.advance(10_000)
  const before = await forecastIn($)
  const under = round($, 2, { model: 'slow' })
  await clock.advance(1_000)
  await report($, { done: 1 })
  await clock.advance(1_000)
  expect(await forecastIn($), 'held while the round runs').toBe(before)
  release()
  await under
  await clock.advance(1_000)
  expect(await forecastIn($), 'worked out again once it is over').not.toBe(before)
})

test('a first report made by a round under way is forecast once the round is over', async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  const under = round($, 2, { model: 'slow' })
  await clock.advance(1_000)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(await forecastIn($)).toBe(null)
  release()
  await under
  await clock.advance(1_000)
  expect(await forecastIn($)).not.toBe(null)
})

test('a round that fails leaves the forecast free to move', async ($, on) => {
  let isFailing = false
  const usage = () => {
    if (isFailing) throw new Error('overloaded')
    return {}
  }
  const { clock } = await pacedTurn($, on, undefined, usage)
  isFailing = true
  await round($, 2).catch(() => {})
  isFailing = false
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(await forecastIn($)).not.toBe(null)
})

test("a turn's rounds are stored with the model each ran on, whatever the last one asked for", async ($, on) => {
  let model = 'claude-opus-5-5'
  const { store, kept } = loggingStore({})
  const { clock } = await pacedTurn($, on, store, () => (model === '' ? null : { model }))
  await report($, { left: [MS.m, MS.s] })
  model = 'claude-sonnet-5-5'
  await rounds($, clock, 2, 2)
  model = ''
  await rounds($, clock, 3, 3)
  await $.turn.complete(aborted('t1', 31_000))
  expect(kept('eta.rounds')!.map(r => r.model)).toEqual(['claude-opus-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'])
})

test('rounds that follow at once on each other are forecast as each ends', async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  const first = round($, 2, { model: 'slow' })
  await clock.advance(1_000)
  await report($, { left: [MS.m, MS.s] })
  release()
  await first
  const next = round($, 3, { model: 'slow' }) // under way before the band's next look
  await clock.advance(2_000)
  expect(await forecastIn($)).not.toBe(null)
  release()
  await next
})

/** Asks for a plan's approval, which the person gives (or not) after `ms`. */
async function exitPlan($: Engine, clock: Clock, release: () => void, ms: number, plan = 'the plan') {
  const asked = $.tool.call({ tool: 'ExitPlanMode', plan } as never)
  await clock.advance(0)
  await clock.advance(ms)
  release()
  return (await asked) as { context?: readonly string[] }
}

/** A paced turn that planned with a report, and had its plan approved 40 s after asking, a minute in. */
async function approvedTurn($: Engine, on: On, store?: (on: On) => void) {
  const turn = await pacedTurn($, on, store)
  await report($, { left: [{ do: 'write the plan', size: 'm' }, MS.l] })
  await turn.clock.advance(10_000)
  const { context } = await exitPlan($, turn.clock, turn.release, 40_000)
  return { ...turn, context }
}

test('an approved plan drops the estimate made while planning and asks for a new one', async ($, on) => {
  const { clock, context } = await approvedTurn($, on)
  expect(context?.length).toBe(1)
  expect(context?.[0]).toContain(PROGRESS_TOOL)
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /left/), 'no countdown until the new report').toBe(false)
  expect(has(shown, /write the plan|rework the cache/i), 'nor the planning items').toBe(false)
})

test('the estimate after an approved plan is a first one: no re-plan, no wait for the approval in its pace', async ($, on) => {
  const { clock } = await approvedTurn($, on)
  await round($, 2)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  const shown = await seen($, 'desktop')
  // The pace is still 10 s a round: 5 rounds, 2 and the closing one.
  expect(has(shown, /~1m 20s left/)).toBe(true)
  expect(has(shown, /↑|\+\d+ items?|re-planned/)).toBe(false)
})

test("the summary holds an approved plan's estimate against the implementation alone, and says how long the planning was", async ($, on) => {
  const { clock } = await approvedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(65_000)
  await $.turn.complete(done('t1', 125_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false, 120), /^estimated ~1m 20s( \([^)]*\))? · took 1m 05s after 1m 00s of planning$/)).toBe(true)
})

test('the log keeps the time the implementation took, not the planning', async ($, on) => {
  const { store, lastRow } = loggingStore({ 'eta.version': 1 })
  const { clock } = await approvedTurn($, on, store)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(65_000)
  await $.turn.complete(done('t1', 125_000))
  expect([lastRow()?.firstAtMs, lastRow()?.tookMs]).toEqual([0, 65_000])
})

test('work added after the approval is a re-plan of the new estimate', async ($, on) => {
  const { clock } = await approvedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(30_000)
  await report($, { left: [MS.m, MS.s, MS.l] })
  await clock.advance(30_000)
  await $.turn.complete(done('t1', 120_000))
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false, 160), /for 2 items · took 1m 00s after 1m 00s of planning · re-planned \(\+1\) → .* left at 30s$/)).toBe(true)
})

test('a plan turned down leaves the countdown as it was', async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await report($, { left: [MS.m, MS.s] })
  const { context } = await exitPlan($, clock, release, 1_000, 'turned down')
  expect(context).toBe(undefined)
  expect(has(await seen($, 'terminal'), /~1m 20s left/)).toBe(true)
})

test("a task list rewritten in the round after the approval is estimated once, when that round is over", async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await $.tool.call({ tool: 'TodoWrite', todos })
  await clock.advance(20_000)
  await exitPlan($, clock, release, 40_000)
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/), 'still the planning list').toBe(false)
  const steps = ['Parse', 'Store', 'Draw'].map((content, i) => ({ content, status: i === 0 ? ('in_progress' as const) : ('pending' as const), activeForm: content }))
  await $.tool.call({ tool: 'TodoWrite', todos: steps.slice(0, 1) })
  await $.tool.call({ tool: 'TodoWrite', todos: steps })
  await round($, 2)
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/)).toBe(true)
  await clock.advance(30_000)
  await $.turn.complete(done('t1', 102_000))
  await clock.advance(2_000)
  const shown = await seen($, 'terminal', false, 160)
  expect(has(shown, /of planning$/)).toBe(true)
  expect(has(shown, /re-planned/)).toBe(false)
})

test('a subagent the planning started still holds the countdown after the approval', async ($, on) => {
  const { clock, release } = await pacedTurn($, on)
  await $.tool.call({ tool: 'Agent', description: 'Look around', prompt: 'Look.', subagent_type: 'general-purpose' })
  await exitPlan($, clock, release, 10_000)
  await report($, { left: [MS.m, MS.s] })
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/), 'a1 has no estimate yet').toBe(false)
})
