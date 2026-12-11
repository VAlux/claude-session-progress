import { expect, test } from 'claude-code/testing'

import { TOKEN_SEEDS, costLeft, costOfRounds, forecastKey, priorOf, roundsLeft, sumLeft, tokenPace, totalCost, withForecast } from '../hooks/cost'
import { emptyDetail } from '../hooks/details'
import { freshEta } from '../hooks/eta'
import { costAccuracy, stepCost, usd, usdAbout, usdRange } from '../hooks/frames'
import type { Dollars, EtaTurn, Spread, StepRecord } from '../types'

test('a step costs its tokens at the model\'s list prices', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 }
  // 2 fresh + 2.5 cache write + 0.2 cache read + 10 output
  expect(Math.round(stepCost('claude-sonnet-5-5', usage) * 1000) / 1000).toBe(14.7)
})

test('a model the table does not know costs nothing, and so does a step with no usage', () => {
  const usage = { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  expect(stepCost('some-other-model', usage)).toBe(0)
  expect(stepCost('claude-opus-5-5', null)).toBe(0)
})

test('opus 5.5 is priced apart from the opus 5 family', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  expect(Math.round(stepCost('claude-opus-5-5', usage) * 1000) / 1000).toBe(4)
  expect(Math.round(stepCost('claude-opus-5', usage) * 1000) / 1000).toBe(5)
})

test('dollars read with cents, one decimal from ten up, and a floor under a cent', () => {
  expect(usd(0.0004)).toBe('<$0.01')
  expect(usd(0.126)).toBe('$0.13')
  expect(usd(12.34)).toBe('$12.3')
})

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6
const opus = { input: 4, output: 20, cacheRead: 0.2 }
const step = (tokensIn: number, tokensOut: number, startedAt = 0): StepRecord => ({
  index: 0,
  startedAt,
  durationMs: 1_000,
  tools: [],
  tokensIn,
  tokensOut,
  stopReason: null,
})

test('rounds left cost the context read again, what each adds, and what each writes', () => {
  const pace = { context: 10_000, growth: 1_000, out: 500 }
  expect(near(costOfRounds(2, pace, opus), 0.0342)).toBe(true)
  // The same two rounds, as a step's own cost bills them.
  const bill = (read: number) =>
    stepCost('claude-opus-5-5', { input_tokens: 0, output_tokens: 500, cache_read_input_tokens: read, cache_creation_input_tokens: 1_000 })
  expect(near(costOfRounds(2, pace, opus), bill(10_000) + bill(11_000))).toBe(true)
})

test("the token pace blends the turn's means with the prior; a compaction is no growth", () => {
  const pace = tokenPace([step(10_000, 100), step(12_000, 300), step(9_000, 200), step(10_000, 400)], { out: 1_000, growth: 2_500 })!
  expect(pace.context).toBe(10_000)
  expect(near(pace.growth, 28_000 / 12)).toBe(true) // 2000 and 1000, with ten of 2500
  expect(near(pace.out, 11_000 / 14)).toBe(true)
  expect(tokenPace([], { out: 1_000, growth: 2_500 })).toBe(null)
})

test('a request with no usage says nothing of the token pace', () => {
  const prior = { out: 1_000, growth: 2_500 }
  expect(tokenPace([step(10_000, 100), step(0, 0)], prior)).toEqual(tokenPace([step(10_000, 100)], prior))
  expect(tokenPace([step(0, 0)], prior)).toBe(null)
})

test('the prior is the seeds until 10 rounds of its own kind are stored, its own model first', () => {
  const rounds = (n: number, model: string, isAgent: boolean, out: number) => Array.from({ length: n }, () => ({ model, isAgent, out, growth: out * 2 }))
  expect(priorOf(rounds(9, 'a', false, 50), 'a', false)).toEqual(TOKEN_SEEDS)
  expect(priorOf(rounds(50, 'a', true, 50), 'a', false)).toEqual(TOKEN_SEEDS)
  expect(priorOf(rounds(10, 'b', false, 50), 'a', false)).toEqual({ out: 50, growth: 100 })
  expect(priorOf([...rounds(10, 'b', false, 50), ...rounds(10, 'a', false, 70)], 'a', false)).toEqual({ out: 70, growth: 140 })
})

test('rounds left leave out measured command time but for the round that starts it, and are never under the closing one', () => {
  expect(roundsLeft(80_000, 0, 0, 10_000)).toBe(8)
  expect(roundsLeft(80_000, 30_000, 1, 10_000)).toBe(6)
  expect(roundsLeft(20_000, 30_000, 0, 10_000)).toBe(1)
})

test('a forecast keeps its ends in order, and an unknown model or no step has none', () => {
  const detail = { ...emptyDetail(), stepLog: [step(10_000, 100, 0), step(12_000, 300, 10_000)] }
  const x = {
    spread: { ms: 80_000, lowMs: 60_000, highMs: 120_000 },
    measuredMs: 0,
    measuredRuns: 0,
    detail,
    runs: [],
    model: 'claude-opus-5-5',
    prior: TOKEN_SEEDS,
  }
  const left = costLeft(x)!
  expect(left.lowUsd < left.usd && left.usd < left.highUsd).toBe(true)
  expect(costLeft({ ...x, model: 'some-other-model' })).toBe(null)
  expect(costLeft({ ...x, model: null })).toBe(null)
  expect(costLeft({ ...x, detail: emptyDetail() })).toBe(null)
})

test('costs left add up, and one unknown leaves no total', () => {
  const d = { usd: 1, lowUsd: 0.5, highUsd: 2 }
  expect(sumLeft([d, d])).toEqual({ usd: 2, lowUsd: 1, highUsd: 4 })
  expect(sumLeft([d, null])).toBe(null)
})

test('a forecast reads to two figures', () => {
  expect([0.6973, 1.13, 9.96, 47.2].map(usdAbout)).toEqual(['$0.70', '$1.10', '$10', '$47'])
  expect(usdRange({ usd: 0.7, lowUsd: 0.551, highUsd: 0.949 })).toBe(' ($0.55–0.95)')
  expect(usdRange({ usd: 0.7, lowUsd: 0.699, highUsd: 0.701 })).toBe('')
})

const dollars: Dollars = { usd: 1, lowUsd: 0.5, highUsd: 2 }
const spread: Spread = { ms: 1, lowMs: 1, highMs: 1 }
const eta = (last: Spread | null, more: Partial<EtaTurn> = {}): EtaTurn => ({ ...freshEta(0), last, ...more })

test('the total is what is spent and what is left', () => {
  expect(totalCost(0.25, dollars)).toEqual({ usd: 1.25, lowUsd: 0.75, highUsd: 2.25 })
})

test('a forecast holds while its key does, and its first total is kept', () => {
  const one = withForecast(eta(spread), { key: 'a', spentUsd: 0.25, left: () => dollars })
  expect(one.cost).toEqual({ key: 'a', left: dollars, total: { usd: 1.25, lowUsd: 0.75, highUsd: 2.25 } })
  expect(one.firstCost).toEqual({ usd: 1.25, lowUsd: 0.75, highUsd: 2.25 })
  const again = withForecast(one, { key: 'a', spentUsd: 9, left: () => ({ usd: 9, lowUsd: 9, highUsd: 9 }) })
  expect(again.cost).toEqual(one.cost)
  const two = withForecast(one, { key: 'b', spentUsd: 3, left: () => ({ usd: 2, lowUsd: 1, highUsd: 3 }) })
  expect(two.cost!.left.usd).toBe(2)
  expect(two.firstCost).toEqual(one.firstCost)
})

test('no countdown, or no price, leaves no forecast', () => {
  const had = eta(spread, { cost: { key: 'a', left: dollars, total: dollars } })
  expect(withForecast({ ...had, last: null }, { key: 'a', spentUsd: 0, left: () => dollars }).cost).toBe(null)
  expect(withForecast(had, { key: 'b', spentUsd: 0, left: () => null }).cost).toBe(null)
})

test('a re-plan notes the total it led to', () => {
  const replanned = { ...spread, atMs: 5, count: 1, added: 2, dropped: 0 }
  const after = withForecast(eta(spread, { replanned }), { key: 'a', spentUsd: 0.5, left: () => dollars })
  expect(after.replanned!.costUsd).toBe(1.5)
  // A later look with no new re-plan leaves it be.
  expect(withForecast(after, { key: 'b', spentUsd: 4, left: () => dollars }).replanned!.costUsd).toBe(1.5)
})

test('the key changes with a round, an item, a task, or a waited-on round, and not with time', () => {
  const x = eta(spread, { work: { items: [{ do: 'x' }], finished: [], topSince: 0 } })
  const key = forecastKey(x, null, 3, [])
  expect(forecastKey({ ...x, lastTickAt: 99, last: { ms: 9, lowMs: 9, highMs: 9 } }, null, 3, [])).toBe(key)
  expect(forecastKey(x, null, 4, [])).not.toBe(key)
  expect(forecastKey({ ...x, work: { ...x.work!, items: [{ do: 'y' }] } }, null, 3, [])).not.toBe(key)
  expect(forecastKey(x, null, 3, [{ id: 'a1', steps: 1 }])).not.toBe(key)
  expect(forecastKey(x, null, 3, [{ id: 'a1', steps: 2 }])).not.toBe(forecastKey(x, null, 3, [{ id: 'a1', steps: 1 }]))
  const task = { id: '1', subject: 'a', status: 'pending' as const }
  expect(forecastKey(x, [{ ...task, status: 'completed' }], 3, [])).not.toBe(forecastKey(x, [task], 3, []))
})

test('the summary says what the cost was estimated at, and what a re-plan made of it', () => {
  const cost = { usd: 0.7, lowUsd: 0.55, highUsd: 0.95, tookUsd: 0.74, agentsUsd: 0 }
  const verdict = { atMs: 0, estimatedMs: 1, lowMs: 1, highMs: 1, tookMs: 1 }
  const replanned = { ms: 1, lowMs: 1, highMs: 1, atMs: 1, count: 1, added: 1, dropped: 0 }
  expect(costAccuracy(undefined)).toBe('')
  expect(costAccuracy(verdict), 'a summary kept from before costs were forecast').toBe('')
  expect(costAccuracy({ ...verdict, cost })).toBe('estimated ~$0.70 ($0.55–0.95)')
  expect(costAccuracy({ ...verdict, cost, replanned: { ...replanned, costUsd: 1.1 } })).toBe('estimated ~$0.70 → ~$1.10 after re-plan')
  expect(costAccuracy({ ...verdict, cost, replanned })).toBe('estimated ~$0.70 ($0.55–0.95)')
})

test('a total under half a cent is no estimate to show', () => {
  const cost = { usd: 0.004, lowUsd: 0.002, highUsd: 0.006, tookUsd: 0.01, agentsUsd: 0 }
  expect(costAccuracy({ atMs: 0, estimatedMs: 1, lowMs: 1, highMs: 1, tookMs: 1, cost })).toBe('')
})

test('with a round under way the forecast stands, and a re-plan takes its total from the next one', () => {
  const held = eta(spread, { cost: { key: 'a', left: dollars, total: dollars }, replanned: { ...spread, atMs: 5, count: 1, added: 2, dropped: 0 } })
  const during = withForecast(held, { key: 'b', spentUsd: 5, left: () => dollars, isUnderway: true })
  expect(during.cost).toEqual(held.cost)
  expect(during.replanned!.costUsd).toBe(undefined)
  expect(withForecast(during, { key: 'b', spentUsd: 5, left: () => dollars }).replanned!.costUsd).toBe(6)
  const none = withForecast(eta(spread), { key: 'a', spentUsd: 5, left: () => dollars, isUnderway: true })
  expect(none.cost).toBe(null)
  expect(none.firstCost).toBe(undefined)
})
