import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PROGRESS_TOOL } from '../hooks/report'

const PLUGIN = 'session-progress'

type Clock = { advance: (ms: number) => Promise<void> }

/**
 * The engine beneath the mod. A foreground Agent call answers only once the test releases it, as the real one answers when its
 * subagent does; a background one answers at once, with the subagent last spawned. Spawns start `a1`, `a2`, ...
 */
/** Frames the band took since the last `framesOf`, by Raster key. */
const blits: Record<string, number> = {}

function engineBottom(on: On, outTokens = 10) {
  const held: (() => void)[] = []
  const spawned: string[] = []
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
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'tool_use' as const,
      usage: { input_tokens: 10, output_tokens: outTokens, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' },
    } as never
  })
  on('agent.spawn', () => {
    spawned.push(`a${spawned.length + 1}`)
    return { model: 'claude-opus-5-5', agentId: spawned[spawned.length - 1] } as never
  })
  on('tool.call', async ($, e) => {
    if (e.tool !== 'Agent') return { result: 'ok' } as never
    if ((e as { run_in_background?: boolean }).run_in_background === true) return { result: { agentId: spawned[spawned.length - 1], agentType: 'general-purpose' } } as never
    await new Promise<void>(resolve => held.push(resolve))
    return { result: 'ok' } as never
  })
  return { release: () => held.splice(0).forEach(resolve => resolve()) }
}

/** One model round: of the main loop's turn, or of a subagent's loop. */
async function round($: Engine, index: number, agentId?: string) {
  const args = { turnId: agentId ?? 't1', index, model: 'claude-opus-5-5', messageCount: 1, ...(agentId === undefined ? {} : { agentId }) }
  for await (const _ of $.turn.step(args as Parameters<Engine['turn']['step']>[0])) {
    // drain
  }
}

/**
 * The main loop's Agent call and the spawn it makes: left running when it is a foreground one; a background one answers with its id.
 * The subagent's loop then starts its own turn, as the engine's does.
 */
async function dispatch($: Engine, clock: Clock, n: number, isBackground = false) {
  const spawn = async () => {
    const started = (await $.agent.spawn({
      tool_use_id: `call-${n}`,
      prompt: 'Do it.',
      description: `Task ${n}`,
      subagentType: 'general-purpose',
      provider: { plugin: 'engine', tier: 'core' },
      parentModel: 'claude-opus-5-5',
    } as never)) as { agentId?: string }
    await $.turn.start({ text: 'Do it.', turnId: `${started.agentId}-turn`, agentId: started.agentId } as never)
  }
  if (isBackground) await spawn()
  const call = $.tool.call({
    tool: 'Agent',
    tool_use_id: `call-${n}`,
    description: `Task ${n}`,
    prompt: 'Do it.',
    subagent_type: 'general-purpose',
    ...(isBackground ? { run_in_background: true } : {}),
  } as never)
  await clock.advance(0) // let the mod note the call before the engine spawns from inside it
  if (!isBackground) await spawn()
  if (isBackground) await call
  // A call still held when the test ends is dropped with it.
  else call.catch(() => {})
  // Wrapped: an async function's returned promise would be awaited with it.
  return { call }
}

const done = (turnId: string, durationMs: number, agentId?: string) => ({
  turnId,
  durationMs,
  answer: 'ok',
  isAborted: false,
  reason: 'answer' as const,
  ...(agentId === undefined ? {} : { agentId }),
})

const report = ($: Engine, input: Record<string, unknown>, agentId?: string) =>
  $.tool.call({ tool: PROGRESS_TOOL, ...input, ...(agentId === undefined ? {} : { agentId }) } as never)

/** A main turn 10 s in, at a 10 s pace, that has dispatched `n` subagents; then 50 s go by, so its band shows. */
async function waitingTurn($: Engine, on: On, n: number, isBackground = false, outTokens?: number, store: (on: On) => void = on => void mock.store(on)) {
  const ids = Array.from({ length: n }, (_, i) => `a${i + 1}`)
  const { release } = engineBottom(on, outTokens)
  store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'fan out', turnId: 't1' })
  await round($, 0)
  await clock.advance(10_000)
  await round($, 1)
  const calls = []
  for (let i = 1; i <= n; i++) calls.push((await dispatch($, clock, i, isBackground)).call)
  for (const id of ids) await round($, 0, id)
  await clock.advance(50_000)
  return { clock, ids, release, calls }
}

/** Everything a band shows: its elements' text and the terminal's bars read back; and the desktop bar's fill, in percent. */
async function seen($: Engine, surface: 'terminal' | 'desktop', isWorking = true) {
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 30, bodyColumns: 80, scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
  const texts = (await ui.findAll({})).map(el => el.text)
  const bars = (await ui.findAll({ type: 'Raster' })).map(bar => rasterText(String(bar.props.cells)))
  const svgs = (await ui.findAll({ type: 'Svg' })).map(svg => String(svg.props.alt))
  const fill = desktopFill(await ui.findAll({ type: 'Box' }))
  await ui.unmount()
  return { all: [...texts, ...bars, ...svgs], fill }
}

/** The desktop bar's fill in percent, read off its boxes: the fill and a span it just gained; -1 with no bar. */
function desktopFill(boxes: readonly { key: string | undefined; props: Record<string, unknown> }[]): number {
  if (!boxes.some(box => box.key === 'bar')) return -1
  const runs = boxes.filter(box => box.key === 'bar-fill' || box.key === 'bar-gain')
  return runs.reduce((sum, box) => sum + parseFloat(String(box.props.width)), 0)
}
/** The frames the terminal band takes over one second after it is drawn, by Raster key. */
async function framesOf($: Engine, clock: Clock, view: { agentId?: string } = {}, isWorking = false) {
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 30, bodyColumns: 80, scroll: { offset: 0, bodyRows: 30 }, view },
  })
  for (const key of Object.keys(blits)) delete blits[key]
  for (let i = 0; i < 14; i++) await clock.advance(70)
  const taken = { ...blits }
  await ui.unmount()
  return taken
}

const has = (shown: { all: string[] }, re: RegExp) => shown.all.some(t => re.test(t))

function rasterText(cells: string): string {
  const bytes = Uint8Array.from(atob(cells), c => c.charCodeAt(0))
  const words = new Uint32Array(bytes.buffer)
  let text = ''
  for (let i = 0; i < words.length; i += 3) text += String.fromCodePoint(words[i] ?? 0x20)
  return text
}

test('a main turn blocked on parallel subagents counts them done out of dispatched', async ($, on) => {
  const { clock } = await waitingTurn($, on, 3)
  let shown = await seen($, 'terminal')
  expect(has(shown, /Waiting for 3 subagents/)).toBe(true)
  expect(has(shown, /0\/3 subagents/)).toBe(true)

  await $.turn.complete(done('a1', 40_000, 'a1'))
  await clock.advance(1_000)
  shown = await seen($, 'terminal')
  expect(has(shown, /Waiting for 2 subagents/)).toBe(true)
  expect(has(shown, /1\/3 subagents/)).toBe(true)
})

test("the bar fills by the share of subagents done while the main turn waits on them", async ($, on) => {
  const { clock } = await waitingTurn($, on, 4)
  await $.turn.complete(done('a1', 40_000, 'a1'))
  await $.turn.complete(done('a2', 41_000, 'a2'))
  await clock.advance(1_000)
  expect((await seen($, 'desktop')).fill).toBe(50)
})

test("the wait's label is the longest countdown, though another subagent has none", async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'rework the cache', size: 'l' }] }, 'a1')
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /left/)).toBe(true)
})

test('one subagent waited on fills the bar with its own countdown, not a share of one', async ($, on) => {
  const { clock } = await waitingTurn($, on, 1)
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'rework the cache', size: 'l' }] }, 'a1')
  await clock.advance(5_000)
  const shown = await seen($, 'desktop')
  expect(has(shown, /left/)).toBe(true)
  expect(shown.fill).toBeGreaterThan(0)
})

test('the wait counts no subagent an earlier turn started', async ($, on) => {
  const { clock, release, calls } = await waitingTurn($, on, 2)
  await $.turn.complete(done('a1', 40_000, 'a1'))
  await $.turn.complete(done('a2', 41_000, 'a2'))
  release()
  await Promise.all(calls)
  await $.turn.complete(done('t1', 70_000))
  await $.turn.start({ text: 'again', turnId: 't2' })
  await round($, 0, undefined)
  await dispatch($, clock, 3)
  await clock.advance(50_000)
  expect(has(await seen($, 'terminal'), /0\/1 subagent/)).toBe(true)
})

test('a turn that ended waiting on background subagents counts them done out of dispatched', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true)
  await $.turn.complete(done('t1', 60_000))
  await $.turn.complete(done('a1', 40_000, 'a1'))
  await clock.advance(1_000)
  const shown = await seen($, 'desktop', false)
  expect(has(shown, /Waiting for 1 subagent/)).toBe(true)
  expect(has(shown, /1\/2 subagents/)).toBe(true)
  expect(shown.fill).toBe(50)
})

test('without the countdown, a wait still fills by subagents done and names no time', { options: { eta: 'off' } }, async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await $.turn.complete(done('a1', 40_000, 'a1'))
  await clock.advance(1_000)
  const shown = await seen($, 'desktop')
  expect(shown.fill).toBe(50)
  expect(has(shown, /left/)).toBe(false)
})

/** A quick main turn that sends `n` subagents to the background and ends at once, as Claude Code's Agent calls do by default. */
async function quickFanOut($: Engine, on: On, n: number) {
  engineBottom(on)
  mock.store(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'fan out', turnId: 't1' })
  await round($, 0)
  for (let i = 1; i <= n; i++) await dispatch($, clock, i, true)
  await clock.advance(3_000)
  await $.turn.complete(done('t1', 3_000))
  return { clock }
}

test('a quick turn that hands off to two or more background subagents shows the wait 8 s in, as a plan of two does', async ($, on) => {
  const { clock } = await quickFanOut($, on, 3)
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false), /Waiting for/), 'not before 8 s').toBe(false)
  await clock.advance(4_000)
  const shown = await seen($, 'terminal', false)
  expect(has(shown, /Waiting for 3 subagents/)).toBe(true)
  expect(has(shown, /0\/3 subagents/)).toBe(true)
})

test("the wait carries on through Claude's short turns between subagents' answers", async ($, on) => {
  const { clock } = await quickFanOut($, on, 3)
  await clock.advance(20_000)
  await $.turn.complete(done('a1', 22_000, 'a1'))
  // Claude Code tells Claude the subagent answered: a short turn of its own.
  await $.turn.start({ text: 'Agent "Task 1" finished', turnId: 't2' })
  await round($, 0, undefined)
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', true), /1\/3 subagents/), 'during that turn').toBe(true)
  await $.turn.complete(done('t2', 2_000))
  await clock.advance(1_000)
  const shown = await seen($, 'desktop', false)
  expect(has(shown, /Waiting for 2 subagents/)).toBe(true)
  expect(has(shown, /1\/3 subagents/)).toBe(true)
  expect(shown.fill).toBe(33)
})

test("a quick turn's wait leaves no band once every subagent has answered", async ($, on) => {
  const { clock } = await quickFanOut($, on, 2)
  await clock.advance(20_000)
  await $.turn.complete(done('a1', 22_000, 'a1'))
  await $.turn.complete(done('a2', 23_000, 'a2'))
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal', false), /Waiting for|Task complete/)).toBe(false)
})

test('a quick hand-off to one background subagent shows the wait only 20 s in', async ($, on) => {
  const { clock } = await quickFanOut($, on, 1)
  await clock.advance(12_000)
  expect(has(await seen($, 'terminal', false), /Waiting for/), 'not at 15 s').toBe(false)
  await clock.advance(6_000)
  expect(has(await seen($, 'terminal', false), /Waiting for 1 subagent/)).toBe(true)
})

test('subagents that all answer within 8 s never raise the band', async ($, on) => {
  const { clock } = await quickFanOut($, on, 2)
  await clock.advance(2_000)
  await $.turn.complete(done('a1', 7_000, 'a1'))
  await $.turn.complete(done('a2', 8_000, 'a2'))
  await clock.advance(20_000)
  expect(has(await seen($, 'terminal', false), /Waiting for|Task complete/)).toBe(false)
})

test("a subagent's own turn start does not restart the main turn", async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await $.turn.start({ text: 'Again.', turnId: 'a1-turn-2', agentId: 'a1' } as never)
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /2 calls/)).toBe(true)
  expect(has(shown, /1m 01s/), "the main turn's clock").toBe(true)
})

test("a quick hand-off's wait keeps its bar moving between the band's once-a-second redraws", async ($, on) => {
  const { clock } = await quickFanOut($, on, 3)
  await clock.advance(10_000)
  const frames = await framesOf($, clock)
  expect(frames.bar ?? 0).toBeGreaterThan(7)
  expect(frames.spin ?? 0, 'its head row spins as a turn at work does').toBeGreaterThan(7)
})

test('a long turn that ended waiting on background subagents keeps its bar and its spinner moving', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true)
  await $.turn.complete(done('t1', 60_000))
  await clock.advance(5_000)
  const frames = await framesOf($, clock)
  expect(frames.bar ?? 0).toBeGreaterThan(7)
  expect(frames.spin ?? 0, 'the head row spins while the subagents run').toBeGreaterThan(7)
})

test("a running subagent's band in its transcript moves between redraws", async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true)
  const frames = await framesOf($, clock, { agentId: 'a1' }, true)
  expect(frames['agent-bar'] ?? 0).toBeGreaterThan(7)
  expect(frames['agent-spin'] ?? 0).toBeGreaterThan(7)
  expect(frames.bar ?? 0, "the main bar's frames go nowhere").toBe(0)
})

test('once the last subagent has answered and the bar settled, the frame loop stops', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true)
  await $.turn.complete(done('t1', 60_000))
  await $.turn.complete(done('a1', 61_000, 'a1'))
  await $.turn.complete(done('a2', 62_000, 'a2'))
  await clock.advance(3_000)
  expect(await framesOf($, clock)).toEqual({})
})

// What background subagents spend after the turn ends. At 10k tokens out, each round costs $0.20.
const DEAR = 10_000

for (const [name, options] of [['', {}], [', with the countdown off too', { options: { eta: 'off' } }]] as const) {
  test(`a background subagent's spending after the turn ends joins the summary's cost${name}`, options, async ($, on) => {
    const { clock } = await waitingTurn($, on, 2, true, DEAR)
    await $.turn.complete(done('t1', 60_000))
    await clock.advance(2_000)
    expect(has(await seen($, 'terminal', false), /\$0\.80 .*40k out/), "the turn's own two rounds and one of each subagent's").toBe(true)
    await round($, 1, 'a1')
    await clock.advance(1_000)
    const shown = await seen($, 'terminal', false)
    expect(has(shown, /\$1\.00 .*50k out/)).toBe(true)
    expect(has(shown, /estimated/)).toBe(false)
  })
}

test('it reaches the session total once, and not again in a later turn', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true, DEAR)
  await $.turn.complete(done('t1', 60_000))
  await round($, 1, 'a1') // after the turn
  await $.turn.start({ text: 'go on', turnId: 't2' })
  await round($, 0)
  await round($, 2, 'a1') // during the next one
  await clock.advance(50_000)
  await $.turn.complete(done('t2', 50_000))
  await clock.advance(2_000)
  // Four rounds in the first turn, one after it, two in the second.
  expect(has(await seen($, 'terminal', false), /2 turns · .* · \$1\.40 · /)).toBe(true)
})

test("an earlier turn's subagent adds to the session total, not to this turn's cost", async ($, on) => {
  const { clock } = await waitingTurn($, on, 1, true, DEAR) // three rounds
  await $.turn.complete(done('t1', 60_000))
  await $.turn.start({ text: 'go on', turnId: 't2' })
  await round($, 0)
  await round($, 1)
  await clock.advance(50_000)
  await $.turn.complete(done('t2', 50_000))
  await round($, 1, 'a1')
  await clock.advance(2_000)
  const shown = await seen($, 'terminal', false)
  expect(has(shown, /^\$0\.40 /)).toBe(true)
  expect(has(shown, /2 turns · .* · \$1\.20 · /)).toBe(true)
})

test('a round that lands while the turn is still ending is counted too', async ($, on) => {
  const writes: (() => void)[] = []
  let isHolding = false
  const store = (bottom: On) => {
    const data = new Map<string, unknown>()
    bottom('store.get', ($, e) => ({ value: data.get(e.key) }))
    bottom('store.set', async ($, e) => {
      if (isHolding) await new Promise<void>(resolve => writes.push(resolve))
      data.set(e.key, e.value)
      return { value: undefined }
    })
  }
  const { clock } = await waitingTurn($, on, 1, true, DEAR, store) // three rounds
  // Reports, so the turn has a countdown and with it samples to write as it ends; the subagent's second round gives it a pace.
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'a', size: 's' }] }, 'a1')
  await report($, { left: [{ do: 'b', size: 's' }] })
  isHolding = true
  const ending = $.turn.complete(done('t1', 60_000))
  for (let i = 0; i < 50 && writes.length === 0; i++) await clock.advance(0)
  expect(writes.length, 'the turn is waiting on its write').toBe(1)
  await round($, 2, 'a1')
  isHolding = false
  writes.forEach(write => write())
  await ending
  await clock.advance(2_000)
  expect(has(await seen($, 'terminal', false), /\$1\.00 /)).toBe(true)
})

test('the wait lists each subagent with what it is doing', async ($, on) => {
  const { clock } = await waitingTurn($, on, 3)
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'rework the cache', size: 'l' }] }, 'a1')
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /Task 1 · general-purpose · 0\/1 items.*left/)).toBe(true)
  expect(has(shown, /Task 2 · general-purpose · \d+ calls?/)).toBe(true)
  expect(has(shown, /Task 3/)).toBe(true)
})

test("a finished subagent's row says how long it took", async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await $.turn.complete(done('a1', 40_000, 'a1'))
  await clock.advance(1_000)
  expect(has(await seen($, 'terminal'), /Task 1.*took/)).toBe(true)
})

test('the band after the turn lists the background subagents still running', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, true)
  await $.turn.complete(done('t1', 60_000))
  await clock.advance(1_000)
  const shown = await seen($, 'desktop', false)
  expect(has(shown, /Task 1 · general-purpose/)).toBe(true)
  expect(has(shown, /Task 2 · general-purpose/)).toBe(true)
})

test('with the countdown off, no subagent row names a time left', { options: { eta: 'off' } }, async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await clock.advance(1_000)
  const shown = await seen($, 'terminal')
  expect(has(shown, /Task 1 · general-purpose/)).toBe(true)
  expect(has(shown, /left/)).toBe(false)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: a subagent row draws its countdown in the accent, its bar's fill in its state's color, empty cells and units dim`, async ($, on) => {
    const { clock } = await waitingTurn($, on, 2)
    for (const id of ['a1', 'a2']) {
      await round($, 1, id)
      await report($, { left: [{ do: 'rework the cache', size: 'l' }, { do: 'test it', size: 's' }] }, id)
    }
    await $.turn.complete(done('a2', 40_000, 'a2'))
    await clock.advance(5_000)
    const ui = await $.ui.mount({
      plugin: PLUGIN,
      surface,
      component: 'AbovePrompt',
      props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 30, bodyColumns: 120, scroll: { offset: 0, bodyRows: 30 }, view: {} },
    })
    const texts = await ui.findAll({ type: 'Text' })
    await ui.unmount()
    const colorOf = (re: RegExp) => texts.filter(el => re.test(el.text) && el.children.length <= 1).map(el => (el.props.dimColor === true ? 'dim' : String(el.props.color)))
    expect(colorOf(/^~.* left$/)).toContain('claude')
    expect(colorOf(/^▰▰▰▰▰▰$/)).toContain('success')
    expect(colorOf(/^▱+$/)).toContain('dim')
    expect(colorOf(/^ items$/)).toContain('dim')
  })
}

test("terminal: each running subagent's dot pings in the frame loop, a finished one's does not", async ($, on) => {
  const { clock } = await waitingTurn($, on, 3)
  await $.turn.complete(done('a2', 40_000, 'a2'))
  await clock.advance(1_000)
  const taken = await framesOf($, clock, {}, true)
  expect(taken['agent-ping-a1'] ?? 0).toBeGreaterThan(0)
  expect(taken['agent-ping-a3'] ?? 0).toBeGreaterThan(0)
  expect(taken['agent-ping-a2'] ?? 0).toBe(0)
})

test("desktop: a running subagent's dot is an animated ping", async ($, on) => {
  const { clock } = await waitingTurn($, on, 2)
  await clock.advance(1_000)
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'desktop',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 30, bodyColumns: 120, scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
  // The kit drops an Svg's key: a ping is the image whose ring spreads.
  const pings = (await ui.findAll({ type: 'Svg' })).filter(svg => String(svg.props.source).includes('attributeName="r"'))
  await ui.unmount()
  expect(pings.length).toBe(2)
  expect(String(pings[0]!.props.source).includes('<animate')).toBe(true)
})

/** Mounts the waiting band on `surface`, `maxRows` tall. */
const mountWait = ($: Engine, surface: 'terminal' | 'desktop', maxRows = 30) =>
  $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows, bodyColumns: 120, scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })

/** Each Text the band draws, in document order, trimmed, with a row's nested parts folded into it. */
async function rowsOf(ui: Awaited<ReturnType<typeof mountWait>>) {
  const texts = (await ui.findAll({ type: 'Text' })).map(el => el.text.trim()).filter(text => text !== '')
  return texts.filter((text, i) => texts.indexOf(text) === i)
}

const at = (texts: readonly string[], re: RegExp) => texts.findIndex(t => re.test(t))

/** A wait on two subagents: a1 reported three items, a2 nothing. */
async function waitWithSteps($: Engine, on: On) {
  const { clock } = await waitingTurn($, on, 2)
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'Rework the cache', size: 'm' }, { do: 'Patch the loader', size: 's' }, { do: 'Run the suite', size: 's' }] }, 'a1')
  await clock.advance(1_000)
  return clock
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: pressing a subagent's row lists its steps under it, and pressing it again folds them`, async ($, on) => {
    await waitWithSteps($, on)
    let ui = await mountWait($, surface)
    const closed = await rowsOf(ui)
    expect(at(closed, /Patch the loader/), closed.join(' | ')).toBe(-1)
    await ui.press({ key: 'agent-open-a1' })
    await ui.unmount()

    ui = await mountWait($, surface)
    const open = await rowsOf(ui)
    const row = at(open, /Task 1 · general-purpose/)
    const step = at(open, /Rework the cache$/)
    expect(row, open.join(' | ')).toBeGreaterThanOrEqual(0)
    expect(step).toBeGreaterThan(row)
    expect(at(open, /Patch the loader$/)).toBeGreaterThan(step)
    expect(at(open, /Run the suite$/), open.join(' | ')).toBeLessThan(at(open, /Task 2 · general-purpose/))
    await ui.press({ key: 'agent-open-a1' })
    await ui.unmount()

    ui = await mountWait($, surface)
    const folded = await rowsOf(ui)
    await ui.unmount()
    expect(at(folded, /Patch the loader/)).toBe(-1)
  })

  test(`${surface}: a subagent with no steps has no row to press`, async ($, on) => {
    await waitWithSteps($, on)
    const ui = await mountWait($, surface)
    const a1 = await ui.find({ type: 'Button', key: 'agent-open-a1' })
    const a2 = await ui.find({ type: 'Button', key: 'agent-open-a2' })
    await ui.unmount()
    expect(a1).toBeDefined()
    expect(a2).toBeUndefined()
  })
}

test("pressing another subagent's row moves the open list there", async ($, on) => {
  const clock = await waitWithSteps($, on)
  await round($, 1, 'a2')
  await report($, { left: [{ do: 'Write the docs', size: 's' }] }, 'a2')
  await clock.advance(1_000)
  let ui = await mountWait($, 'terminal')
  await ui.press({ key: 'agent-open-a1' })
  await ui.unmount()
  ui = await mountWait($, 'terminal')
  await ui.press({ key: 'agent-open-a2' })
  await ui.unmount()
  ui = await mountWait($, 'terminal')
  const texts = await rowsOf(ui)
  await ui.unmount()
  expect(at(texts, /Write the docs$/), texts.join(' | ')).toBeGreaterThan(at(texts, /Task 2 · general-purpose/))
  expect(at(texts, /Rework the cache/)).toBe(-1)
})

test('on a short band the open row shows the steps that fit, and the other subagent keeps its row', async ($, on) => {
  const clock = await waitWithSteps($, on)
  let ui = await mountWait($, 'terminal')
  await ui.press({ key: 'agent-open-a1' })
  await ui.unmount()
  await clock.advance(500)
  // With the engine's band below taking two, head, bar and stats leave four rows: the open row, its first step, a count of the rest, and the other subagent.
  ui = await mountWait($, 'terminal', 10)
  const texts = await rowsOf(ui)
  await ui.unmount()
  const order = [/Task 1 · general-purpose/, /Rework the cache$/, /^\+2 more$/, /Task 2 · general-purpose/].map(re => at(texts, re))
  expect(order[0], texts.join(' | ')).toBeGreaterThanOrEqual(0)
  expect(order, texts.join(' | ')).toEqual([...order].sort((a, b) => a - b))
  expect(at(texts, /Patch the loader/)).toBe(-1)
})

test("terminal: the open subagent's step in progress breathes in the frame loop", async ($, on) => {
  const clock = await waitWithSteps($, on)
  const ui = await mountWait($, 'terminal')
  await ui.press({ key: 'agent-open-a1' })
  await ui.unmount()
  const taken = await framesOf($, clock, {}, true)
  expect(taken['agent-step-breath-a1'] ?? 0).toBeGreaterThan(0)
  expect(taken['agent-ping-a1'] ?? 0).toBeGreaterThan(0)
})

/** The engine's word on each agent, as `$.agent.list()` gives it: the test sets it as the subagents go. */
function engineStatuses(on: On, statuses: Record<string, string>) {
  on('agent.list', () => ({ value: Object.entries(statuses).map(([id, status]) => ({ id, status })) }) as never)
}

/** The store, and the engine's word on each agent: for `waitingTurn`, which registers them before its first call. */
const withStatuses = (statuses: Record<string, string>) => (on: On) => {
  mock.store(on)
  engineStatuses(on, statuses)
}

/** What a subagent's own band shows in its transcript. */
async function transcriptOf($: Engine, agentId: string) {
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 30, bodyColumns: 100, scroll: { offset: 0, bodyRows: 30 }, view: { agentId } },
  })
  const texts = (await ui.findAll({})).map(el => el.text)
  await ui.unmount()
  return { all: texts }
}

test('a subagent whose turn ends while its background shell runs is still at work, not complete', async ($, on) => {
  const statuses: Record<string, string> = { a1: 'running' }
  const { clock } = await waitingTurn($, on, 1, false, undefined, withStatuses(statuses))
  await round($, 1, 'a1')
  await report($, { left: [{ do: 'Run the full suite', size: 'm' }, { do: 'Report and commit', size: 's' }] }, 'a1')
  statuses.a1 = 'waiting'
  await $.turn.complete(done('a1-turn', 40_000, 'a1'))
  await clock.advance(2_000)

  const own = await transcriptOf($, 'a1')
  expect(has(own, /Subagent complete/), own.all.join(' | ')).toBe(false)
  expect(has(own, /Waiting on background work/)).toBe(true)
  const row = await seen($, 'terminal')
  expect(has(row, /Waiting for 1 subagent/), row.all.join(' | ')).toBe(true)
  expect(has(row, /Task 1.*took/)).toBe(false)
  // Its bar keeps moving between redraws.
  expect((await framesOf($, clock, { agentId: 'a1' }))['agent-bar'] ?? 0).toBeGreaterThan(7)

  // The shell ends and the engine lets the subagent go: the band ends it on its next tick.
  statuses.a1 = 'completed'
  await clock.advance(1_000)
  expect(has(await transcriptOf($, 'a1'), /Subagent complete/)).toBe(true)
})

test('a held subagent that resumes and answers again is complete then', async ($, on) => {
  const statuses: Record<string, string> = { a1: 'waiting' }
  const { clock } = await waitingTurn($, on, 1, false, undefined, withStatuses(statuses))
  await round($, 1, 'a1')
  await $.turn.complete(done('a1-turn', 40_000, 'a1'))
  await clock.advance(1_000)
  // The shell's end wakes it: a new turn, a call, an answer.
  await $.turn.start({ text: 'shell done', turnId: 'a1-turn-2', agentId: 'a1' } as never)
  await $.tool.call({ tool: 'Read', file_path: 'a.ts', tool_use_id: 'r1', agentId: 'a1' } as never)
  statuses.a1 = 'completed'
  await $.turn.complete(done('a1-turn-2', 20_000, 'a1'))
  await clock.advance(1_000)
  expect(has(await transcriptOf($, 'a1'), /Subagent complete/)).toBe(true)
  expect(has(await seen($, 'terminal'), /Waiting on background work/)).toBe(false)
})

test('a subagent the engine says ended is complete at once', async ($, on) => {
  const { clock } = await waitingTurn($, on, 2, false, undefined, withStatuses({ a1: 'completed', a2: 'running' }))
  await $.turn.complete(done('a1-turn', 40_000, 'a1'))
  await clock.advance(500)
  expect(has(await seen($, 'terminal'), /Task 1.*took/)).toBe(true)
})
