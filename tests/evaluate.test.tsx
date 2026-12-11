import { expect, test } from 'claude-code/testing'

import { compareTimeModels } from '../hooks/evaluate'
import type { ItemSample } from '../types'

/** Repeatable numbers in [0, 1): a small linear congruential generator. */
function randoms(seed: number) {
  let x = seed
  return () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648
}

const SIZES = [
  { kind: 's' as const, steps: 2, tokensOut: 800, toolMs: 1_000 },
  { kind: 'm' as const, steps: 5, tokensOut: 3_000, toolMs: 5_000 },
  { kind: 'l' as const, steps: 12, tokensOut: 9_000, toolMs: 20_000 },
]

/** `n` items, size by size in turn, each timed by `msOf`; a tenth are subagents'. */
function itemsOf(n: number, msOf: (item: Omit<ItemSample, 'ms'>) => number): ItemSample[] {
  const next = randoms(7)
  return Array.from({ length: n }, (_, i) => {
    const size = SIZES[i % 3]!
    const item = {
      ...size,
      model: 'claude-opus-5-5',
      isAgent: i % 10 === 9,
      ctxGrowth: 0,
      tokensOut: Math.round(size.tokensOut * (0.8 + 0.4 * next())),
      paceAtStart: 5_000 + 55_000 * next(),
    }
    return { ...item, ms: msOf(item) }
  })
}

/** Time that follows an item's requests and tokens, whatever the turn's pace. */
const byTokens = (n: number) => itemsOf(n, x => x.steps * 4_000 + x.tokensOut * 20 + x.toolMs)
/** Time that follows the turn's pace alone. */
const byPace = (n: number) => itemsOf(n, x => x.steps * 1.5 * x.paceAtStart)

test('items whose time follows their tokens favour the token model', () => {
  const { all, shouldSwitch } = compareTimeModels(byTokens(90))
  expect(all.n).toBe(75) // all but the first five of each size
  expect(all.tokens.error < 0.15).toBe(true)
  expect(all.tokens.error < all.rounds.error).toBe(true)
  expect(shouldSwitch).toBe(true)
})

test("items whose time follows the turn's pace favour today's model", () => {
  const { all, shouldSwitch } = compareTimeModels(byPace(90))
  expect(all.rounds.error < 1e-9).toBe(true)
  expect(all.tokens.error > 0.15).toBe(true)
  expect(shouldSwitch).toBe(false)
})

test('too few items never switch', () => {
  expect(compareTimeModels(byTokens(60)).shouldSwitch).toBe(false)
  expect(compareTimeModels([])).toEqual({ all: { name: 'all', n: 0, rounds: { error: NaN, coverage: NaN }, tokens: { error: NaN, coverage: NaN } }, groups: [], shouldSwitch: false })
})

test('the groups are the sizes, then main turns and subagents, without the empty ones', () => {
  expect(compareTimeModels(byTokens(90)).groups.map(g => g.name)).toEqual(['s', 'm', 'l', 'main turns', 'subagents'])
  expect(compareTimeModels(byTokens(90).filter(x => x.kind === 'm' && !x.isAgent)).groups.map(g => g.name)).toEqual(['m', 'main turns'])
})

test('an item is predicted only from those before it', () => {
  const item = (steps: number, ms: number): ItemSample => ({
    kind: 's',
    model: 'm',
    isAgent: false,
    ms,
    steps,
    tokensOut: 0,
    ctxGrowth: 0,
    toolMs: 0,
    paceAtStart: 10_000,
  })
  // Five that took 10 s a request, then one request that took 1000 s: their middle one, 30 s, is the guess by either model.
  const { all } = compareTimeModels([...[1, 2, 3, 4, 5].map(n => item(n, n * 10_000)), item(1, 1_000_000)])
  const off = Math.log(1_000_000 / 30_000)
  expect(all.n).toBe(1)
  expect(Math.abs(all.rounds.error - off) < 1e-9).toBe(true)
  expect(Math.abs(all.tokens.error - off) < 1e-9).toBe(true)
  expect(all.rounds.coverage).toBe(0)
})

test('an item that cannot be right is left out, not let spoil the rest', () => {
  const items = byTokens(90)
  const spoiled = items.flatMap((x, i) => (i % 8 === 0 ? [x, { ...x, toolMs: x.ms * 3 }] : [x]))
  expect(compareTimeModels(spoiled)).toEqual(compareTimeModels(items))
})
