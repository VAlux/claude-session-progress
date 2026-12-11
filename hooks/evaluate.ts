// Whether a token-based time model would predict items better than today's, on the items the store keeps. Read by scripts/compare-time-models.mts, not by the mod.

import type { ItemSample } from '../types'
import { COVERAGE } from './calibrate'
import { byNumber, quantile } from './eta'

/** How far off a model's guesses were (the median of |ln(guess ÷ took)|), and the share of items its 20th to 80th percentile held. */
export type Score = { error: number; coverage: number }

/** Two models on the same items: today's, by rounds and pace, and one by requests and tokens. */
export type Comparison = { name: string; n: number; rounds: Score; tokens: Score }

/** The fewest earlier items of its size an item is guessed from. */
const MIN_EARLIER = 5
/** The fewest earlier items of its own model the token model is fitted to; with fewer, every model's. */
const MIN_FIT = 20
/** What the token model must show for a switch: this many items, an error this share of today's, and a coverage this little further off. */
const SWITCH = { items: 50, error: 0.85, coverage: 0.05 }

type Guess = { low: number; mid: number; high: number }
type Guessed = { item: ItemSample; rounds: Guess; tokens: Guess }

function guessFrom(values: readonly number[], scale = 1): Guess {
  const sorted = [...values].sort(byNumber)
  return { low: quantile(sorted, 0.2) * scale, mid: quantile(sorted, 0.5) * scale, high: quantile(sorted, 0.8) * scale }
}

/** The time of a request and of a token written that fit the items best, their tools' time aside, by least squares; no negative one. */
function fit(items: readonly ItemSample[]): { perStep: number; perToken: number } {
  let ss = 0
  let st = 0
  let tt = 0
  let sy = 0
  let ty = 0
  for (const x of items) {
    const y = x.ms - x.toolMs
    ss += x.steps * x.steps
    st += x.steps * x.tokensOut
    tt += x.tokensOut * x.tokensOut
    sy += x.steps * y
    ty += x.tokensOut * y
  }
  const det = ss * tt - st * st
  const perStep = (sy * tt - ty * st) / det
  const perToken = (ty * ss - sy * st) / det
  // Too alike to tell apart, or one fitted below nothing: the requests alone.
  if (!(det > 1e-9 * ss * tt) || perStep < 0 || perToken < 0) return { perStep: sy / ss, perToken: 0 }
  return { perStep, perToken }
}

/** Each item guessed by both models, from the items before it alone: what it used itself, nobody knew in advance. */
function guessed(items: readonly ItemSample[]): Guessed[] {
  return items.flatMap((item, i) => {
    const before = items.slice(0, i)
    const same = before.filter(x => x.kind === item.kind)
    if (same.length < MIN_EARLIER) return []
    const own = before.filter(x => x.model === item.model)
    const { perStep, perToken } = fit(own.length >= MIN_FIT ? own : before)
    return [
      {
        item,
        rounds: guessFrom(same.map(x => x.ms / x.paceAtStart), item.paceAtStart),
        tokens: guessFrom(same.map(x => x.steps * perStep + x.tokensOut * perToken + x.toolMs)),
      },
    ]
  })
}

function score(pairs: readonly { took: number; guess: Guess }[]): Score {
  const errors = pairs.map(({ took, guess }) => Math.abs(Math.log(guess.mid / took))).sort(byNumber)
  const held = pairs.filter(({ took, guess }) => took >= guess.low && took <= guess.high).length
  return { error: quantile(errors, 0.5), coverage: held / pairs.length }
}

const compared = (name: string, list: readonly Guessed[]): Comparison => ({
  name,
  n: list.length,
  rounds: score(list.map(g => ({ took: g.item.ms, guess: g.rounds }))),
  tokens: score(list.map(g => ({ took: g.item.ms, guess: g.tokens }))),
})

/** Both models on the stored items, in the order they finished: on all of them, by size, and by main turns and subagents; and whether the token model has earned a switch. */
export function compareTimeModels(items: readonly ItemSample[]): { all: Comparison; groups: Comparison[]; shouldSwitch: boolean } {
  // Tools cannot have run for longer than their item did: such an item is a mistake, and would throw the fit off.
  const list = guessed(items.filter(x => x.ms > 0 && x.paceAtStart > 0 && x.steps > 0 && x.toolMs <= x.ms))
  const all = compared('all', list)
  const groups = [
    ...(['s', 'm', 'l', 'task'] as const).map(kind => compared(kind, list.filter(g => g.item.kind === kind))),
    compared('main turns', list.filter(g => !g.item.isAgent)),
    compared('subagents', list.filter(g => g.item.isAgent)),
  ].filter(g => g.n > 0)
  const off = (s: Score) => Math.abs(s.coverage - COVERAGE)
  const shouldSwitch = all.n >= SWITCH.items && all.tokens.error <= SWITCH.error * all.rounds.error && off(all.tokens) <= off(all.rounds) + SWITCH.coverage
  return { all, groups, shouldSwitch }
}
