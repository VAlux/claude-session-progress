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

/** A subagent's name as its rows and its own band's head show it: its description, else its type, cut to `MAX_NAME`. */
export const agentName = (run: AgentRun) => cut(run.description ?? run.type ?? 'subagent', MAX_NAME)

const stateOf = (run: AgentRun): AgentState => (run.finishedAt === null ? 'running' : run.reason === 'answer' ? 'answer' : run.reason === 'aborted' ? 'aborted' : 'error')

/**
 * A subagent's steps, as its own band lists them: its task list, else (with the countdown on) the items it reported.
 */
export function agentList(run: AgentRun, eta: boolean): { list: Task[]; unit: 'items' | 'tasks' } {
  const work = eta ? (run.eta?.work ?? null) : null
  return work !== null && run.tasks.length === 0 ? { list: workTasks(work), unit: 'items' } : { list: run.tasks, unit: 'tasks' }
}

/**
 * The steps of `list` that fit `room` rows, keeping the step in progress in view: from just before the first unfinished one, or the
 * last ones when all are done. Cut off on both sides, it gives up a row, so its two counts take no more rows than one would.
 */
export function stepWindow(list: readonly Task[], room: number): { start: number; count: number; above: number; below: number } {
  if (list.length === 0 || room <= 0) return { start: 0, count: 0, above: 0, below: 0 }
  const open = list.findIndex(task => task.status !== 'completed')
  const firstOpen = open === -1 ? list.length : open
  let start = Math.max(0, Math.min(firstOpen - 1, list.length - room))
  let count = Math.min(room, list.length)
  if (start > 0 && start + count < list.length && count > 1) {
    count -= 1
    if (firstOpen >= start + count) start = firstOpen - count + 1
  }
  return { start, count, above: start, below: list.length - start - count }
}

/**
 * A subagent's row: its name (and type, full width); how far its task list or reported items have got, with a mini bar; then its
 * countdown while it runs and has one, else its calls and time. Narrow, it keeps the name and the countdown or time alone.
 */
export function agentLine(run: AgentRun, o: { now: number; eta: boolean; narrow: boolean }): AgentLine {
  const state = stateOf(run)
  const isRunning = state === 'running'
  const groups: AgentPart[][] = [[part(agentName(run), 'name')]]
  if (!o.narrow && run.description !== null && run.type !== null) groups.push([part(run.type, 'meta')])

  const { list, unit } = agentList(run, o.eta)
  if (!o.narrow && list.length > 0) {
    const done = list.filter(task => task.status === 'completed').length
    // The bar shows the count beside it, so the two never disagree; an answer is the whole of it, as the subagent's own band fills.
    const fill = state === 'answer' ? 1 : done / list.length
    const progress = [part(`${done}/${list.length}`, 'value'), part(` ${unit}`, 'unit')]
    const on = filledCells(fill, MINI_CELLS)
    progress.push(part(' ', 'unit'))
    if (on > 0) progress.push(part('▰'.repeat(on), 'barOn'))
    if (on < MINI_CELLS) progress.push(part('▱'.repeat(MINI_CELLS - on), 'barOff'))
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
 * ones still do not fit, the last of them fold into another. The run `keep` names (the one whose steps are open) is always shown: the
 * others fold into the rows it leaves.
 */
export function foldAgents(
  runs: readonly AgentRun[],
  room: number,
  keep: string | null = null,
): { shown: AgentRun[]; doneFolded: number; moreFolded: number } {
  if (room <= 0) return { shown: [], doneFolded: 0, moreFolded: 0 }
  const kept = keep === null ? undefined : runs.find(run => run.id === keep)
  if (kept !== undefined) {
    const rest = foldAgents(
      runs.filter(run => run !== kept),
      room - 1,
    )
    const order = [...runs].sort((a, b) => a.startedAt - b.startedAt)
    return { ...rest, shown: order.filter(run => run === kept || rest.shown.includes(run)) }
  }
  const ordered = [...runs].sort((a, b) => a.startedAt - b.startedAt)
  if (ordered.length <= room) return { shown: ordered, doneFolded: 0, moreFolded: 0 }
  const running = ordered.filter(run => run.finishedAt === null)
  const doneFolded = ordered.length - running.length
  const slots = doneFolded > 0 ? room - 1 : room
  if (running.length <= slots) return { shown: running, doneFolded, moreFolded: 0 }
  const fits = Math.max(0, slots - 1)
  return { shown: running.slice(0, fits), doneFolded, moreFolded: running.length - fits }
}
