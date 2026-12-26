export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type Task = { id: string; subject: string; activeForm?: string; status: TaskStatus }

/** The kinds of work whose times the countdown learns, in round-equivalents: Claude's item sizes, and a task list's tasks. */
export type SampleKind = 's' | 'm' | 'l' | 'task'

/** A time in milliseconds with its likely range. */
export type Spread = { ms: number; lowMs: number; highMs: number }

/** A cost in USD at list prices with its likely range. */
export type Dollars = { usd: number; lowUsd: number; highUsd: number }

/** One model request's tokens: what it wrote, and how much longer its prompt was than the one before's; null for a loop's first, or after a compaction. */
export type RoundSample = { model: string; isAgent: boolean; out: number; growth: number | null }

/**
 * A finished item as the store keeps it, for judging a token-based time model: its time, its requests and their output, how much longer it
 * left the prompt, its tools' time, and the pace (the median round) when it began.
 */
export type ItemSample = {
  kind: SampleKind
  model: string
  isAgent: boolean
  ms: number
  steps: number
  tokensOut: number
  ctxGrowth: number
  toolMs: number
  paceAtStart: number
}

/** When a finished item was in progress. */
export type ItemSpan = { kind: SampleKind; since: number; until: number }

/**
 * Samples a loop gathered and has not yet written: round-equivalents by kind, milliseconds by command key, when its finished items were in
 * progress, and, worked out from those as the loop ends, what its items and rounds spent (all three absent when there are none, and on a
 * turn kept from before they existed).
 */
export type EtaPending = {
  sizes: Partial<Record<SampleKind, number[]>>
  commands: Record<string, number[]>
  spans?: ItemSpan[]
  items?: ItemSample[]
  rounds?: RoundSample[]
}

/** One item of a `progress` report: sized, or named by the command that running is the item. */
export type WorkItem = { do: string; size?: 's' | 'm' | 'l'; run?: string }

/** A loop's Progress list: what is left in order, the item in progress first; what finished; and since when the top item has been on top. */
export type Work = { items: WorkItem[]; finished: string[]; topSince: number }

/** How a report or a task list changed the plan, beyond finishing items: how many it added, and how many it dropped unfinished. */
export type PlanChange = { added: number; dropped: number }

/** The first forecast of what a turn costs in all, against what it cost, and how much of that its subagents spent, in USD. */
export type CostVerdict = Dollars & { tookUsd: number; agentsUsd: number }

/** A turn's first estimate against what followed, as its summary shows it. */
export type SummaryEta = {
  atMs: number
  estimatedMs: number
  lowMs: number
  highMs: number
  tookMs: number
  source?: 'progress' | 'tasks' | 'plan'
  items?: number
  replanned?: Replanned
  /** How long the turn had run when a plan was approved, which started the estimate over: the times above count from there. Absent without one. */
  plannedMs?: number
  /** The same for its cost. Absent with no forecast, and on a summary kept from before it existed. */
  cost?: CostVerdict
}

/** The plan changes taken after the first estimate: how many, the items they added and dropped in all, and the estimate the last one led to, `atMs` into the loop. */
export type Replanned = Spread & {
  atMs: number
  count: number
  added: number
  dropped: number
  /** What the turn was then forecast to cost in all, in USD. Absent with no forecast, and on a turn kept from before it existed. */
  costUsd?: number
}

/** The bar put back on the share done, were the estimate right: from where to where, when, and the plan change that caused it, if one did. */
export type Rebase = { at: number; from: number; to: number; change: PlanChange | null }

/** One loop's countdown, the main turn's or a subagent run's, kept whole so every band draws the same fill. */
export type EtaTurn = {
  /** When the loop started, or when its plan was approved, which starts the countdown over. */
  startedAt: number
  work: Work | null
  /** The command keys of every `run` item reported this turn, so a finished one's long round stays out of the pace. */
  runs: string[]
  /** When each task came into progress, and the ones already learned: both keyed by each task's id and text (its `taskKey`). */
  since: Record<string, number>
  counted: string[]
  /** The estimate as last worked out, and each listed item's own: the time left on the one in progress, the median of the rest. */
  last: Spread | null
  items: { key: string; ms: number }[]
  /**
   * The first estimate, for the summary and the log: when it came, what it said, what it rested on, and what it said before
   * calibration (`raw`, absent on a turn kept from before it existed), and how many items or tasks it was for (`items`, likewise).
   * `plan` only on a turn kept from when plan files were read.
   */
  first: (Spread & { atMs: number; source: 'progress' | 'tasks' | 'plan'; raw?: Spread; items?: number }) | null
  fill: number | null
  lastTickAt: number
  /** The loop's round count at its last report, for the stale rule. */
  lastReportRound: number
  /** Round-equivalents of the items finished so far, as they went and as estimated: what *c* is made of. */
  actual: number
  estimated: number
  /** The value the label last showed, and until when its `↑` shows. */
  shownMs: number | null
  upUntil: number | null
  pending: EtaPending
  /** The estimate as last worked out before calibration, for a main turn that waits on this loop. Absent on a turn kept from before it existed. */
  lastRaw?: Spread | null
  /** Whether a call already reminded Claude to report this turn. Absent on a turn kept from before it existed. */
  nudged?: boolean
  /** The `lastReportRound` of the report a call last reminded Claude may be out of date. Absent on a turn kept from before it existed. */
  remindedRound?: number
  /** A plan change the next look with an estimate puts the bar right for. Absent when there is none, and on a turn kept from before it existed. */
  replan?: PlanChange
  /** The bar's last jump back onto the share done. Absent before the first, and on a turn kept from before it existed. */
  rebase?: Rebase
  /** The plan changes since the first estimate, for the summary. Absent before the first, and on a turn kept from before it existed. */
  replanned?: Replanned
  /**
   * Set when a plan's approval started the countdown over: the round count from which a task list is estimated again, once the round that
   * may rewrite it is over, and the calls made until then. Absent before one, and on a turn kept from before it existed.
   */
  restart?: { round: number; calls: number }
  /** When the last request whose round was sampled started, so a subagent resumed after it answered samples only its later ones. Absent before any was. */
  sampledUntil?: number
  /**
   * What the work left will cost, and the loop in all, worked out when `key` (the loop's rounds and what it listed) last changed, not each
   * second as `last` is. Null with no countdown or no price; absent before the first look, and on a turn kept from before it existed.
   */
  cost?: { key: string; left: Dollars; total: Dollars } | null
  /** The first forecast of what the turn costs in all, for the summary and the log. Absent before it, and on a turn kept from before it existed. */
  firstCost?: Dollars
}

/** One tool call as a band's details list it; `agentId` marks a subagent's. */
export type CallRecord = {
  id: string
  tool: string
  label: string
  /** A Bash call's command key (a hash of its normalized text). Absent on other tools and on a record kept from before it existed. */
  command?: string
  agentId?: string
  startedAt: number
  durationMs: number | null
  status: 'running' | 'ok' | 'error'
  /** The first line of why it failed. */
  error?: string
}

/** Lines a file's writes added and removed; null where the change could not be measured (a notebook cell). */
export type FileChange = { path: string; added: number | null; removed: number | null }

/**
 * One model request of a turn: what it asked to run and what it cost. `model` is the one that answered, absent when it said no usage; that
 * and `startedAt` are absent on a record kept from before they existed.
 */
export type StepRecord = {
  index: number
  startedAt?: number
  durationMs: number
  tools: string[]
  tokensIn: number
  tokensOut: number
  stopReason: string | null
  model?: string
}

/** What a band's stats open onto: the calls, files, reads, steps and subagents of one turn or one subagent's run. */
export type Detail = {
  calls: CallRecord[]
  files: FileChange[]
  reads: string[]
  stepLog: StepRecord[]
  agentIds: string[]
  /** Per shell command that changed files it does not name, what it was (`git merge`, `python3`). Absent on a turn kept from before it existed. */
  shellEdits?: string[]
}

/** Which stat's details the band lists under its stats row. */
export type StatKind = 'tools' | 'subagents' | 'files' | 'reads' | 'steps' | 'tokens' | 'errors' | 'tasks'

export type Live = {
  turnId: string
  startedAt: number
  isLong: boolean
  steps: number
  toolCalls: number
  subagentToolCalls: number
  subagents: number
  errors: number
  byTool: Record<string, number>
  /** `isAgent` marks an Agent call, absent on one kept from before it existed. */
  running: { id: string; label: string; isAgent?: boolean }[]
  lastActivity: string | null
  tokensIn: number
  tokensCached: number
  /** Absent on a turn kept from before it existed. */
  tokensCacheWrite?: number
  tokensOut: number
  /** Estimated USD at list prices. Absent on a turn kept from before it existed. */
  cost?: number
  /** The part of `cost` its subagents spent. Absent before they spent any, and on a turn kept from before it existed. */
  agentCost?: number
  model: string | null
  /** Absent on a turn kept from before it existed. */
  detail?: Detail
}

export type Summary = {
  reason: 'answer' | 'aborted' | 'refusal' | 'error'
  /** When the turn started, which tells its subagents from earlier turns'. Absent on a summary kept from before it existed. */
  startedAt?: number
  durationMs: number
  steps: number
  toolCalls: number
  subagentToolCalls: number
  subagents: number
  errors: number
  topTools: [string, number][]
  files: number
  tasksDone: number
  tasksTotal: number
  /** No longer written: what a plan file's steps were called, and its name, on a summary kept from when plan files were read. */
  stepsUnit?: 'tasks' | 'steps'
  stepsSource?: string | null
  tokensIn: number
  tokensCached: number
  tokensCacheWrite?: number
  tokensOut: number
  /** Estimated USD at list prices. */
  cost?: number
  model: string | null
  /** The finished turn's details, which its stats still open onto. */
  detail?: Detail
  /** Where the bar's fill got to, with the countdown on. */
  fill?: number
  /**
   * The first estimate against what followed, for a turn that answered with nothing left running; with what the first estimate rested on and
   * how many items it was for, and the plan changes since. Those three are absent on a summary kept from before them, and `replanned` without any.
   */
  eta?: SummaryEta
}

/**
 * One subagent's run as the band saw it: what its transcript's band draws.
 * `dispatchedByMain` marks an agent the main loop's Agent call started, the ones a finished main turn waits for.
 */
export type AgentRun = {
  id: string
  description: string | null
  type: string | null
  parentId: string | null
  dispatchedByMain: boolean
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
  reason: Summary['reason'] | null
  steps: number
  toolCalls: number
  errors: number
  running: { id: string; label: string }[]
  lastActivity: string | null
  tokensIn: number
  tokensOut: number
  /** Estimated USD at list prices. Absent on a run kept from before it existed. */
  cost?: number
  /** The model its last request ran on. Absent before its first, and on a run kept from before it existed. */
  model?: string | null
  /** Absent on a run kept from before it existed. */
  detail?: Detail
  /** Its own TodoWrite / TaskCreate list, which never replaces the main one. */
  tasks: Task[]
  /** Its countdown, with the countdown on. Absent on a run kept from before it existed. */
  eta?: EtaTurn
  /**
   * Set while its turn has answered but the engine holds it on background work it owns (a shell, say): when that turn ended and
   * how long it took, for its end once the engine lets it go. It is still running meanwhile; a new turn of it clears this.
   */
  held?: { at: number; durationMs: number }
}

export type Totals = { turns: number; longTurns: number; totalMs: number; toolCalls: number; tokensIn: number; tokensOut: number; cost?: number }

declare module 'claude-code' {
  /** The mod's own tool, as the model calls it: Claude's report of the work left. Its input is read leniently, so it stays loose here. */
  interface McpToolInputs {
    'mcp__session-progress__progress': { left?: unknown; done?: unknown }
  }

  interface PluginState {
    'session-progress': {
      live: Live | null
      summary: Summary | null
      tasks: Task[]
      totals: Totals
      tick: number
      agents: AgentRun[]
      /** The stat whose details are open under the stats row, in every band, until pressed again. */
      openStat: StatKind | null
      /** The open stat lists everything, not its latest few: set by pressing its `+N earlier` row. */
      showAll: boolean
      /** The counts a narrow band folds are open on a row of their own: set by pressing its `⋯ N more` button. */
      showFolded: boolean
      /** The step list shows every step, not the few around the one in progress: set by pressing its `+N done` or `+N more` row. */
      showAllSteps: boolean
      /** The subagent whose steps are open under its row while Claude waits on subagents: set by pressing its row, cleared by pressing it again. */
      openAgent: string | null
      /** The main turn's countdown: made at `turn.start`, kept past its end while it waits on subagents. */
      eta: EtaTurn | null
      /**
       * When the wait on background subagents began: the start of the main turn that ended with them still running.
       * Kept through Claude's later turns until none of the main loop's subagents runs, so the count spans them all.
       */
      waitSince: number | null
    }
  }
}
