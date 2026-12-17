// The rows a band draws under its bar while Claude waits on subagents: one per subagent, and the counts of those that do not fit.

import type { AgentRun, Task } from '../types'
import { duration, etaValue, plural } from './frames'
import { workTasks } from './report'

/** A subagent's row state: still running, or how it ended. */
export type AgentState = 'running' | 'answer' | 'aborted' | 'error'

/** A subagent's row: its state for the mark, its text, and what it is doing now (dim, cut first). */
export type AgentLine = { key: string; state: AgentState; text: string; activity: string | null }

/** The cells a subagent's name takes at most, so its countdown stays on the row. */
export const MAX_NAME = 32

const MINI_CELLS = 6

/** The share of a task list done, a task in progress counting half; null for an empty list. */
export function planProgress(list: readonly Task[]): number | null {
  if (list.length === 0) return null
  const done = list.filter(t => t.status === 'completed').length
  const active = list.filter(t => t.status === 'in_progress').length
  return (done + active * 0.5) / list.length
}

/** A small text bar of `cells` cells: `▰▰▰▱▱▱` at a half. */
export function miniBar(fill: number, cells = MINI_CELLS): string {
  const on = Math.max(0, Math.min(cells, Math.round(fill * cells)))
  return '▰'.repeat(on) + '▱'.repeat(cells - on)
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const stateOf = (run: AgentRun): AgentState => (run.finishedAt === null ? 'running' : run.reason === 'answer' ? 'answer' : run.reason === 'aborted' ? 'aborted' : 'error')

/**
 * A subagent's row: its name (and type, full width); how far its task list or reported items have got, with a mini bar; then its
 * countdown while it runs and has one, else its calls and time. Narrow, it keeps the name and the countdown or time alone.
 */
export function agentLine(run: AgentRun, o: { now: number; eta: boolean; narrow: boolean }): AgentLine {
  const state = stateOf(run)
  const isRunning = state === 'running'
  const parts: string[] = [cut(run.description ?? run.type ?? 'subagent', MAX_NAME)]
  if (!o.narrow && run.description !== null && run.type !== null) parts.push(run.type)

  const work = o.eta ? (run.eta?.work ?? null) : null
  const usesWork = work !== null && run.tasks.length === 0
  const list = usesWork ? workTasks(work) : run.tasks
  if (!o.narrow && list.length > 0) {
    const done = list.filter(task => task.status === 'completed').length
    // An answer is the whole of it, as the subagent's own band fills: a countdown's fill stops short of the end.
    const fill = state === 'answer' ? 1 : o.eta ? (run.eta?.fill ?? null) : planProgress(list)
    parts.push(`${done}/${list.length} ${usesWork ? 'items' : 'tasks'}${fill === null ? '' : ` ${miniBar(fill)}`}`)
  }

  const left = o.eta && isRunning ? (run.eta?.last ?? null) : null
  const calls = o.narrow ? [] : [plural(run.toolCalls, 'call')]
  if (left !== null) parts.push(`${etaValue(left.ms)} left`)
  else if (isRunning) parts.push(...calls, duration(o.now - run.startedAt))
  else parts.push(...calls, `took ${duration(run.durationMs ?? (run.finishedAt ?? o.now) - run.startedAt)}`)

  const activity = isRunning && !o.narrow ? (run.running[run.running.length - 1]?.label ?? run.lastActivity) : null
  return { key: run.id, state, text: parts.join(' · '), activity }
}

/**
 * The runs that fit `room` rows, in dispatch order. When they do not all fit, the finished ones fold into one count; when the running
 * ones still do not fit, the last of them fold into another.
 */
export function foldAgents(runs: readonly AgentRun[], room: number): { shown: AgentRun[]; doneFolded: number; moreFolded: number } {
  if (room <= 0) return { shown: [], doneFolded: 0, moreFolded: 0 }
  const ordered = [...runs].sort((a, b) => a.startedAt - b.startedAt)
  if (ordered.length <= room) return { shown: ordered, doneFolded: 0, moreFolded: 0 }
  const running = ordered.filter(run => run.finishedAt === null)
  const doneFolded = ordered.length - running.length
  const slots = doneFolded > 0 ? room - 1 : room
  if (running.length <= slots) return { shown: running, doneFolded, moreFolded: 0 }
  const keep = Math.max(0, slots - 1)
  return { shown: running.slice(0, keep), doneFolded, moreFolded: running.length - keep }
}
