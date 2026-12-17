// The rows a band draws under its bar while Claude waits on subagents: one per subagent, and the counts of those that do not fit.

import type { AgentRun, Task } from '../types'
import { duration, etaValue, isGrowing } from './frames'
import { workTasks } from './report'

/** A subagent's row state: still running, or how it ended. */
export type AgentState = 'running' | 'answer' | 'aborted' | 'error'

/**
 * How a part of a row is drawn, after the band's stats: a name strong while it runs; a count's number bright and its unit dim; the
 * mini bar's filled cells in the state's color and its empty ones dim; the countdown in the accent, amber with `↑` while it has just
 * grown; the type and the separators dim.
 */
export type AgentTone = 'name' | 'meta' | 'value' | 'unit' | 'barOn' | 'barOff' | 'eta' | 'up'

export type AgentPart = { text: string; tone: AgentTone }

/** A subagent's row: its state for the mark, its parts (and their text joined), and what it is doing now (dim, cut first). */
export type AgentLine = { key: string; state: AgentState; text: string; parts: AgentPart[]; activity: string | null }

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
  const on = filledCells(fill, cells)
  return '▰'.repeat(on) + '▱'.repeat(cells - on)
}

const filledCells = (fill: number, cells: number) => Math.max(0, Math.min(cells, Math.round(fill * cells)))

const part = (text: string, tone: AgentTone): AgentPart => ({ text, tone })

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const stateOf = (run: AgentRun): AgentState => (run.finishedAt === null ? 'running' : run.reason === 'answer' ? 'answer' : run.reason === 'aborted' ? 'aborted' : 'error')

/**
 * A subagent's row: its name (and type, full width); how far its task list or reported items have got, with a mini bar; then its
 * countdown while it runs and has one, else its calls and time. Narrow, it keeps the name and the countdown or time alone.
 */
export function agentLine(run: AgentRun, o: { now: number; eta: boolean; narrow: boolean }): AgentLine {
  const state = stateOf(run)
  const isRunning = state === 'running'
  const groups: AgentPart[][] = [[part(cut(run.description ?? run.type ?? 'subagent', MAX_NAME), 'name')]]
  if (!o.narrow && run.description !== null && run.type !== null) groups.push([part(run.type, 'meta')])

  const work = o.eta ? (run.eta?.work ?? null) : null
  const usesWork = work !== null && run.tasks.length === 0
  const list = usesWork ? workTasks(work) : run.tasks
  if (!o.narrow && list.length > 0) {
    const done = list.filter(task => task.status === 'completed').length
    // An answer is the whole of it, as the subagent's own band fills: a countdown's fill stops short of the end.
    const fill = state === 'answer' ? 1 : o.eta ? (run.eta?.fill ?? null) : planProgress(list)
    const progress = [part(`${done}/${list.length}`, 'value'), part(` ${usesWork ? 'items' : 'tasks'}`, 'unit')]
    if (fill !== null) {
      const on = filledCells(fill, MINI_CELLS)
      progress.push(part(' ', 'unit'))
      if (on > 0) progress.push(part('▰'.repeat(on), 'barOn'))
      if (on < MINI_CELLS) progress.push(part('▱'.repeat(MINI_CELLS - on), 'barOff'))
    }
    groups.push(progress)
  }

  const left = o.eta && isRunning ? (run.eta?.last ?? null) : null
  const calls = o.narrow ? [] : [[part(String(run.toolCalls), 'value'), part(run.toolCalls === 1 ? ' call' : ' calls', 'unit')]]
  if (left !== null) {
    const isUp = isGrowing(run.eta?.upUntil, o.now)
    groups.push([isUp ? part(`${etaValue(left.ms)} left ↑`, 'up') : part(`${etaValue(left.ms)} left`, 'eta')])
  } else if (isRunning) groups.push(...calls, [part(duration(o.now - run.startedAt), 'value')])
  else groups.push(...calls, [part('took ', 'unit'), part(duration(run.durationMs ?? (run.finishedAt ?? o.now) - run.startedAt), 'value')])

  const parts = groups.flatMap((group, i) => (i === 0 ? group : [part(' · ', 'meta'), ...group]))
  const activity = isRunning && !o.narrow ? (run.running[run.running.length - 1]?.label ?? run.lastActivity) : null
  return { key: run.id, state, text: parts.map(p => p.text).join(''), parts, activity }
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
