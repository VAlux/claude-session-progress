// What a loop's rounds and finished items spent, as the store keeps it: the forecast's token pace, and the data a token-based time model is judged on.

import type { CallRecord, Detail, ItemSample, ItemSpan, RoundSample, StepRecord } from '../types'
import { paceOf } from './eta'

/** The requests that say what they used, which one with no usage does not. */
const usedSteps = (steps: readonly StepRecord[]) => steps.filter(s => s.tokensIn > 0 || s.tokensOut > 0)

/** A loop's own finished calls' time that started in a window, time they overlap counted once. */
function toolTime(calls: readonly CallRecord[], isIn: (at: number) => boolean): number {
  const spans = calls
    .filter(c => c.agentId === undefined && c.durationMs !== null && isIn(c.startedAt))
    .map(c => ({ from: c.startedAt, to: c.startedAt + (c.durationMs ?? 0) }))
    .sort((a, b) => a.from - b.from)
  let total = 0
  let end = Number.NEGATIVE_INFINITY
  for (const { from, to } of spans) {
    total += Math.max(0, to - Math.max(from, end))
    end = Math.max(end, to)
  }
  return total
}

/**
 * What an item in progress from `since` until `until` took: its requests and their tokens, its tools' time, and the pace before it, which
 * holds nothing of the item itself. Null with no request of its own, no pace before it, or no known model. For a loop that has ended: a
 * request's calls run as it streams, so one that reports an item done is on record only once it is over.
 */
export function itemSample(x: ItemSpan & { detail: Detail; runs: readonly string[]; model: string | null; isAgent: boolean }): ItemSample | null {
  const isIn = (at: number) => at > x.since && at < x.until
  const steps = x.detail.stepLog.filter(s => s.startedAt !== undefined && isIn(s.startedAt))
  const before = x.detail.stepLog.filter(s => s.startedAt !== undefined && s.startedAt <= x.since)
  const paceAtStart = paceOf({ ...x.detail, stepLog: before }, x.runs)
  if (x.model === null || steps.length === 0 || paceAtStart === null) return null
  const contextIn = (list: readonly StepRecord[]) => usedSteps(list).at(-1)?.tokensIn ?? 0
  return {
    kind: x.kind,
    model: x.model,
    isAgent: x.isAgent,
    ms: x.until - x.since,
    steps: steps.length,
    tokensOut: steps.reduce((sum, s) => sum + s.tokensOut, 0),
    ctxGrowth: Math.max(0, contextIn(steps) - contextIn(before)),
    toolMs: toolTime(x.detail.calls, isIn),
    paceAtStart,
  }
}

/** A loop's requests that started after `after`, as the store keeps rounds. */
export function roundSamples(detail: Detail, model: string | null, isAgent: boolean, after = Number.NEGATIVE_INFINITY): RoundSample[] {
  if (model === null) return []
  const used = usedSteps(detail.stepLog)
  return used.flatMap((s, i) => {
    if ((s.startedAt ?? Number.NEGATIVE_INFINITY) <= after) return []
    const previous = used[i - 1]
    const growth = previous === undefined || s.tokensIn < previous.tokensIn ? null : s.tokensIn - previous.tokensIn
    return [{ model, isAgent, out: s.tokensOut, growth }]
  })
}
