import { expect, test } from 'claude-code/testing'

import { emptyDetail } from '../hooks/details'
import { itemSample, roundSamples } from '../hooks/samples'
import type { CallRecord, Detail, StepRecord } from '../types'

const step = (startedAt: number, tokensIn: number, tokensOut: number): StepRecord => ({
  index: 0,
  startedAt,
  durationMs: 1_000,
  tools: [],
  tokensIn,
  tokensOut,
  stopReason: null,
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
const x = { kind: 'm' as const, since: 15_000, until: 35_000, detail, runs: [], model: 'claude-opus-5-5', isAgent: false }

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

test('an item with no request of its own, no pace before it, or no known model is not sampled', () => {
  expect(itemSample({ ...x, until: 16_000 })).toBe(null)
  expect(itemSample({ ...x, since: -1 })).toBe(null)
  expect(itemSample({ ...x, model: null })).toBe(null)
})

test('an item a compaction fell in grew the prompt by nothing', () => {
  const shrunk = { ...detail, stepLog: [...detail.stepLog.slice(0, 3), step(30_000, 5_000, 400)] }
  expect(itemSample({ ...x, detail: shrunk })!.ctxGrowth).toBe(0)
})

test('rounds are sampled once, and a compaction has no growth', () => {
  const all = roundSamples(detail, 'claude-opus-5-5', true)
  expect(all.map(r => r.growth)).toEqual([null, 2_000, 1_000, 3_000])
  expect(all.every(r => r.isAgent && r.model === 'claude-opus-5-5')).toBe(true)
  const later = roundSamples(detail, 'claude-opus-5-5', true, 10_000)
  expect(later.map(r => r.out)).toEqual([300, 400])
  expect(later.map(r => r.growth)).toEqual([1_000, 3_000])
  const shrunk = { ...detail, stepLog: [...detail.stepLog, step(40_000, 5_000, 100)] }
  expect(roundSamples(shrunk, 'claude-opus-5-5', true).at(-1)!.growth).toBe(null)
  expect(roundSamples(detail, null, true)).toEqual([])
})

test('a request with no usage is no round to sample', () => {
  const unknown = { ...detail, stepLog: [...detail.stepLog, step(40_000, 0, 0), step(50_000, 17_000, 500)] }
  expect(roundSamples(unknown, 'claude-opus-5-5', false, 30_000)).toEqual([{ model: 'claude-opus-5-5', isAgent: false, out: 500, growth: 1_000 }])
})
