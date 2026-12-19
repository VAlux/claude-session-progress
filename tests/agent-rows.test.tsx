import { expect, test } from 'claude-code/testing'

import type { AgentRun } from '../types'
import { agentLine, agentList, foldAgents, MAX_NAME, miniBar, stepWindow } from '../hooks/agents'
import { freshEta } from '../hooks/eta'

const NOW = 1_000_000

/** A subagent's run, started 40 s before `NOW` and still running, with `over` on top. */
function run(over: Partial<AgentRun> = {}): AgentRun {
  return {
    id: 'a1',
    description: 'Write migration',
    type: 'general-purpose',
    parentId: null,
    dispatchedByMain: true,
    startedAt: NOW - 40_000,
    finishedAt: null,
    durationMs: null,
    reason: null,
    steps: 2,
    toolCalls: 4,
    errors: 0,
    running: [],
    lastActivity: null,
    tokensIn: 0,
    tokensOut: 0,
    tasks: [],
    eta: freshEta(NOW - 40_000),
    ...over,
  }
}

/** A run that reported 2 items done and 4 left, half way along its countdown's bar, with about 2 minutes left. */
function reporting(over: Partial<AgentRun> = {}): AgentRun {
  const eta = {
    ...freshEta(NOW - 40_000),
    work: { items: [{ do: 'c' }, { do: 'd' }, { do: 'e' }, { do: 'f' }], finished: ['a', 'b'], topSince: NOW - 10_000 },
    fill: 0.5,
    last: { ms: 120_000, lowMs: 90_000, highMs: 180_000 },
  }
  return run({ eta, ...over })
}

const full = { now: NOW, eta: true, narrow: false }

test('a reporting subagent shows its items, its bar and its countdown', () => {
  const line = agentLine(reporting(), full)
  expect(line.state).toBe('running')
  expect(line.text).toBe('Write migration · general-purpose · 2/6 items ▰▰▱▱▱▱ · ~2m left')
})

test('a subagent that reported nothing shows its calls and time, and no bar', () => {
  const line = agentLine(run({ description: 'Scan docs', type: null }), full)
  expect(line.text).toBe('Scan docs · 4 calls · 40s')
  expect(line.text.includes('▰')).toBe(false)
})

test("a running subagent's activity is its last running call, else its last activity", () => {
  expect(agentLine(run({ lastActivity: 'reading a.ts', running: [{ id: 'c1', label: 'npm test' }] }), full).activity).toBe('npm test')
  expect(agentLine(run({ lastActivity: 'reading a.ts' }), full).activity).toBe('reading a.ts')
  expect(agentLine(run(), full).activity).toBe(null)
})

test('a finished subagent says how long it took, with no activity', () => {
  const line = agentLine(reporting({ finishedAt: NOW, durationMs: 65_000, reason: 'answer', toolCalls: 12, lastActivity: 'x' }), full)
  expect(line.state).toBe('answer')
  expect(line.text.endsWith('12 calls · took 1m 05s')).toBe(true)
  expect(line.text.includes('left')).toBe(false)
  expect(line.activity).toBe(null)
})

test('an interrupted or failed subagent is marked so', () => {
  expect(agentLine(run({ finishedAt: NOW, reason: 'aborted' }), full).state).toBe('aborted')
  expect(agentLine(run({ finishedAt: NOW, reason: 'error' }), full).state).toBe('error')
})

test('a long description is cut, and the countdown stays', () => {
  const line = agentLine(reporting({ description: 'x'.repeat(60), type: null }), full)
  const name = line.text.split(' · ')[0]!
  expect(name.length).toBe(MAX_NAME)
  expect(name.endsWith('…')).toBe(true)
  expect(line.text.includes('~2m left')).toBe(true)
})

test('without the countdown, a task list gives its count and bar and no time left', () => {
  const tasks = [
    { id: '1', subject: 'one', status: 'completed' as const },
    { id: '2', subject: 'two', status: 'pending' as const },
  ]
  const line = agentLine(reporting({ tasks, type: null }), { ...full, eta: false })
  expect(line.text).toBe('Write migration · 1/2 tasks ▰▰▰▱▱▱ · 4 calls · 40s')
})

test('narrow, a row keeps its name and countdown', () => {
  const line = agentLine(reporting({ running: [{ id: 'c', label: 'npm test' }] }), { ...full, narrow: true })
  expect(line.text).toBe('Write migration · ~2m left')
  expect(line.activity).toBe(null)
  expect(agentLine(run(), { ...full, narrow: true }).text).toBe('Write migration · 40s')
})

test('the mini bar rounds its fill to six cells', () => {
  expect(miniBar(0)).toBe('▱▱▱▱▱▱')
  expect(miniBar(0.5)).toBe('▰▰▰▱▱▱')
  expect(miniBar(1)).toBe('▰▰▰▰▰▰')
})

test('rows that do not fit fold the finished ones first, then the running ones past the room', () => {
  const finished = (id: string, at: number) => run({ id, startedAt: at, finishedAt: NOW, reason: 'answer' })
  const running = (id: string, at: number) => run({ id, startedAt: at })
  const runs = [running('r3', 5), finished('d1', 1), running('r1', 3), finished('d2', 2), running('r2', 4)]

  const all = foldAgents(runs, 5)
  expect(all.shown.map(r => r.id)).toEqual(['d1', 'd2', 'r1', 'r2', 'r3'])
  expect(all.doneFolded).toBe(0)

  const four = foldAgents(runs, 4)
  expect(four.shown.map(r => r.id)).toEqual(['r1', 'r2', 'r3'])
  expect(four.doneFolded).toBe(2)
  expect(four.moreFolded).toBe(0)

  const three = foldAgents(runs, 3)
  expect(three.shown.map(r => r.id)).toEqual(['r1'])
  expect(three.doneFolded).toBe(2)
  expect(three.moreFolded).toBe(2)

  expect(foldAgents(runs, 0).shown).toEqual([])
})

test("a subagent that answered fills its mini bar, whatever its countdown's fill was", () => {
  const line = agentLine(reporting({ finishedAt: NOW, durationMs: 65_000, reason: 'answer' }), full)
  expect(line.text.includes('▰▰▰▰▰▰')).toBe(true)
  const stopped = agentLine(reporting({ finishedAt: NOW, durationMs: 65_000, reason: 'aborted' }), full)
  expect(stopped.text.includes('▰▰▱▱▱▱')).toBe(true)
})

/** The text of each part of a row with `tone`. */
const toned = (line: ReturnType<typeof agentLine>, tone: string) => line.parts.filter(p => p.tone === tone).map(p => p.text)

test("a row's parts carry their tone: counts bright, units and separators dim, the bar split, the countdown accented", () => {
  const line = agentLine(reporting(), full)
  expect(line.parts.map(p => p.text).join('')).toBe(line.text)
  expect(toned(line, 'name')).toEqual(['Write migration'])
  expect(toned(line, 'value')).toEqual(['2/6'])
  expect(toned(line, 'barOn')).toEqual(['▰▰'])
  expect(toned(line, 'barOff')).toEqual(['▱▱▱▱'])
  expect(toned(line, 'eta')).toEqual(['~2m left'])
  expect(toned(line, 'meta')).toContain(' · ')
  expect(toned(line, 'meta')).toContain('general-purpose')
})

test("a row's calls and time are bright numbers with dim units", () => {
  const running = agentLine(run({ type: null }), full)
  expect(toned(running, 'value')).toEqual(['4', '40s'])
  expect(toned(running, 'unit')).toEqual([' calls'])
  const finished = agentLine(run({ type: null, finishedAt: NOW, durationMs: 65_000, reason: 'answer' }), full)
  expect(toned(finished, 'value')).toEqual(['4', '1m 05s'])
  expect(toned(finished, 'unit')).toEqual([' calls', 'took '])
})

test('a countdown that just grew is marked up, as the main bar marks it', () => {
  const grown = reporting()
  const line = agentLine({ ...grown, eta: { ...grown.eta!, upUntil: NOW + 3_000 } }, full)
  expect(toned(line, 'up')).toEqual(['~2m left ↑'])
  expect(toned(line, 'eta')).toEqual([])
})

test('the mini bar fills by the items done, as its count says, not by how far its countdown has got', () => {
  const ahead = reporting()
  const line = agentLine({ ...ahead, eta: { ...ahead.eta!, fill: 0.8 } }, full)
  expect(line.text).toBe('Write migration · general-purpose · 2/6 items ▰▰▱▱▱▱ · ~2m left')
  const behind = agentLine({ ...ahead, eta: { ...ahead.eta!, fill: 0.05 } }, full)
  expect(toned(behind, 'barOn')).toEqual(['▰▰'])
})

/** `n` steps, the ones before `active` done, the one at `active` in progress. */
const steps = (n: number, active: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    subject: `Step ${i + 1}`,
    status: i < active ? ('completed' as const) : i === active ? ('in_progress' as const) : ('pending' as const),
  }))

test('the step window keeps the step in progress in view, just after the last one done', () => {
  expect(stepWindow(steps(3, 1), 5)).toEqual({ start: 0, count: 3, above: 0, below: 0 })
  expect(stepWindow(steps(12, 0), 5)).toEqual({ start: 0, count: 5, above: 0, below: 7 })
  expect(stepWindow(steps(12, 11), 5)).toEqual({ start: 7, count: 5, above: 7, below: 0 })
})

test('a window cut on both sides gives up a row, and a list all done shows its last steps', () => {
  expect(stepWindow(steps(12, 5), 5)).toEqual({ start: 4, count: 4, above: 4, below: 4 })
  expect(stepWindow(steps(12, 12), 5)).toEqual({ start: 7, count: 5, above: 7, below: 0 })
})

test('a window with no room, or a list with no steps, shows none', () => {
  expect(stepWindow(steps(4, 1), 0).count).toBe(0)
  expect(stepWindow([], 5).count).toBe(0)
})

test("a subagent's list is its task list, else its reported items with the countdown on", () => {
  const tasks = [{ id: '1', subject: 'one', status: 'pending' as const }]
  expect(agentList(reporting({ tasks }), true)).toEqual({ list: tasks, unit: 'tasks' })
  const items = agentList(reporting(), true)
  expect(items.unit).toBe('items')
  expect(items.list.map(t => t.subject)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  expect(agentList(reporting(), false).list).toEqual([])
})

test('a kept run is always shown, in dispatch order, and the others fold around it', () => {
  const finished = (id: string, at: number) => run({ id, startedAt: at, finishedAt: NOW, reason: 'answer' })
  const running = (id: string, at: number) => run({ id, startedAt: at })
  const runs = [running('r3', 5), finished('d1', 1), running('r1', 3), finished('d2', 2), running('r2', 4)]

  expect(foldAgents(runs, 5, 'd1').shown.map(r => r.id)).toEqual(['d1', 'd2', 'r1', 'r2', 'r3'])

  const kept = foldAgents(runs, 4, 'd1')
  expect(kept.shown.map(r => r.id)).toEqual(['d1', 'r1'])
  expect(kept.doneFolded).toBe(1)
  expect(kept.moreFolded).toBe(2)

  const last = foldAgents(runs, 3, 'r3')
  expect(last.shown.map(r => r.id)).toEqual(['r3'])
  expect(last.doneFolded).toBe(2)
  expect(last.moreFolded).toBe(2)

  expect(foldAgents(runs, 1, 'r2').shown.map(r => r.id)).toEqual(['r2'])
  expect(foldAgents(runs, 0, 'r2').shown).toEqual([])
  expect(foldAgents(runs, 3, 'gone').shown.map(r => r.id)).toEqual(['r1'])
})

test('a kept run started in the same millisecond as another keeps its place after it', () => {
  const runs = [run({ id: 'x', startedAt: 7 }), run({ id: 'y', startedAt: 7 })]
  expect(foldAgents(runs, 2, 'x').shown.map(r => r.id)).toEqual(['x', 'y'])
})
