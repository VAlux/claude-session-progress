import { expect, test } from 'claude-code/testing'

import {
  DRIFT,
  SEEDS,
  advanceFill,
  closingAt,
  combine,
  commandBasis,
  commandKey,
  correction,
  estimate,
  freshEta,
  isUsable,
  learnCommand,
  learnItem,
  learnOpenTop,
  learnTasks,
  normalizeCommand,
  paceOf,
  quantile,
  remainingOf,
  roundTimes,
  runningSince,
  sizedBasis,
  spreadOf,
  startFill,
  taskChange,
  taskKey,
  tickEta,
  totalOf,
  withReplan,
  type EtaInput,
} from '../hooks/eta'
import { accuracyLine, capitalize, countdownLabel, etaLabels, etaRange, etaValue, fitLabel, isGrowing, planNote, shownMs } from '../hooks/frames'
import { planChange } from '../hooks/report'
import type { CallRecord, Detail, StepRecord, Task, WorkItem } from '../types'

const PACE = 10_000
const round = (s: { ms: number; lowMs: number; highMs: number }) => ({ ms: Math.round(s.ms), lowMs: Math.round(s.lowMs), highMs: Math.round(s.highMs) })

test('quantiles interpolate between sorted neighbours', () => {
  expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3)
  expect(Math.round(quantile([1, 2, 3, 4, 5], 0.2) * 10)).toBe(18)
  expect(Math.round(quantile([1, 2, 3, 4, 5], 0.8) * 10)).toBe(42)
  expect(quantile([7], 0.8)).toBe(7)
  expect(Number.isNaN(quantile([], 0.5))).toBe(true)
})

test('a sized item is its size\'s samples at this turn\'s pace', () => {
  expect(spreadOf(sizedBasis(SEEDS.m, PACE, 1))).toEqual({ ms: 50_000, lowMs: 38_000, highMs: 76_000 })
  expect(spreadOf(sizedBasis(SEEDS.s, PACE, 1))).toEqual({ ms: 20_000, lowMs: 14_000, highMs: 32_000 })
  expect(spreadOf(sizedBasis(SEEDS.m, PACE, 2)).ms, 'c scales it').toBe(100_000)
})

test('a run item is its command\'s own times, half to double the median under five runs, a size m before any', () => {
  expect(spreadOf(commandBasis([200_000, 180_000, 190_000], SEEDS.m, PACE, 1))).toEqual({ ms: 190_000, lowMs: 95_000, highMs: 380_000 })
  const six = [10_000, 20_000, 30_000, 40_000, 50_000, 60_000]
  expect(spreadOf(commandBasis(six, SEEDS.m, PACE, 1))).toEqual({ ms: 35_000, lowMs: 20_000, highMs: 50_000 })
  expect(spreadOf(commandBasis(undefined, SEEDS.m, PACE, 1)).ms).toBe(50_000)
  expect(spreadOf(commandBasis([], SEEDS.m, PACE, 1)).ms).toBe(50_000)
})

test('the item in progress: its median less the time spent, then how long the longer ones went on, then a quarter of the time spent', () => {
  const m = sizedBasis(SEEDS.m, PACE, 1)
  expect(remainingOf(m, 20_000, PACE)).toEqual({ ms: 30_000, lowMs: 18_000, highMs: 56_000 })
  expect(round(remainingOf(m, 60_000, PACE))).toEqual({ ms: 25_000, lowMs: 16_000, highMs: 34_000 })
  expect(remainingOf(m, 120_000, PACE)).toEqual({ ms: 30_000, lowMs: 15_000, highMs: 60_000 })
  expect(remainingOf(m, 120_000, 50_000).ms, 'past every sample, never less than a round').toBe(50_000)
  expect(remainingOf(m, -5_000, PACE), 'a clock behind the item counts as no time spent').toEqual({ ms: 50_000, lowMs: 38_000, highMs: 76_000 })
})

test('the total adds a round for the answer, and its range narrows as items finish', () => {
  const m = { ms: 50_000, lowMs: 38_000, highMs: 76_000 }
  const s = { ms: 20_000, lowMs: 14_000, highMs: 32_000 }
  expect(round(totalOf([m, s], PACE))).toEqual({ ms: 80_000, lowMs: 66_584, highMs: 108_636 })
  expect(totalOf([], PACE)).toEqual({ ms: PACE, lowMs: PACE, highMs: PACE })
  const three = totalOf([m, m, m], PACE)
  const one = totalOf([m], PACE)
  expect(one.highMs - one.lowMs).toBeLessThan(three.highMs - three.lowMs)
  expect(totalOf([{ ms: 1_000, lowMs: 0, highMs: 2_000 }], PACE).lowMs, 'never below the closing round').toBe(PACE)
})

test('a turn waiting on subagents takes the longest estimate, and none while one has none', () => {
  const a = { ms: 10_000, lowMs: 5_000, highMs: 40_000 }
  const b = { ms: 30_000, lowMs: 20_000, highMs: 35_000 }
  expect(combine(a, [b])).toEqual({ ms: 30_000, lowMs: 20_000, highMs: 40_000 })
  expect(combine(null, [b])).toEqual(b)
  expect(combine(a, [])).toEqual(a)
  expect(combine(a, [b, null])).toBeNull()
  expect(combine(null, [])).toBeNull()
})

test('c leans from 1 toward this turn\'s ratio as items finish', () => {
  expect(correction(0, 0)).toBe(1)
  expect(correction(20, 10)).toBe(1.5)
})

test('an estimate with no time, or not a number, is not shown', () => {
  expect(isUsable({ ms: 1, lowMs: 0, highMs: 2 })).toBe(true)
  expect(isUsable({ ms: 0, lowMs: 0, highMs: 0 })).toBe(false)
  expect(isUsable({ ms: Number.NaN, lowMs: 0, highMs: 1 })).toBe(false)
})

test('the bar starts at the share done, moves to reach the end with the countdown, never back, and waits at 97%', () => {
  expect(startFill(30_000, 90_000)).toBe(0.25)
  expect(startFill(10_000_000, 1)).toBe(0.97)
  expect(Math.round(advanceFill(0.25, 1_000, 90_000) * 10_000)).toBe(2583)
  expect(advanceFill(0.5, 1_000, null), 'no estimate: it holds').toBe(0.5)
  expect(advanceFill(0.96, 5_000, 1_000)).toBe(0.97)
  expect(advanceFill(0, 3_600_000, 100_000), 'a long gap moves it 5 s worth').toBe(0.05)
  expect(advanceFill(0.99, 1_000, 10_000), 'past the cap it never goes back').toBe(0.99)
})

test('the countdown reads in whole minutes from 2 minutes, in 10 s steps under them, and as a few seconds at the end', () => {
  expect(etaValue(240_000)).toBe('~4m')
  expect(etaValue(245_000)).toBe('~4m')
  expect(etaValue(125_000)).toBe('~2m')
  expect(etaValue(115_000), 'rounds up into the minutes').toBe('~2m')
  expect(etaValue(90_000)).toBe('~1m 30s')
  expect(etaValue(60_000)).toBe('~1m')
  expect(etaValue(40_000)).toBe('~40s')
  expect(etaValue(9_000)).toBe('a few seconds')
  expect(etaValue(5_700_000)).toBe('~95m')
  expect(shownMs(79_000)).toBe(80_000)
  expect(shownMs(150_000)).toBe(180_000)
})

test('the range follows from 2 minutes, unless its ends round to the same minute', () => {
  expect(etaRange({ ms: 240_000, lowMs: 180_000, highMs: 360_000 })).toBe(' (3–6m)')
  expect(etaRange({ ms: 240_000, lowMs: 230_000, highMs: 250_000 })).toBeNull()
  expect(etaRange({ ms: 90_000, lowMs: 30_000, highMs: 200_000 })).toBeNull()
  expect(etaRange({ ms: 150_000, lowMs: 10_000, highMs: 300_000 }), 'the low end is at least a minute').toBe(' (1–5m)')
})

test('the labels go from the fullest to the value alone', () => {
  expect(etaLabels({ ms: 240_000, lowMs: 180_000, highMs: 360_000 })).toEqual(['~4m left (3–6m)', '~4m left', '~4m'])
  expect(etaLabels({ ms: 80_000, lowMs: 66_000, highMs: 108_000 })).toEqual(['~1m 20s left', '~1m 20s'])
  expect(etaLabels({ ms: 5_000, lowMs: 5_000, highMs: 5_000 })).toEqual(['a few seconds left', 'a few seconds'])
})

test('the label that fits leaves the bar 20 cells, and the shortest goes when none does', () => {
  const labels = ['~4m left (3–6m)', '~4m left', '~4m']
  expect(fitLabel(labels, 80)).toBe('~4m left (3–6m)')
  expect(fitLabel(labels, 30)).toBe('~4m left')
  expect(fitLabel(labels, 22)).toBe('~4m')
  expect(fitLabel([], 80)).toBe('')
  expect(capitalize('fix the parser')).toBe('Fix the parser')
})

test('a countdown label is the fullest that fits on the terminal, the whole one on the desktop, and carries ↑ while it grows', () => {
  const est = { ms: 240_000, lowMs: 180_000, highMs: 360_000 }
  expect(isGrowing(null, 5)).toBe(false)
  expect(isGrowing(10, 5)).toBe(true)
  expect(isGrowing(10, 10)).toBe(false)
  expect(countdownLabel(null, false, true, 80)).toBe('')
  expect(countdownLabel(est, false, true, 80)).toBe('~4m left (3–6m)')
  expect(countdownLabel(est, false, true, 30)).toBe('~4m left')
  expect(countdownLabel(est, false, false, 30)).toBe('~4m left (3–6m)')
  expect(countdownLabel(est, true, true, 80)).toBe('~4m left (3–6m) ↑')
})

test('after a jump the label names the plan change, dropping it before the range on a narrow terminal, and a jump forward carries ↓', () => {
  const est = { ms: 240_000, lowMs: 180_000, highMs: 360_000 }
  const grown = { change: '+2 items', isDown: false }
  expect(countdownLabel(est, true, false, 30, grown)).toBe('+2 items · ~4m left (3–6m) ↑')
  expect(countdownLabel(est, true, true, 80, grown)).toBe('+2 items · ~4m left (3–6m) ↑')
  expect(countdownLabel(est, true, true, 40, grown)).toBe('~4m left (3–6m) ↑')
  expect(countdownLabel(est, false, true, 80, { change: null, isDown: true })).toBe('~4m left (3–6m) ↓')
  expect(countdownLabel(est, true, true, 80, { change: null, isDown: true }), '↑ wins: the estimate grew').toBe('~4m left (3–6m) ↑')
  expect(planNote({ added: 2, dropped: 0 }, 'item')).toBe('+2 items')
  expect(planNote({ added: 0, dropped: 1 }, 'task')).toBe('−1 task')
  expect(planNote({ added: 1, dropped: 1 }, 'item')).toBe('re-planned')
  expect(planNote(null, 'item')).toBeNull()
})

test('a report changes the plan when it adds items or drops ones below the top; finishing items does not', () => {
  const work = { items: [{ do: 'a' }, { do: 'b' }, { do: 'c' }], finished: [], topSince: 0 }
  expect(planChange(null, { left: [{ do: 'a' }] }), 'a first list is the plan').toBeNull()
  expect(planChange(work, { done: 1 })).toBeNull()
  expect(planChange(work, { left: [{ do: 'b' }, { do: 'c' }] }), 'the top gone is taken as done').toBeNull()
  expect(planChange(work, { left: [{ do: 'a' }, { do: 'b' }, { do: 'c' }, { do: 'd' }] })).toEqual({ added: 1, dropped: 0 })
  expect(planChange(work, { left: [{ do: 'a' }] })).toEqual({ added: 0, dropped: 2 })
  expect(planChange({ ...work, items: [] }, { left: [{ do: 'more' }] }), 'more work after all of it finished').toEqual({ added: 1, dropped: 0 })
})

test('a task list changes the plan when tasks are added or dropped undone; ticking or clearing done ones does not', () => {
  const list: Task[] = [
    { id: '1', subject: 'a', status: 'completed' },
    { id: '2', subject: 'b', status: 'in_progress' },
    { id: '3', subject: 'c', status: 'pending' },
  ]
  expect(taskChange([], list), 'a first list is the plan').toBeNull()
  expect(taskChange(list, list.map(task => ({ ...task, status: 'completed' as const })))).toBeNull()
  expect(taskChange(list, list.slice(1)), 'a done task cleared away').toBeNull()
  expect(taskChange(list, [...list, { id: '4', subject: 'd', status: 'pending' }])).toEqual({ added: 1, dropped: 0 })
  expect(taskChange(list, list.slice(0, 2))).toEqual({ added: 0, dropped: 1 })
  const once = withReplan(freshEta(0), { added: 1, dropped: 0 })
  expect(withReplan(once, { added: 2, dropped: 1 }).replan, 'changes before the next look add up').toEqual({ added: 3, dropped: 1 })
  expect(withReplan(once, null)).toBe(once)
})

test('a command is keyed trimmed, its spaces collapsed, a leading cd dropped, cut to 200 characters', () => {
  expect(normalizeCommand('  npm   test ')).toBe('npm test')
  expect(normalizeCommand('cd /repo && npm test')).toBe('npm test')
  expect(normalizeCommand('cd "/a b" && make')).toBe('make')
  expect(normalizeCommand('x'.repeat(300))).toHaveLength(200)
})

test('a command is keyed by a hash of its normalized text, so the text itself is never kept', () => {
  expect(commandKey('cd /repo &&  npm   test')).toBe(commandKey('npm test'))
  expect(commandKey('npm test')).toMatch(/^[0-9a-f]{14}$/)
  expect(commandKey('npm test')).not.toBe(commandKey('npm run test'))
})

const step = (index: number, startedAt: number, durationMs = 1_000): StepRecord => ({ index, startedAt, durationMs, tools: [], tokensIn: 0, tokensOut: 0, stopReason: null })
const call = (startedAt: number, command: string, status: CallRecord['status'] = 'ok'): CallRecord => ({
  id: `c${startedAt}`,
  tool: 'Bash',
  label: command,
  command: commandKey(command),
  startedAt,
  durationMs: 1,
  status,
})
const detail = (stepLog: StepRecord[], calls: CallRecord[] = []): Detail => ({ calls, files: [], reads: [], stepLog, agentIds: [] })

test("the pace is the median round, leaving out rounds that ran a run item's command", () => {
  const steps = [step(0, 0), step(1, 10_000), step(2, 30_000), step(3, 31_000)]
  expect(roundTimes(steps, [], new Set())).toEqual([10_000, 20_000, 1_000])
  expect(roundTimes(steps, [call(12_000, 'npm test')], new Set([commandKey('npm test')]))).toEqual([10_000, 1_000])
  expect(paceOf(detail(steps), [])).toBe(10_000)
  expect(paceOf(detail(steps, [call(12_000, 'npm test')]), [commandKey('npm test')])).toBe(5_500)
  expect(paceOf(detail([step(0, 0, 4_000)]), []), 'before a round has completed, the first request').toBe(4_000)
  expect(paceOf(detail([]), [])).toBeNull()
})

test("a run item's command, while it runs, is timed from when it started", () => {
  const work = { items: [{ do: 'test', run: 'npm  test' }], finished: [], topSince: 0 }
  expect(runningSince(detail([], [call(5_000, 'npm test', 'running')]), work)).toBe(5_000)
  expect(runningSince(detail([], [call(5_000, 'npm test')]), work)).toBeNull()
  expect(runningSince(detail([], [call(5_000, 'npm test', 'running')]), null)).toBeNull()
})

const NOW = 1_000_000
const input = (over: Partial<EtaInput>): EtaInput => ({
  now: NOW,
  pace: 10_000,
  work: null,
  runningSince: null,
  tasks: null,
  since: {},
  sizes: SEEDS,
  commands: {},
  c: 1,
  roundsSinceReport: 0,
  ...over,
})
const rounded = (s: { ms: number; lowMs: number; highMs: number } | null) => s && { ms: Math.round(s.ms), lowMs: Math.round(s.lowMs), highMs: Math.round(s.highMs) }
const listed = (items: { do: string; size?: 's' | 'm' | 'l'; run?: string }[], topSince = NOW) => ({ items, finished: [], topSince })

test("a Progress list's estimate: the item in progress, the rest's medians, a round for the answer", () => {
  const out = estimate(input({ work: listed([{ do: 'a', size: 'm' }, { do: 'b', size: 's' }]) }))
  expect(rounded(out.estimate)).toEqual({ ms: 80_000, lowMs: 66_584, highMs: 108_636 })
  expect(out.items).toEqual([{ key: 'work-0', ms: 50_000 }, { key: 'work-1', ms: 20_000 }])
  expect(out.source).toBe('progress')
  expect(estimate(input({ pace: null, work: listed([{ do: 'a' }]) })).estimate, 'no pace, no estimate').toBeNull()
  expect(estimate(input({})).estimate, 'nothing reported, no estimate').toBeNull()
  expect(rounded(estimate(input({ work: listed([{ do: 'a', size: 'm' }, { do: 'b', size: 's' }], NOW + 5_000) })).estimate)?.ms, 'a clock behind the item').toBe(80_000)
  expect(Math.round(estimate(input({ work: listed([{ do: 'a', size: 'm' }]), c: correction(6, 2) })).estimate?.ms ?? 0)).toBe(76_667)
})

test("a run item is its command's times, timed from when the command started", () => {
  const work = listed([{ do: 'test', run: 'npm test' }])
  const commands = { [commandKey('npm test')]: [180_000, 190_000, 200_000] }
  expect(estimate(input({ work, commands })).estimate).toEqual({ ms: 200_000, lowMs: 105_000, highMs: 390_000 })
  expect(estimate(input({ work, commands, runningSince: NOW - 60_000 })).estimate?.ms).toBe(140_000)
})

const tasks = (statuses: Task['status'][]): Task[] => statuses.map((status, i) => ({ id: `todo-${i}`, subject: `task ${i}`, status }))

test("a task list's estimate: the task in progress from when it began, the pending ones' medians", () => {
  const list = tasks(['completed', 'in_progress', 'pending'])
  const out = estimate(input({ tasks: list, since: { [taskKey(list[1]!)]: NOW - 20_000 } }))
  expect(out.estimate?.ms).toBe(90_000)
  expect(out.source).toBe('tasks')
  expect(out.items.map(i => i.key)).toEqual(['todo-1', 'todo-2'])
})

test('an item far past its range (twice its top) with no report for 12 rounds loses its estimate', () => {
  const list = tasks(['in_progress'])
  const since = (ago: number) => ({ tasks: list, since: { [taskKey(list[0]!)]: NOW - ago } })
  // Range tops out at 78s: 160s is past twice that, 140s only past once.
  expect(estimate(input({ ...since(160_000), roundsSinceReport: 11 })).estimate).not.toBeNull()
  expect(estimate(input({ ...since(160_000), roundsSinceReport: 12 })).estimate).toBeNull()
  expect(estimate(input({ ...since(140_000), roundsSinceReport: 30 })).estimate, 'past its range, not far past').not.toBeNull()
})

test('down to its answer, a list is one round; two rounds later, with Claude still at work, it is none', () => {
  expect(estimate(input({ work: listed([]), roundsSinceReport: 0 })).estimate).toEqual({ ms: 10_000, lowMs: 10_000, highMs: 10_000 })
  expect(estimate(input({ work: listed([]), roundsSinceReport: 2 })).estimate).toBeNull()
})

test('down to its answer, a list is none after three rounds of time too, however few rounds a long call took', () => {
  expect(estimate(input({ work: listed([], NOW - 29_000) })).estimate).toEqual({ ms: 10_000, lowMs: 10_000, highMs: 10_000 })
  expect(estimate(input({ work: listed([], NOW - 31_000) })).estimate).toBeNull()
})

test('a task list with every task done is one round, and none two rounds on', () => {
  const done = tasks(['completed', 'completed'])
  expect(estimate(input({ tasks: done, roundsSinceReport: 0 })).estimate).toEqual({ ms: 10_000, lowMs: 10_000, highMs: 10_000 })
  expect(estimate(input({ tasks: done, roundsSinceReport: 2 })).estimate).toBeNull()
})

test('a finished sized item is learned in round-equivalents, and adds to c; a run item is not', () => {
  const eta = learnItem(freshEta(0), { item: { do: 'a', size: 's' }, since: 0 }, 30_000, 10_000, SEEDS)
  expect(eta.pending.sizes.s).toEqual([3])
  expect(eta.actual).toBe(3)
  expect(eta.estimated).toBe(2)
  expect(learnItem(freshEta(0), { item: { do: 'test', run: 'npm test' }, since: 0 }, 30_000, 10_000, SEEDS).pending.sizes).toEqual({})
  expect(learnItem(freshEta(0), { item: { do: 'a' }, since: 0 }, 30_000, 10_000, SEEDS).pending.sizes.m, 'unsized counts as m').toEqual([3])
  expect(learnItem(freshEta(0), { item: { do: 'a' }, since: 0 }, 30_000, null, SEEDS).pending.sizes).toEqual({})
})

test('a task is timed from when it came into progress to when it finished, once', () => {
  const list = tasks(['in_progress', 'pending'])
  const started = learnTasks(freshEta(0), list, 1_000, 10_000, SEEDS)
  expect(started.since).toEqual({ [taskKey(list[0]!)]: 1_000 })
  const finished = learnTasks(started, tasks(['completed', 'in_progress']), 41_000, 10_000, SEEDS)
  expect(finished.pending.sizes.task).toEqual([4])
  expect(finished.since[taskKey(list[1]!)]).toBe(41_000)
  const again = learnTasks(finished, tasks(['completed', 'in_progress']), 50_000, 10_000, SEEDS)
  expect(again.pending.sizes.task, 'never learned twice').toEqual([4])
  expect(learnTasks(freshEta(0), tasks(['completed']), 1_000, 10_000, SEEDS).pending.sizes, 'one never seen in progress').toEqual({})
})

test('a rewritten task list times the task now at a position as a new one', () => {
  const one = (status: Task['status'], subject: string): Task[] => [{ id: 'todo-0', subject, status }]
  const a = learnTasks(freshEta(0), one('in_progress', 'write types'), 0, 10_000, SEEDS)
  const b = learnTasks(a, one('completed', 'write types'), 30_000, 10_000, SEEDS)
  const c = learnTasks(b, one('in_progress', 'write docs'), 40_000, 10_000, SEEDS)
  const d = learnTasks(c, one('completed', 'write docs'), 60_000, 10_000, SEEDS)
  expect(d.pending.sizes.task).toEqual([3, 2])
})

test("a Bash call's time joins its command's runs, the last 10 kept", () => {
  const key = commandKey('npm test')
  let eta = freshEta(0)
  for (let i = 1; i <= 12; i++) eta = learnCommand(eta, key, i * 1_000)
  expect(eta.pending.commands[key]).toEqual([3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000, 10_000, 11_000, 12_000])
  expect(learnCommand(freshEta(0), key, 0).pending.commands).toEqual({})
})

test('the first estimate keeps what it said before calibration, when the look carries it', () => {
  const shown = { ms: 160_000, lowMs: 80_000, highMs: 320_000 }
  const raw = { ms: 80_000, lowMs: 40_000, highMs: 160_000 }
  const one = tickEta(freshEta(NOW), { estimate: shown, raw, items: [], source: 'progress' }, NOW + 10_000)
  expect(one.first).toEqual({ atMs: 10_000, ...shown, source: 'progress', items: 0, raw })
  expect(one.last, 'the bar and label follow the calibrated one').toEqual(shown)
  expect('raw' in (tickEta(freshEta(NOW), { estimate: shown, items: [], source: 'progress' }, NOW + 10_000).first ?? {})).toBe(false)
})

test('each look keeps the estimate, notes the first, moves the bar on, and marks a growing one', () => {
  const out = (ms: number | null) => ({ estimate: ms === null ? null : { ms, lowMs: ms / 2, highMs: ms * 2 }, items: [], source: 'progress' as const })
  const one = tickEta(freshEta(NOW), out(80_000), NOW + 10_000)
  expect(one.first).toEqual({ atMs: 10_000, ms: 80_000, lowMs: 40_000, highMs: 160_000, source: 'progress', items: 0 })
  expect(Math.round((one.fill ?? 0) * 1000)).toBe(111)
  expect(one.shownMs).toBe(80_000)
  const two = tickEta(one, out(79_000), NOW + 11_000)
  expect(Math.round((two.fill ?? 0) * 1000)).toBe(122)
  expect(two.upUntil).toBeNull()
  const grown = tickEta(two, out(200_000), NOW + 12_000)
  expect(grown.upUntil).toBe(NOW + 17_000)
  expect(grown.first?.ms, 'the first estimate stays the first').toBe(80_000)
  const lost = tickEta(grown, out(null), NOW + 13_000)
  expect(lost.last).toBeNull()
  expect(lost.fill, 'with no estimate the bar holds').toBe(grown.fill)
})

test('a plan change puts the bar back on the share done, back or forward, and notes the jump', () => {
  const out = (ms: number | null) => ({ estimate: ms === null ? null : { ms, lowMs: ms / 2, highMs: ms * 2 }, items: [], source: 'progress' as const })
  const one = tickEta(freshEta(NOW), out(30_000), NOW + 30_000)
  expect(one.fill).toBe(0.5)
  const grown = tickEta(withReplan(one, { added: 3, dropped: 0 }), out(120_000), NOW + 31_000)
  expect(Math.round((grown.fill ?? 0) * 1000), 'back to 31 s of 151 s').toBe(205)
  expect(grown.rebase).toEqual({ at: NOW + 31_000, from: 0.5, to: grown.fill, change: { added: 3, dropped: 0 } })
  expect('replan' in grown, 'taken').toBe(false)
  const steady = tickEta(grown, out(119_000), NOW + 32_000)
  expect(steady.rebase, 'no change, no drift: no jump').toEqual(grown.rebase)
  const shrunk = tickEta(withReplan(steady, { added: 0, dropped: 2 }), out(10_000), NOW + 33_000)
  expect(Math.round((shrunk.fill ?? 0) * 1000), 'forward to 33 s of 43 s').toBe(767)
  expect(shrunk.rebase?.change).toEqual({ added: 0, dropped: 2 })
})

test('with no estimate a plan change waits for one; at the first estimate there is nothing to jump from', () => {
  const out = (ms: number | null) => ({ estimate: ms === null ? null : { ms, lowMs: ms / 2, highMs: ms * 2 }, items: [], source: 'progress' as const })
  const first = tickEta(withReplan(freshEta(NOW), { added: 1, dropped: 0 }), out(30_000), NOW + 30_000)
  expect(first.rebase).toBeUndefined()
  expect('replan' in first).toBe(false)
  const lost = tickEta(withReplan(first, { added: 1, dropped: 0 }), out(null), NOW + 31_000)
  expect(lost.replan).toEqual({ added: 1, dropped: 0 })
  expect(lost.fill).toBe(first.fill)
  const back = tickEta(lost, out(90_000), NOW + 32_000)
  expect(back.rebase?.change).toEqual({ added: 1, dropped: 0 })
})

test('plan changes after the first estimate are tallied, with the estimate the last one led to and when it came', () => {
  const out = (ms: number, n: number) => ({
    estimate: { ms, lowMs: ms / 2, highMs: ms * 2 },
    items: Array.from({ length: n }, (_, i) => ({ key: `work-${i}`, ms: ms / n })),
    source: 'progress' as const,
  })
  const first = tickEta(withReplan(freshEta(NOW), { added: 1, dropped: 0 }), out(30_000, 3), NOW + 30_000)
  expect(first.first?.items, 'how many items the first estimate was for').toBe(3)
  expect(first.replanned, 'a change the first estimate already covers').toBeUndefined()
  const grown = tickEta(withReplan(first, { added: 3, dropped: 0 }), out(120_000, 6), NOW + 31_000)
  expect(grown.replanned).toEqual({ count: 1, added: 3, dropped: 0, atMs: 31_000, ms: 120_000, lowMs: 60_000, highMs: 240_000 })
  const steady = tickEta(grown, out(100_000, 6), NOW + 40_000)
  expect(steady.replanned, 'a look with no change keeps it').toEqual(grown.replanned)
  const lost = tickEta(withReplan(steady, { added: 0, dropped: 2 }), { estimate: null, items: [], source: null }, NOW + 41_000)
  expect(lost.replanned?.count, 'a change waits for an estimate').toBe(1)
  const back = tickEta(lost, out(50_000, 3), NOW + 42_000)
  expect(back.replanned).toEqual({ count: 2, added: 3, dropped: 2, atMs: 42_000, ms: 50_000, lowMs: 25_000, highMs: 100_000 })
  expect(back.first?.items, 'the first stays the first').toBe(3)
})

test("the summary's ⏱ line: the first estimate and the time taken; after re-plans, what the first was for, what changed, and the last estimate", () => {
  const base = { atMs: 10_000, estimatedMs: 110_000, lowMs: 50_000, highMs: 200_000, tookMs: 1_010_000 }
  expect(accuracyLine(base)).toBe('⏱ estimated ~2m (1–4m) · took 17m 00s')
  expect(accuracyLine({ ...base, items: 3, source: 'progress' }), 'no re-plan: as it always read').toBe('⏱ estimated ~2m (1–4m) · took 17m 00s')
  const replanned = { count: 2, added: 7, dropped: 1, atMs: 780_000, ms: 240_000, lowMs: 180_000, highMs: 360_000 }
  expect(accuracyLine({ ...base, items: 3, source: 'progress', replanned })).toBe(
    '⏱ estimated ~2m (1–4m) for 3 items · took 17m 00s · re-planned 2× (+7 −1) → ~4m left at 13m 00s',
  )
  expect(accuracyLine({ ...base, items: 1, source: 'tasks', replanned: { ...replanned, count: 1, dropped: 0 } })).toBe(
    '⏱ estimated ~2m (1–4m) for 1 task · took 17m 00s · re-planned (+7) → ~4m left at 13m 00s',
  )
  expect(accuracyLine({ ...base, replanned: { ...replanned, added: 0, ms: 5_000 } }), 'no item count kept, a late re-plan').toBe(
    '⏱ estimated ~2m (1–4m) · took 17m 00s · re-planned 2× (−1) → a few seconds left at 13m 00s',
  )
})

test(`with no plan change the bar jumps only once it drifts more than ${DRIFT * 100} points from the share done`, () => {
  const out = (ms: number) => ({ estimate: { ms, lowMs: ms / 2, highMs: ms * 2 }, items: [], source: 'progress' as const })
  const one = tickEta(freshEta(NOW), out(30_000), NOW + 30_000)
  const near = tickEta(one, out(40_000), NOW + 31_000)
  expect(near.rebase, '31 s of 71 s is 0.44: within the drift').toBeUndefined()
  expect((near.fill ?? 0) > 0.5).toBe(true)
  const far = tickEta(near, out(90_000), NOW + 32_000)
  expect(Math.round((far.fill ?? 0) * 1000), 'put back on 32 s of 122 s').toBe(262)
  expect(far.rebase?.change).toBeNull()
})


test('at the answer, the one item still listed is learned up to the closing round; with two left, a run item or no closing round, nothing is', () => {
  const listed = (items: WorkItem[]) => ({ ...freshEta(0), work: { items, finished: [], topSince: 10_000 } })
  expect(learnOpenTop(listed([{ do: 'a', size: 's' }]), 40_000, 10_000, SEEDS).pending.sizes.s).toEqual([3])
  expect(learnOpenTop(listed([{ do: 'a', size: 's' }, { do: 'b', size: 's' }]), 40_000, 10_000, SEEDS).pending.sizes).toEqual({})
  expect(learnOpenTop(listed([{ do: 'test', run: 'npm test' }]), 40_000, 10_000, SEEDS).pending.sizes).toEqual({})
  expect(learnOpenTop(listed([{ do: 'a', size: 's' }]), null, 10_000, SEEDS).pending.sizes).toEqual({})
  expect(learnOpenTop(listed([{ do: 'a', size: 's' }]), 10_000, 10_000, SEEDS).pending.sizes, 'a closing round no later than the item').toEqual({})
  expect(learnOpenTop(listed([]), 40_000, 10_000, SEEDS).pending.sizes).toEqual({})
  expect(learnOpenTop(freshEta(0), 40_000, 10_000, SEEDS).pending.sizes).toEqual({})
})

test("the closing round began at the last request's start", () => {
  const step = (startedAt?: number): StepRecord => ({ index: 0, ...(startedAt === undefined ? {} : { startedAt }), durationMs: 1, tools: [], tokensIn: 0, tokensOut: 0, stopReason: null })
  const detail = (stepLog: StepRecord[]): Detail => ({ calls: [], files: [], reads: [], stepLog, agentIds: [] })
  expect(closingAt(detail([step(1_000), step(5_000)]))).toBe(5_000)
  expect(closingAt(detail([]))).toBeNull()
  expect(closingAt(detail([step()]))).toBeNull()
})

test('the open item learned at the answer is marked finished, so a loop resumed later never learns it again', () => {
  const eta = { ...freshEta(0), work: { items: [{ do: 'a', size: 's' as const }], finished: ['z'], topSince: 10_000 } }
  expect(learnOpenTop(eta, 40_000, 10_000, SEEDS).work).toEqual({ items: [], finished: ['z', 'a'], topSince: 40_000 })
})

test("a Progress list's estimate says how much of it measured commands make up", () => {
  const key = commandKey('npm test')
  const out = estimate(input({ work: { items: [{ do: 'test', run: 'npm test' }, { do: 'b', size: 's' }, { do: 'c', run: 'make' }], finished: [], topSince: NOW }, commands: { [key]: [600_000, 600_000, 600_000, 600_000, 600_000] } }))
  // npm test as measured; `make` was never timed, so it is a guess, and the correction may scale it.
  expect(out.measuredMs).toBe(600_000)
  expect(out.measuredRuns).toBe(1)
})

test('each look keeps its estimate before calibration too, for a main turn that waits on this loop', () => {
  const shown = { ms: 160_000, lowMs: 80_000, highMs: 320_000 }
  const raw = { ms: 80_000, lowMs: 40_000, highMs: 160_000 }
  expect(tickEta(freshEta(NOW), { estimate: shown, raw, items: [], source: 'progress' }, NOW + 10_000).lastRaw).toEqual(raw)
  expect(tickEta(freshEta(NOW), { estimate: shown, items: [], source: 'progress' }, NOW + 10_000).lastRaw, 'none given: the estimate was not calibrated').toEqual(shown)
})
