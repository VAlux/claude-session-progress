import { expect, test } from 'claude-code/testing'

import { MAX_CALLS, emptyDetail } from '../hooks/details'
import { itemSample, roundSamples } from '../hooks/samples'
import type { CallRecord, Detail, StepRecord } from '../types'

const step = (startedAt: number, tokensIn: number, tokensOut: number, model: string | undefined = 'claude-opus-5-5'): StepRecord => ({
  index: 0,
  startedAt,
  durationMs: 1_000,
  tools: [],
  tokensIn,
  tokensOut,
  stopReason: null,
  ...(model === undefined ? {} : { model }),
})
const call = (from: number, to: number, agentId?: string): CallRecord => ({
  id: `${from}`,
  tool: 'Read',
  label: 'read',
  startedAt: from,
  durationMs: to - from,
  status: 'ok',
  ...(agentId === undefined ? {} : { agentId }),
})

const detail: Detail = {
  ...emptyDetail(),
  stepLog: [step(0, 10_000, 100), step(10_000, 12_000, 200), step(20_000, 13_000, 300), step(30_000, 16_000, 400)],
  // Two that overlap count their time once; a subagent's is not the loop's own.
  calls: [call(20_000, 34_000, 'a1'), call(21_000, 25_000), call(22_000, 24_000), call(31_000, 33_000)],
}
const x = { kind: 'm' as const, since: 15_000, until: 35_000, detail, runs: [], isAgent: false }

test("an item's sample adds up its own window and the pace before it", () => {
  expect(itemSample(x)).toEqual({
    kind: 'm',
    model: 'claude-opus-5-5',
    isAgent: false,
    ms: 20_000,
    steps: 2,
    tokensOut: 700,
    ctxGrowth: 4_000,
    toolMs: 6_000,
    paceAtStart: 10_000,
  })
})

test('an item with no request of its own or no pace before it is not sampled', () => {
  expect(itemSample({ ...x, until: 16_000 })).toBe(null)
  expect(itemSample({ ...x, since: -1 })).toBe(null)
})

test('an item a compaction fell in grew the prompt by nothing', () => {
  const shrunk = { ...detail, stepLog: [...detail.stepLog.slice(0, 3), step(30_000, 5_000, 400)] }
  expect(itemSample({ ...x, detail: shrunk })!.ctxGrowth).toBe(0)
})

test('rounds are sampled once, and a compaction has no growth', () => {
  const all = roundSamples(detail, true)
  expect(all.map(r => r.growth)).toEqual([null, 2_000, 1_000, 3_000])
  expect(all.every(r => r.isAgent && r.model === 'claude-opus-5-5')).toBe(true)
  const later = roundSamples(detail, true, 10_000)
  expect(later.map(r => r.out)).toEqual([300, 400])
  expect(later.map(r => r.growth)).toEqual([1_000, 3_000])
  const shrunk = { ...detail, stepLog: [...detail.stepLog, step(40_000, 5_000, 100)] }
  expect(roundSamples(shrunk, true).at(-1)!.growth).toBe(null)
})

test('a request with no usage is no round to sample', () => {
  const unknown = { ...detail, stepLog: [...detail.stepLog, step(40_000, 0, 0), step(50_000, 17_000, 500)] }
  expect(roundSamples(unknown, false, 30_000)).toEqual([{ model: 'claude-opus-5-5', isAgent: false, out: 500, growth: 1_000 }])
})

test("a round carries its own request's model, and an item that ran on two is not sampled", () => {
  const mixed = { ...detail, stepLog: [...detail.stepLog.slice(0, 3), step(30_000, 16_000, 400, 'claude-sonnet-5-5')] }
  expect(roundSamples(mixed, false).map(r => r.model)).toEqual(['claude-opus-5-5', 'claude-opus-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'])
  expect(itemSample({ ...x, detail: mixed })).toBe(null)
  expect(itemSample({ ...x, until: 25_000, detail: mixed })!.model).toBe('claude-opus-5-5')
})

test('a round whose model is not on record is not sampled', () => {
  const { model, ...bare } = detail.stepLog[3]!
  const old = { ...detail, stepLog: [...detail.stepLog.slice(0, 3), bare] }
  expect(roundSamples(old, false, 20_000)).toEqual([])
})

test("a call counts for the part of it inside the item, whichever side it runs past", () => {
  const calls = [call(10_000, 17_000), call(34_000, 60_000)]
  expect(itemSample({ ...x, detail: { ...detail, calls } })!.toolMs).toBe(3_000)
})

test('an item from before the call log reaches back is not sampled', () => {
  const calls = Array.from({ length: MAX_CALLS }, (_, i) => call(20_000 + i, 20_001 + i))
  expect(itemSample({ ...x, detail: { ...detail, calls } })).toBe(null)
  expect(itemSample({ ...x, detail: { ...detail, calls: [call(1_000, 1_001), ...calls.slice(1)] } })).not.toBe(null)
})
