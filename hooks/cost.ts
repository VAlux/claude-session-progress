// What the work left will cost: the countdown's time as rounds (model requests), and what each round reads, adds and writes, at list prices.

import type { Detail, Dollars, EtaTurn, RoundSample, Spread, StepRecord, Task } from '../types'
import { PRIOR_WEIGHT, paceOf, roundTimes } from './eta'
import { priceOf, type Price } from './frames'

/** What a round writes, and how much longer it leaves the prompt, in tokens: means, since a bill is a sum and a few long rounds carry much of it. */
export type TokenPrior = { out: number; growth: number }

/** A loop's rounds in tokens: what each writes and adds, and the prompt the next one reads again. */
export type TokenPace = TokenPrior & { context: number }

/** A round's tokens before any are learned. */
export const TOKEN_SEEDS: TokenPrior = { out: 1000, growth: 2500 }
/** The fewest stored rounds that take the seeds' place. */
const PRIOR_MIN_ROUNDS = 10

const sum = (xs: readonly number[]) => xs.reduce((total, x) => total + x, 0)
const mean = (xs: readonly number[], none: number) => (xs.length === 0 ? none : sum(xs) / xs.length)

/** What past rounds of a loop's own kind (a main turn's, or a subagent's) say one takes: its own model's, else any model's, else the seeds. */
export function priorOf(samples: readonly RoundSample[], model: string | null, isAgent: boolean): TokenPrior {
  const kind = samples.filter(s => s.isAgent === isAgent)
  const same = kind.filter(s => s.model === model)
  const rounds = same.length >= PRIOR_MIN_ROUNDS ? same : kind
  if (rounds.length < PRIOR_MIN_ROUNDS) return TOKEN_SEEDS
  return {
    out: mean(rounds.map(s => s.out), TOKEN_SEEDS.out),
    growth: mean(rounds.flatMap(s => (s.growth === null ? [] : [s.growth])), TOKEN_SEEDS.growth),
  }
}

/** Values' mean, with the prior's counted as `PRIOR_WEIGHT` more of them. */
const blend = (values: readonly number[], prior: number) => (sum(values) + PRIOR_WEIGHT * prior) / (values.length + PRIOR_WEIGHT)

/** A loop's rounds in tokens, from its requests so far and the prior; null before any that says what it used. A prompt that shrank (a compaction) is no growth. */
export function tokenPace(steps: readonly StepRecord[], prior: TokenPrior): TokenPace | null {
  const used = steps.filter(s => s.tokensIn > 0 || s.tokensOut > 0)
  const last = used[used.length - 1]
  if (last === undefined) return null
  const growth = used.slice(1).flatMap((s, i) => (s.tokensIn >= used[i]!.tokensIn ? [s.tokensIn - used[i]!.tokensIn] : []))
  return { context: last.tokensIn, growth: blend(growth, prior.growth), out: blend(used.map(s => s.tokensOut), prior.out) }
}

/**
 * A loop's mean round, in milliseconds; before any has completed, its first request's own time. The mean, where the countdown's pace is the
 * median: rounds are priced at their mean tokens, and the median's smaller time would count the long ones twice.
 */
export function meanRoundMs(detail: Detail, runs: readonly string[]): number | null {
  const times = roundTimes(detail.stepLog, detail.calls, new Set(runs))
  return times.length > 0 ? mean(times, 0) : paceOf(detail, runs)
}

/** The rounds in the time left: none in a timed command's own time but the one that starts it, and never under the closing one. */
export const roundsLeft = (ms: number, measuredMs: number, measuredRuns: number, roundMs: number) =>
  Math.max(1, Math.max(0, ms - measuredMs) / roundMs + measuredRuns)

/** What `n` more rounds cost: each reads the prompt again from the cache, writes what it adds to the cache (at 1.25x input), and answers. */
export function costOfRounds(n: number, pace: TokenPace, price: Price): number {
  const first = pace.context * price.cacheRead + pace.growth * price.input * 1.25 + pace.out * price.output
  // Each round after the first reads one more round's growth.
  const reread = pace.growth * price.cacheRead * Math.max(0, (n * (n - 1)) / 2)
  return (n * first + reread) / 1_000_000
}

/** What a loop's time left will cost; null with no round to go by, or for a model the price table does not know. */
export function costLeft(x: {
  spread: Spread
  measuredMs: number
  measuredRuns: number
  detail: Detail
  runs: readonly string[]
  model: string | null
  prior: TokenPrior
}): Dollars | null {
  const price = priceOf(x.model)
  const pace = tokenPace(x.detail.stepLog, x.prior)
  const roundMs = meanRoundMs(x.detail, x.runs)
  if (price === null || pace === null || roundMs === null || !(roundMs > 0)) return null
  const at = (ms: number) => costOfRounds(roundsLeft(ms, x.measuredMs, x.measuredRuns, roundMs), pace, price)
  return { usd: at(x.spread.ms), lowUsd: at(x.spread.lowMs), highUsd: at(x.spread.highMs) }
}

/** Several loops' costs left in all: unlike their times, which overlap, they add up. Null while one of them has none. */
export function sumLeft(parts: readonly (Dollars | null)[]): Dollars | null {
  let total: Dollars = { usd: 0, lowUsd: 0, highUsd: 0 }
  for (const part of parts) {
    if (part === null) return null
    total = { usd: total.usd + part.usd, lowUsd: total.lowUsd + part.lowUsd, highUsd: total.highUsd + part.highUsd }
  }
  return total
}

/** What a loop costs in all: what it has spent, and what is left. */
export const totalCost = (spentUsd: number, left: Dollars): Dollars => ({
  usd: spentUsd + left.usd,
  lowUsd: spentUsd + left.lowUsd,
  highUsd: spentUsd + left.highUsd,
})

/**
 * What a forecast rests on besides the time: a loop's finished rounds and those of the subagents it waits on, and the items or tasks listed.
 * The forecast is worked out again only when this changes. The countdown moves each second, and an item that overruns stretches it: read
 * as rounds each time, that would show dollars nobody is spending.
 */
export function forecastKey(eta: EtaTurn, tasks: readonly Task[] | null, rounds: number, waited: readonly { id: string; steps: number }[]): string {
  const items = eta.work?.items.map(item => item.do) ?? null
  return JSON.stringify([rounds, items, tasks?.map(task => [task.id, task.subject, task.status]) ?? null, waited.map(run => [run.id, run.steps])])
}

/**
 * A loop's countdown after one more look, with its forecast: kept while its key holds, worked out again when not, gone with the countdown.
 * With a round under way it stands as it is: Claude Code runs a round's calls, a report among them, before the round is over, when it is
 * counted neither in what is spent nor in what is left.
 */
export function withForecast(eta: EtaTurn, x: { key: string; spentUsd: number; left: () => Dollars | null; isUnderway?: boolean }): EtaTurn {
  if (eta.last === null) return { ...eta, cost: null }
  if (x.isUnderway === true) return { ...eta, cost: eta.cost ?? null }
  if (eta.cost?.key === x.key) return eta
  const left = x.left()
  if (left === null) return { ...eta, cost: null }
  const total = totalCost(x.spentUsd, left)
  const { replanned } = eta
  return {
    ...eta,
    cost: { key: x.key, left, total },
    firstCost: eta.firstCost ?? total,
    ...(replanned !== undefined && replanned.costUsd === undefined ? { replanned: { ...replanned, costUsd: total.usd } } : {}),
  }
}
