import { atom, read, update } from 'claude-code'
import type { Color, Elements, EngineInterface, Register, Timer } from 'claude-code'

import type { AgentRun, Detail, Dollars, EtaPending, EtaTurn, Live, PlanChange, Spread, StatKind, Summary, Task, TaskStatus, Totals } from '../types'
import { agentLine, agentList, agentName, foldAgents, planProgress, stepWindow } from './agents'
import {
  ICONS,
  changedFiles,
  detailLines,
  detailOf,
  editLines,
  emptyDetail,
  errorText,
  finishCall,
  withAgent,
  withCall,
  withFile,
  withRead,
  withShellEdits,
  withStep,
  type DetailLine,
  type DetailSource,
} from './details'
import {
  ACCENT,
  accuracyLine,
  costAccuracy,
  FORECAST_MIN_USD,
  DONE,
  FAIL,
  WARN,
  activityLabel,
  BAR_ROWS,
  barCells,
  barSegments,
  capitalize,
  CHANGE_MS,
  changeSpan,
  countdownLabel,
  etaValue,
  hex,
  isGrowing,
  MUTED,
  pctLabel,
  planNote,
  duration,
  glyphCells,
  plural,
  shortToolName,
  breathCells,
  pingCells,
  pingSvg,
  COMET_CELLS,
  spinnerCells,
  spinnerSvg,
  stepCost,
  tokens,
  TRACK_CSS,
  usd,
  usdAbout,
  usdRange,
  type LabelNote,
  type Palette,
} from './frames'
import { GLYPH_ICONS, iconColor, iconSvg, type IconName } from './icons'
import {
  closingAt,
  combine,
  commandKey,
  correction,
  emptyPending,
  estimate,
  EXIT_PLAN_TOOL,
  freshEta,
  learnCommand,
  learnItem,
  learnOpenTop,
  learnTasks,
  paceOf,
  restarted,
  runningSince,
  taskChange,
  tickEta,
  UP_MS,
  withReplan,
  type EtaInput,
} from './eta'
import { calibrated } from './calibrate'
import { costLeft, forecastKey, priorOf, sumLeft, withForecast } from './cost'
import { flushHistory, loadHistory, logRowOf, seeded, type History, type LogRow, type Store } from './history'
import { itemSample, roundSamples } from './samples'
import { PROGRESS_SPEC, PROGRESS_TOOL, applyReport, etaLine, nudgeLine, parseReport, planApprovedLine, planChange, staleLine, workTasks } from './report'
import { shellWrites } from './shell'

const live = atom({ plugin: 'session-progress', key: 'live' } as const, null)
const summary = atom({ plugin: 'session-progress', key: 'summary' } as const, null)
const tasks = atom({ plugin: 'session-progress', key: 'tasks' } as const, [])
const totals = atom({ plugin: 'session-progress', key: 'totals' } as const, {
  turns: 0,
  longTurns: 0,
  totalMs: 0,
  toolCalls: 0,
  tokensIn: 0,
  tokensOut: 0,
})
const tick = atom({ plugin: 'session-progress', key: 'tick' } as const, 0)
const agents = atom({ plugin: 'session-progress', key: 'agents' } as const, [])
const openStat = atom({ plugin: 'session-progress', key: 'openStat' } as const, null)
const showAll = atom({ plugin: 'session-progress', key: 'showAll' } as const, false)
const showFolded = atom({ plugin: 'session-progress', key: 'showFolded' } as const, false)
const showAllSteps = atom({ plugin: 'session-progress', key: 'showAllSteps' } as const, false)
const openAgent = atom({ plugin: 'session-progress', key: 'openAgent' } as const, null)
const etaTurn = atom({ plugin: 'session-progress', key: 'eta' } as const, null)
const waitSince = atom({ plugin: 'session-progress', key: 'waitSince' } as const, null)

// What the settings turned on, read by the timers and hooks outside `register`. Module state: a reload sets it again.
const config = { eta: true }
// The countdown's history: read from the store when a session starts, refreshed by each write.
let history: History = seeded()
let project: string | null = null
// Writes to the store, one after another, so two loops ending at once never drop each other's samples.
let flushing: Promise<void> = Promise.resolve()

/** The part of `$.store` the history uses, spelled out here: the host lets a hooks module make only the `$` calls it can see it make. */
const storeOf = ($: Dollar): Store => ({ get: key => $.store.get(key), set: (key, value) => $.store.set(key, value) })

// When a turn earns the band: a quick answer or a short Q/A never does.
const SHOW_AFTER_MS = 20_000
const SHOW_AFTER_TOOLS = 3
const SHOW_WITH_PLAN_AFTER_MS = 8_000
const SHOW_ALWAYS_AFTER_MS = 45_000
// When a turn with nothing to count down reminds Claude, once, to report what is left.
const NUDGE_AFTER_TOOLS = 5
// Rounds a report may stand unchanged, items still listed, before Claude is reminded, once a report, that it may be out of date:
// by the top item's size, just past the tool calls its description allows. Fixed, since the learned samples run long when `done` comes late.
const REMIND_AFTER_ROUNDS = { s: 3, m: 6, l: 8 } as const

const FRAME_MS = 70
const FINISH_MS = 1_400
const SPINNER_KEY = 'spin'
const BAR_KEY = 'bar'
const MAX_TASK_ROWS = 5
// How much later each running subagent's ping starts than the one in the row above.
const PING_STAGGER_MS = 350
const MAX_DETAIL_ROWS = 8
// The summary ledger's label column, in cells: its longest label and a space after it.
const LEDGER_LABEL = 9
// A subagent's band draws its own Raster keys, so the main bar's frame loop never paints into it.
const AGENT_SPINNER_KEY = 'agent-spin'
const AGENT_BAR_KEY = 'agent-bar'
// The breathing mark of the step in progress, in the main band and in a subagent's.
const BREATH_KEY = 'breath'
const AGENT_BREATH_KEY = 'agent-breath'
const MAX_AGENTS = 30
// Spare columns after the bar's label: a row that fills the band exactly wraps on some terminals.
const BAR_SLACK = 2

const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate'])
const WRITE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** A subagent's own TodoWrite/TaskCreate list never replaces the main one; its TaskUpdate may tick main tasks. */
export function tracksPlanTool(tool: string, isSubagent: boolean): boolean {
  return PLAN_TOOLS.has(tool) && (!isSubagent || tool === 'TaskUpdate')
}

function taskListLine(tools: readonly string[]): string | null {
  const how = tools.includes('TaskCreate') ? 'TaskCreate and TaskUpdate' : tools.includes('TodoWrite') ? 'TodoWrite' : null
  if (how === null) return null
  return (
    `When a task has several known steps, such as implementing a spec or a plan, keep a task list with ${how}: ` +
    'one entry per step before you start, marked in progress when you begin it and completed as soon as it is done. ' +
    'Skip the list for quick questions and single-step changes.'
  )
}

type Dollar = EngineInterface

/** `jump`: the bar's last jump back onto the share done, `ageMs` ago, while it still shows. */
type BarLook = { shimmer: boolean; label: string; labelColor: number; jump?: Jump | null }
type Jump = { from: number; to: number; ageMs: number }

/** What draws the band's spinner, marks and bar on one surface; the rows around them are laid out by the surface's own rules. */
type Marks = {
  /** A row's width: the terminal lays the band out in cells, the desktop to its page. */
  rowWidth: number | string
  spinner(key: string, palette: Palette, t: number): JSX.Element
  mark(key: string, glyph: string, palette: Palette): JSX.Element
  /** The step in progress's mark: a dot the frame loop breathes. */
  breath(key: string, palette: Palette, t: number): JSX.Element
  /** A running subagent's mark: a sonar ping, `phase` ms further on than the first row's. */
  ping(key: string, palette: Palette, t: number, phase: number): JSX.Element
  bar(key: string, columns: number, progress: number | null, t: number, palette: Palette, look: BarLook): JSX.Element
  /** The desktop's icon before a row's text, `size` px square; null on the terminal, which keeps its glyphs. */
  icon: ((key: string, name: IconName, color: Color | undefined, size?: number) => JSX.Element) | null
}

/** Raster cells, which the frame loop repaints between redraws by their keys. */
function terminalMarks({ Raster }: Elements['terminal'], width: number): Marks {
  return {
    rowWidth: width,
    icon: null,
    spinner: (key, palette, t) => <Raster key={key} columns={COMET_CELLS} rows={1} cells={spinnerCells(t, palette)} />,
    mark: (key, glyph, palette) => <Raster key={key} columns={1} rows={1} cells={glyphCells(glyph, palette.base)} />,
    breath: (key, palette, t) => <Raster key={key} columns={1} rows={1} cells={breathCells(t, palette)} />,
    ping: (key, palette, t, phase) => <Raster key={key} columns={1} rows={1} cells={pingCells(t, palette, phase)} />,
    bar: (key, columns, progress, t, palette, { jump, ...look }) => (
      <Raster
        key={key}
        columns={columns}
        rows={1}
        cells={barCells(columns, progress, t, palette, { ...look, change: jump == null ? null : changeSpan(jump, jump.ageMs, palette) })}
      />
    ),
  }
}

/** The desktop's icons' size, in CSS px: a row's status mark, and the smaller icons of its stats and notes. */
const ICON_PX = 14
const SMALL_ICON_PX = 13

/**
 * The desktop's: a spinner that turns on its own (the desktop takes no blits), still images for its icons, and a bar of boxes that
 * spans its row. Each image's markup holds no clock or share, so a redraw hands the page the same one and nothing reloads.
 */
function desktopMarks({ Box, Text, Svg }: Elements['desktop']): Marks {
  const icon = (key: string, name: IconName, color: Color | undefined, size = SMALL_ICON_PX) => (
    <Svg key={key} source={iconSvg(name, iconColor(color))} alt={ICON_ALTS[name]} width={size} height={size} />
  )
  return {
    rowWidth: '100%',
    icon,
    spinner: (key, palette) => <Svg key={key} source={spinnerSvg(palette)} alt="Working" width={Math.round((ICON_PX * 5) / 3)} height={ICON_PX} isInteractive />,
    breath: (key, palette) => <Svg key={key} source={iconSvg('active', hex(palette.base))} alt={ICON_ALTS.active} width={ICON_PX} height={ICON_PX} />,
    ping: (key, palette, _t, phase) => <Svg key={key} source={pingSvg(palette, phase)} alt="Working" width={ICON_PX} height={ICON_PX} />,
    mark: (key, glyph, palette) => {
      const name = GLYPH_ICONS[glyph]
      return name === undefined ? (
        <Text key={key} bold color={hex(palette.base)}>
          {glyph}
        </Text>
      ) : (
        <Svg key={key} source={iconSvg(name, hex(palette.base))} alt={ICON_ALTS[name]} width={ICON_PX} height={ICON_PX} />
      )
    },
    bar: (key, _columns, progress, _t, palette, { label, labelColor, jump }) => {
      const text = label.trim()
      return (
        <Box flexDirection="row" flexGrow={1} alignItems="center" columnGap={1} minHeight={1}>
          <Box key={key} flexGrow={1} height={BAR_ROWS} backgroundColor={TRACK_CSS} flexDirection="row" overflow="hidden">
            {barSegments(progress, palette, jump ?? null).map(run => (
              <Box key={`${key}-${run.key}`} width={`${run.percent}%`} height={BAR_ROWS} backgroundColor={run.color} flexShrink={0} />
            ))}
          </Box>
          {text !== '' && (
            <Text size="footnote" tabular color={hex(labelColor)}>
              {text}
            </Text>
          )}
        </Box>
      )
    },
  }
}

/** What each desktop icon says to a reader that cannot see it. */
const ICON_ALTS: Record<IconName, string> = {
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  active: 'In progress',
  pending: 'Pending',
  tools: 'Tool calls',
  subagents: 'Subagents',
  files: 'Files changed',
  reads: 'Files read',
  steps: 'Rounds',
  tokens: 'Tokens',
  errors: 'Errors',
  tasks: 'Tasks',
  running: 'Now',
  timer: 'Estimate',
  session: 'Session',
  up: 'In',
  down: 'Out',
  context: 'Context',
  model: 'Model',
  open: 'Open',
}

// What the frame loop paints between redraws. Module state: a reload refills it on the next draw.
const scene = {
  requestId: null as string | null,
  barWidth: 0,
  // What the bar's own label shows between redraws: the live percentage, or a fixed text (none while nothing is measured).
  showPct: false,
  label: '',
  labelColor: MUTED,
  target: null as number | null,
  shown: 0,
  palette: ACCENT,
  isFinishing: false,
  finishFrom: 0,
  finishFrames: 0,
  // The bar's jump the frames animate: from where to where, since when (Date.now()).
  jump: null as { from: number; to: number; t0: number } | null,
  // The countdown's last jump the band has taken in, by when it came.
  rebaseAt: null as number | null,
  // Whether the band drawn last moves between redraws (a shimmer, a spinner): with nothing moving, the loop runs only for a finish.
  isMoving: false,
  // Whether the main band's SPINNER_KEY holds a spinner (a live turn), not a still mark (a wait, a summary).
  spins: false,
  // Whether the main band's bar keeps the share it was drawn with while its spinner moves (a summary still waiting, not counting down).
  barStill: false,
  // A subagent's band in its transcript: its frames, painted instead of the main band's, `t` (Date.now()) in.
  agentFrame: null as ((t: number) => Frame[]) | null,
  // The Raster keys of the breathing marks of the steps in progress in the band drawn last: its own list's, an open subagent's.
  breaths: [] as string[],
  // The running subagents' pinging marks: each Raster key and how far on its ping is.
  pings: [] as { key: string; phase: number }[],
}

/** One Raster's cells the frame loop paints. */
type Frame = { key: string; cells: string }

/** The jump the frame loop is animating, `t` (Date.now()) into it. */
const sceneJump = (t: number): Jump | null => (scene.jump === null ? null : { from: scene.jump.from, to: scene.jump.to, ageMs: t - scene.jump.t0 })

/** The countdown's last jump while it still shows, `now` (the engine's clock) into it. */
function jumpOf(eta: EtaTurn | null | undefined, now: number): Jump | null {
  const r = eta?.rebase
  return r === undefined || now - r.at >= CHANGE_MS ? null : { from: r.from, to: r.to, ageMs: now - r.at }
}

/** What the countdown's label adds for a moment after the bar jumped: the plan change that moved it, and `↓` when it moved forward. */
function noteOf(eta: EtaTurn | null | undefined, now: number): LabelNote | null {
  const r = eta?.rebase
  if (eta == null || r === undefined || now - r.at >= UP_MS) return null
  return { change: planNote(r.change, eta.work !== null ? 'item' : 'task'), isDown: r.to > r.from }
}
let frameTimer: Timer | null = null
let tickTimer: Timer | null = null

/**
 * The surfaces where the person collapsed the band (`[-]`, ctrl+x ctrl+a), as its last draw said. Module state, not `$.state`: a render
 * hook cannot write, and the band's next draw (each second) fills it again after a reload. Read by the spinner and the frame loop.
 */
const collapsedOn = new Set<string>()

function freshLive(turnId: string, startedAt: number): Live {
  return {
    turnId,
    startedAt,
    isLong: false,
    steps: 0,
    toolCalls: 0,
    subagentToolCalls: 0,
    subagents: 0,
    errors: 0,
    byTool: {},
    running: [],
    lastActivity: null,
    tokensIn: 0,
    tokensCached: 0,
    tokensCacheWrite: 0,
    tokensOut: 0,
    cost: 0,
    model: null,
    detail: emptyDetail(),
  }
}

function freshAgent(id: string, startedAt: number): AgentRun {
  return {
    id,
    description: null,
    type: null,
    parentId: null,
    dispatchedByMain: false,
    startedAt,
    finishedAt: null,
    durationMs: null,
    reason: null,
    steps: 0,
    toolCalls: 0,
    errors: 0,
    running: [],
    lastActivity: null,
    tokensIn: 0,
    tokensOut: 0,
    detail: emptyDetail(),
    tasks: [],
    ...(config.eta ? { eta: freshEta(startedAt) } : {}),
  }
}

const isRunning = (run: AgentRun) => run.finishedAt === null

/** A main turn's wait on its subagents: how many are done of those it waits on, the bar's fill, and the longest countdown left. */
type Wait = { done: number; pending: number; total: number; fill: number | null; longest: Spread | null; runs: AgentRun[] }

/**
 * The wait on the subagents the main loop dispatched since `since`: during the turn those alone, after it any earlier one still running too.
 * Null when none is running. More than one fill the bar by the share done; one fills it with its own countdown.
 */
function waitOf(runs: readonly AgentRun[], since: number | null, isAfterTurn: boolean): Wait | null {
  const list = runs.filter(run => run.dispatchedByMain && ((isAfterTurn && isRunning(run)) || (since !== null && run.startedAt >= since)))
  const pending = list.filter(isRunning)
  if (pending.length === 0) return null
  const done = list.length - pending.length
  const only = list.length === 1 ? list[0]! : null
  const fill = only === null ? done / list.length : config.eta ? (only.eta?.fill ?? null) : planProgress(only.tasks)
  // A subagent with no estimate yet does not hide the others'.
  const spreads = pending.flatMap(run => (run.eta?.last == null ? [] : [run.eta.last]))
  const longest = config.eta && spreads.length > 0 ? combine(null, spreads) : null
  return { done, pending: pending.length, total: list.length, fill, longest, runs: list }
}

/** `2/5 subagents`: done out of those waited on, as the band counts tasks. */
const waitCount = (wait: Wait) => `${wait.done}/${wait.total} ${wait.total === 1 ? 'subagent' : 'subagents'}`

/** Applies `change` to an agent's run, adding the run first if the band has not seen that agent yet. */
async function updateAgent($: Dollar, id: string, now: number, change: (run: AgentRun) => AgentRun) {
  await update($, agents, list => {
    const i = list.findIndex(run => run.id === id)
    if (i >= 0) return list.map((run, j) => (j === i ? change(run) : run))
    return [...list, change(freshAgent(id, now))].slice(-MAX_AGENTS)
  })
}

/** What model requests used and cost. */
type Spent = { tokensIn: number; tokensCached: number; tokensCacheWrite: number; tokensOut: number; cost: number }

const spentOf = (l: Live): Spent => ({
  tokensIn: l.tokensIn,
  tokensCached: l.tokensCached,
  tokensCacheWrite: l.tokensCacheWrite ?? 0,
  tokensOut: l.tokensOut,
  cost: l.cost ?? 0,
})

/**
 * Counts what a subagent spent with no turn live to count it: in the session's totals, and in the summary on screen when the subagent
 * started (`startedAt`) no earlier than that summary's turn.
 */
async function countAfterTurn($: Dollar, spent: Spent, startedAt: number) {
  await update($, totals, (t): Totals => ({ ...t, tokensIn: t.tokensIn + spent.tokensIn, tokensOut: t.tokensOut + spent.tokensOut, cost: (t.cost ?? 0) + spent.cost }))
  await update($, summary, sum =>
    sum === null || sum.startedAt === undefined || startedAt < sum.startedAt
      ? sum
      : {
          ...sum,
          tokensIn: sum.tokensIn + spent.tokensIn,
          tokensCached: sum.tokensCached + spent.tokensCached,
          tokensCacheWrite: (sum.tokensCacheWrite ?? 0) + spent.tokensCacheWrite,
          tokensOut: sum.tokensOut + spent.tokensOut,
          cost: (sum.cost ?? 0) + spent.cost,
        },
  )
}

/** Counts what a turn's record gained (`last`) since its end was worked out from it (`counted`). */
async function countLate($: Dollar, counted: Live, last: Live) {
  const was = spentOf(counted)
  const is = spentOf(last)
  const spent = {
    tokensIn: is.tokensIn - was.tokensIn,
    tokensCached: is.tokensCached - was.tokensCached,
    tokensCacheWrite: is.tokensCacheWrite - was.tokensCacheWrite,
    tokensOut: is.tokensOut - was.tokensOut,
    cost: is.cost - was.cost,
  }
  if (spent.tokensIn + spent.tokensOut > 0) await countAfterTurn($, spent, counted.startedAt)
}

const ENDED: Record<string, Summary['reason']> = { completed: 'answer', failed: 'error', killed: 'aborted' }

/** The engine's word on each agent loop (`running`, `waiting`, `completed`, ...), by id; null when it gives none. */
async function engineStatuses($: Dollar): Promise<Map<string, string> | null> {
  try {
    return new Map((await $.agent.list()).map(a => [a.id, a.status]))
  } catch {
    return null
  }
}

/**
 * Where the engine still holds a subagent whose turn answered: on background work it owns (`waiting`), or not yet past its turn's end
 * (`running`), whichever it says first.
 */
const HELD = new Set(['waiting', 'running'])

/** A held subagent's activity: its turn is over, and it goes on when its background work ends. */
const WAITING_ON_BACKGROUND = 'Waiting on background work'

/** A held run let go, as its new turn starts: no longer held, nor said to be waiting. */
function letGo({ held: _held, ...run }: AgentRun): AgentRun {
  return run.lastActivity === WAITING_ON_BACKGROUND ? { ...run, lastActivity: null } : run
}

/**
 * Ends a subagent's run at `now`: its open item learned and its samples written, the band's wait eased on to its next share or its
 * finish, and the wait closed once none of the main loop's subagents runs.
 */
async function endAgent($: Dollar, id: string, now: number, durationMs: number, reason: Summary['reason']) {
  const endedRun = (await read($, agents)).find(run => run.id === id)
  // An item still listed when the subagent answered was in progress until its closing round: learned with the rest.
  const endedDetail = detailOf(endedRun)
  const learned =
    endedRun?.eta === undefined || reason !== 'answer'
      ? endedRun?.eta
      : learnOpenTop(endedRun.eta, closingAt(endedDetail), paceOf(endedDetail, endedRun.eta.runs), history.sizes)
  const ended = endedRun === undefined || learned === undefined ? undefined : withSamples(learned, endedDetail, true)
  await updateAgent($, id, now, ({ held: _held, ...run }) => ({
    ...run,
    finishedAt: now,
    durationMs,
    reason,
    running: [],
    // Its open item, learned now, stays learned: a message sent to it later starts from there.
    ...(ended === undefined ? {} : { eta: { ...ended, pending: emptyPending() } }),
  }))
  if (ended !== undefined) await flush($, ended.pending, reason === 'aborted', null)
  if ((await read($, live)) === null && !(await read($, agents)).some(isRunning)) stopTicking()
  // A turn that ended waiting: the bar eases on to the next share done, or to its finish once nothing is left.
  const sum = await read($, summary)
  const since = (await read($, waitSince)) ?? sum?.startedAt
  if ((await read($, live)) === null && sum !== null && sum.reason === 'answer' && since !== undefined) {
    const wait = waitOf(await read($, agents), since, true)
    if (wait === null || wait.total > 1) {
      scene.palette = wait === null ? DONE : ACCENT
      scene.target = wait === null ? 1 : wait.fill
      scene.finishFrom = scene.shown
      scene.finishFrames = 0
      scene.isFinishing = true
      startFrames($)
    }
  }
  if (!(await read($, agents)).some(run => run.dispatchedByMain && isRunning(run))) await update($, waitSince, () => null)
}

/** Ends each held subagent the engine has let go, at the end of the turn that answered; one it still holds runs on. */
async function settleHeld($: Dollar) {
  const held = (await read($, agents)).filter(run => isRunning(run) && run.held !== undefined)
  if (held.length === 0) return
  const statuses = await engineStatuses($)
  if (statuses === null) return
  for (const run of held) {
    const status = statuses.get(run.id)
    if (status !== undefined && HELD.has(status)) continue
    await endAgent($, run.id, run.held!.at, run.held!.durationMs, ENDED[status ?? ''] ?? 'answer')
  }
}

/** Marks the runs the engine says have ended, for an agent whose own end the band missed. */
async function reconcileAgents($: Dollar) {
  await settleHeld($)
  let known: { id: string; status: string }[]
  try {
    known = await $.agent.list()
  } catch {
    return
  }
  const ended = new Map(known.filter(a => ENDED[a.status] !== undefined).map(a => [a.id, ENDED[a.status]!]))
  if (ended.size === 0) return
  const now = await $.clock.now()
  await update($, agents, list =>
    list.map(run => (isRunning(run) && ended.has(run.id) ? { ...run, finishedAt: now, reason: ended.get(run.id)!, running: [] } : run)),
  )
}

/** Reads the history once a session: at its start, or at a turn's when the session started before the mod. */
async function ensureHistory($: Dollar) {
  if (project !== null) return
  try {
    project = await $.session.root()
  } catch {
    project = ''
  }
  history = await loadHistory(storeOf($), project)
}

/** Writes a loop's samples after any write still under way. An interrupted loop's command times are not its commands' run times. */
async function flush($: Dollar, pending: EtaPending, isAborted: boolean, row: LogRow | null) {
  const kept = isAborted ? { ...pending, commands: {} } : pending
  flushing = flushing
    .then(async () => {
      const written = await flushHistory(storeOf($), project ?? '', kept, await $.clock.now(), row)
      if (written !== null) history = written
    })
    .catch(() => {})
  await flushing
}

/** A subagent's estimate as a main turn waiting on it combines it: as shown, and before calibration; its rounds so far, and what it has left to cost. */
type Waited = { id: string; steps: number; shown: Spread | null; raw: Spread | null; left: Dollars | null }

/** The loops whose model request is under way, by subagent (`MAIN_LOOP` for the main turn's). Module state: a reload mid-request only forgets one. */
const underway = new Set<string>()
const MAIN_LOOP = ''

/** Which loop it is: the model it runs on, whether it is a subagent's, what it has cost so far, and whether a request of it is under way. */
type Loop = { model: string | null; isAgent: boolean; spentUsd: number; isUnderway: boolean }

const mainLoop = (l: Live): Loop => ({ model: l.model, isAgent: false, spentUsd: l.cost ?? 0, isUnderway: underway.has(MAIN_LOOP) })
const agentLoop = (run: AgentRun): Loop => ({ model: run.model ?? null, isAgent: true, spentUsd: run.cost ?? 0, isUnderway: underway.has(run.id) })

/** A loop at its end, with what its finished items spent, and its rounds not sampled before: when it had a countdown, whose forecasts they are for. */
function withSamples(eta: EtaTurn, detail: Detail, isAgent: boolean): EtaTurn {
  const { spans = [], ...pending } = eta.pending
  const items = spans.flatMap(span => itemSample({ ...span, detail, runs: eta.runs, isAgent }) ?? [])
  const rounds = eta.first === null ? [] : roundSamples(detail, isAgent, eta.sampledUntil)
  const last = closingAt(detail)
  return { ...eta, pending: { ...pending, items, rounds }, ...(last === null ? {} : { sampledUntil: last }) }
}

/** One loop's countdown worked out again: its finished tasks learned, its estimate made and calibrated, its bar moved on. */
function refreshed(eta: EtaTurn, detail: Detail, loop: Loop, tasks: EtaInput['tasks'], rounds: number, now: number, waitedOn: readonly Waited[] | null): EtaTurn {
  const pace = paceOf(detail, eta.runs)
  const learned = tasks === null ? eta : learnTasks(eta, tasks, now, pace, history.sizes)
  const own = estimate({
    now,
    pace,
    work: learned.work,
    runningSince: runningSince(detail, learned.work),
    // Just after a plan's approval the task list is still the planning's: the next round may rewrite it, call by call.
    tasks: rounds < (learned.restart?.round ?? 0) ? null : tasks,
    since: learned.since,
    sizes: history.sizes,
    commands: history.commands,
    c: correction(learned.actual, learned.estimated),
    roundsSinceReport: rounds - learned.lastReportRound,
  })
  // Past turns' correction goes on the whole estimate, not on its items: it stands mostly for work the first list did not name.
  const raw = own.estimate
  const shown = raw === null || pace === null ? raw : calibrated(raw, history.calibration, learned.estimated, pace, own.measuredMs)
  const out =
    waitedOn === null
      ? { ...own, estimate: shown, raw }
      : { ...own, estimate: combine(shown, waitedOn.map(w => w.shown)), raw: combine(raw, waitedOn.map(w => w.raw)) }
  const ticked = tickEta(learned, out, now)
  const waited = waitedOn ?? []
  return withForecast(ticked, {
    isUnderway: loop.isUnderway,
    key: forecastKey(ticked, tasks, rounds, waited),
    spentUsd: loop.spentUsd,
    left: () => {
      const ownLeft = costLeft({
        // With no estimate of its own while it waits on one that has, all it is known to have left is its closing round.
        spread: shown ?? { ms: 0, lowMs: 0, highMs: 0 },
        measuredMs: own.measuredMs ?? 0,
        measuredRuns: own.measuredRuns ?? 0,
        detail,
        runs: eta.runs,
        model: loop.model,
        prior: priorOf(history.rounds, loop.model, loop.isAgent),
      })
      return sumLeft([ownLeft, ...waited.map(w => w.left)])
    },
  })
}

/** Every loop's countdown, again: the subagents' first, since a main turn waiting on them shows the longest of theirs. */
async function refreshEta($: Dollar, now: number) {
  if (!config.eta) return
  await update($, agents, list =>
    list.map(run =>
      run.eta === undefined || !isRunning(run)
        ? run
        : { ...run, eta: refreshed(run.eta, detailOf(run), agentLoop(run), run.tasks.length > 0 ? run.tasks : null, run.steps, now, null) },
    ),
  )
  const l = await read($, live)
  // While the turn is live, a subagent an earlier turn started is not its to wait on; after it, the ones still running are what the wait is.
  const waitedOn = (await read($, agents))
    .filter(run => run.dispatchedByMain && isRunning(run) && (l === null || run.startedAt >= l.startedAt))
    .map(
      (run): Waited => ({
        id: run.id,
        steps: run.steps,
        shown: run.eta?.last ?? null,
        raw: run.eta === undefined ? null : run.eta.lastRaw === undefined ? run.eta.last : run.eta.lastRaw,
        left: run.eta?.cost?.left ?? null,
      }),
    )
  const taskList = await read($, tasks)
  await update($, etaTurn, eta => {
    if (eta === null) return eta
    // After the turn's own end, only the subagents it waits on are left to estimate, and what they spend is counted, not forecast.
    if (l === null) {
      const out = { estimate: combine(null, waitedOn.map(w => w.shown)), raw: combine(null, waitedOn.map(w => w.raw)), items: [], source: null }
      return { ...tickEta(eta, out, now), cost: null }
    }
    return refreshed(eta, detailOf(l), mainLoop(l), taskList.length > 0 ? taskList : null, l.steps, now, waitedOn)
  })
}

/** Takes in one of Claude's reports: its loop's list changes, a top item that finished is learned, the countdown is worked out again. */
async function takeReport($: Dollar, agentId: string | undefined, input: Record<string, unknown>) {
  const report = parseReport(input)
  if (report === null) return
  const now = await $.clock.now()
  const take = (eta: EtaTurn, detail: Detail, rounds: number): EtaTurn => {
    const { work, finished } = applyReport(eta.work, report, now)
    const added = 'left' in report ? report.left.flatMap(item => (item.run === undefined ? [] : [commandKey(item.run)])) : []
    const runs = [...new Set([...eta.runs, ...added])]
    const next = withReplan({ ...eta, work, runs, lastReportRound: rounds }, planChange(eta.work, report))
    return finished === null ? next : learnItem(next, finished, now, paceOf(detail, runs), history.sizes)
  }
  if (agentId !== undefined) {
    await updateAgent($, agentId, now, run => ({ ...run, eta: take(run.eta ?? freshEta(run.startedAt), detailOf(run), run.steps) }))
  } else {
    const l = await read($, live)
    await update($, etaTurn, eta => (eta === null || l === null ? eta : take(eta, detailOf(l), l.steps)))
  }
  await refreshEta($, now)
}

/**
 * Starts the band's progress over once the person approves a plan (asked for at `askedAt`): the turn goes on, but the estimate so far was
 * for the planning, and the implementation is not work added to it. Finished tasks go too, as they do between turns. Returns what to tell Claude.
 */
async function startOver($: Dollar, askedAt: number): Promise<string | null> {
  const now = await $.clock.now()
  await update($, tasks, list => list.filter(t => t.status !== 'completed'))
  // The bar starts from empty, with no span draining from where the planning left it.
  scene.shown = 0
  scene.jump = null
  const l = await read($, live)
  if (!config.eta || l === null) return null
  const detail = detailOf(l)
  // The round that asked is counted once it is over; the one after it is the first to know the plan was approved.
  const round = l.steps + (underway.has(MAIN_LOOP) ? 1 : 0) + 1
  await update($, etaTurn, eta =>
    eta === null
      ? eta
      : restarted(learnOpenTop(eta, askedAt, paceOf(detail, eta.runs), history.sizes), now, l.steps, { round, calls: l.toolCalls }),
  )
  await refreshEta($, now)
  return planApprovedLine()
}

/**
 * The reminder to report, the first time a turn (or its work since a plan's approval) reaches `NUDGE_AFTER_TOOLS` calls with no report or task list;
 * or that a report may be out of date (`staleOf`). Marked in the same update that reads it, so calls that end together remind once.
 */
async function nudgeOf($: Dollar): Promise<string | null> {
  if (!config.eta) return null
  const l = await read($, live)
  const stale = await staleOf($, l?.steps ?? 0)
  if (stale !== null) return stale
  const restart = (await read($, etaTurn))?.restart
  const calls = (l?.toolCalls ?? 0) - (restart?.calls ?? 0)
  if (calls < NUDGE_AFTER_TOOLS) return null
  if ((await read($, tasks)).length > 0) return null
  let isDue = false
  await update($, etaTurn, eta => {
    if (eta === null || eta.nudged === true || eta.work !== null) return eta
    isDue = true
    return { ...eta, nudged: true }
  })
  return isDue ? nudgeLine(calls, restart !== undefined) : null
}

/**
 * The reminder that a report may be out of date: `REMIND_AFTER_ROUNDS` rounds after it for the top item's size (an unsized or `run` one as `m`),
 * with items still listed, once a report. Claude often works through the items and forgets to say so, and the band then shows the first one
 * in progress throughout; by the time it says so, several have finished, and a `done` for several at once times none of them.
 */
async function staleOf($: Dollar, rounds: number): Promise<string | null> {
  let line: string | null = null
  await update($, etaTurn, eta => {
    const top = eta?.work?.items[0]
    if (eta === null || eta.work === null || top === undefined) return eta
    const since = rounds - eta.lastReportRound
    if (since < REMIND_AFTER_ROUNDS[top.size ?? 'm'] || eta.remindedRound === eta.lastReportRound) return eta
    line = staleLine(since, top.do, eta.work.items.length - 1)
    return { ...eta, remindedRound: eta.lastReportRound }
  })
  return line
}

/** A change to a task list is a report too, for the stale rule. */
async function markReport($: Dollar, agentId: string | undefined, now: number) {
  if (!config.eta) return
  if (agentId !== undefined) {
    await updateAgent($, agentId, now, run => (run.eta === undefined ? run : { ...run, eta: { ...run.eta, lastReportRound: run.steps } }))
  } else {
    const rounds = (await read($, live))?.steps ?? 0
    await update($, etaTurn, eta => (eta === null ? eta : { ...eta, lastReportRound: rounds }))
  }
  await refreshEta($, now)
}

export function shouldShow(l: Live, now: number, planSize: number): boolean {
  const elapsed = now - l.startedAt
  if (elapsed >= SHOW_ALWAYS_AFTER_MS) return true
  if (planSize >= 2 && elapsed >= SHOW_WITH_PLAN_AFTER_MS) return true
  return elapsed >= SHOW_AFTER_MS && l.toolCalls + l.subagentToolCalls >= SHOW_AFTER_TOOLS
}

// A frame that did not land (the band collapsed or redrawing) is simply skipped.
const skipFrame = () => {}

function paint($: Dollar) {
  const t = Date.now()
  if (scene.isFinishing) {
    // A timed ease-out that lands exactly on the target, then one redraw so the
    // band's own tree (what a collapse and reopen shows) holds the settled bar.
    scene.finishFrames += 1
    const k = Math.min(1, (scene.finishFrames * FRAME_MS) / FINISH_MS)
    const to = scene.target ?? scene.finishFrom
    scene.shown = scene.finishFrom + (to - scene.finishFrom) * (1 - (1 - k) ** 3)
    if (k >= 1) return settle($)
  } else if (scene.target !== null) {
    scene.shown += (scene.target - scene.shown) * 0.12
  }
  if (scene.requestId === null) return
  // A subagent's band in view: the main bar's finish eases on above, out of sight.
  const frames = scene.agentFrame !== null ? scene.agentFrame(t) : mainFrames(t)
  if (scene.isMoving && !scene.isFinishing) for (const key of scene.breaths) frames.push({ key, cells: breathCells(t, ACCENT) })
  if (scene.isMoving && !scene.isFinishing) for (const ping of scene.pings) frames.push({ key: ping.key, cells: pingCells(t, ACCENT, ping.phase) })
  for (const frame of frames) $.ui.blit({ requestId: scene.requestId, key: frame.key, cells: frame.cells }).catch(skipFrame)
}

/** The main band's bar, and its spinner while a live turn draws one. */
function mainFrames(t: number): Frame[] {
  if (scene.barWidth <= 0 || (!scene.isMoving && !scene.isFinishing)) return []
  const progress = scene.target === null ? null : scene.shown
  const label = scene.showPct ? pctLabel(scene.shown) : scene.label
  const labelColor = scene.showPct ? scene.palette.base : scene.labelColor
  const jump = sceneJump(t)
  const change = jump === null ? null : changeSpan(jump, jump.ageMs, scene.palette)
  if (change === null) scene.jump = null
  const frames = scene.barStill && !scene.isFinishing ? [] : [{ key: BAR_KEY, cells: barCells(scene.barWidth, progress, t, scene.palette, { shimmer: true, label, labelColor, change }) }]
  if (!scene.isFinishing && scene.spins) frames.push({ key: SPINNER_KEY, cells: spinnerCells(t, scene.palette) })
  return frames
}

/**
 * What the terminal band just drawn leaves the frame loop: whether it moves, and what. A band that moves starts the loop, so a wait
 * or a subagent's band shimmers as a live turn's does, not once a second with each redraw; one that does not stops it, unless a finish eases on.
 */
function sceneOf($: Dollar, requestId: string | null, look: { isMoving: boolean; spins?: boolean; barStill?: boolean; agentFrame?: (t: number) => Frame[] }) {
  // A collapsed band is off screen: nothing to paint until it opens again and redraws.
  if (collapsedOn.has('terminal')) {
    requestId = null
    look = { isMoving: false }
  }
  scene.requestId = requestId
  scene.isMoving = look.isMoving
  scene.spins = look.spins ?? false
  scene.barStill = look.barStill ?? false
  scene.agentFrame = look.agentFrame ?? null
  // The band's step rows, drawn after this, name it again if they breathe; its subagent rows, theirs if they ping.
  scene.breaths = []
  scene.pings = []
  if (look.isMoving) startFrames($)
  else if (!scene.isFinishing) stopFrames()
}

function settle($: Dollar) {
  stopFrames()
  scene.isFinishing = false
  scene.shown = scene.target ?? scene.shown
  void update($, tick, n => n + 1)
}

function startFrames($: Dollar) {
  if (frameTimer === null) frameTimer = $.clock.every(FRAME_MS, () => paint($))
}

function stopFrames() {
  frameTimer?.cancel()
  frameTimer = null
}

function startTicking($: Dollar) {
  if (tickTimer !== null) return
  tickTimer = $.clock.every(1000, async () => {
    const now = await $.clock.now()
    const taskList = await read($, tasks)
    // A Progress list of two or more items counts as a task list for when the band appears.
    const reported = (await read($, etaTurn))?.work?.items.length ?? 0
    let becameLong = false
    await update($, live, l => {
      if (l === null || l.isLong || !shouldShow(l, now, Math.max(taskList.length, reported))) return l
      becameLong = true
      return { ...l, isLong: true }
    })
    if (becameLong) startFrames($)
    await settleHeld($).catch(() => {})
    // A failure in the estimator must not skip the tick below, or the band's clock would freeze.
    await refreshEta($, now).catch(() => {})
    await update($, tick, n => n + 1)
  })
}

function stopTicking() {
  tickTimer?.cancel()
  tickTimer = null
}

function setTaskStatus(list: readonly Task[], id: string, status: TaskStatus | 'deleted', subject?: string, activeForm?: string): Task[] {
  if (status === 'deleted') return list.filter(t => t.id !== id)
  return list.map(t => (t.id === id ? { ...t, status, subject: subject ?? t.subject, activeForm: activeForm ?? t.activeForm } : t))
}

/** A task list after one TodoWrite, TaskCreate or TaskUpdate call. */
function applyPlanTool(list: Task[], e: { tool: string } & Record<string, unknown>, result: unknown): Task[] {
  if (e.tool === 'TodoWrite' && Array.isArray(e.todos)) {
    const todos = e.todos as { content: string; status: TaskStatus; activeForm?: string }[]
    return todos.map((t, i) => ({ id: `todo-${i}`, subject: t.content, activeForm: t.activeForm, status: t.status }))
  } else if (e.tool === 'TaskCreate') {
    const id = (result as { task?: { id?: string } } | undefined)?.task?.id
    if (typeof id !== 'string') return list
    const task: Task = {
      id,
      subject: String(e.subject ?? 'Task'),
      activeForm: typeof e.activeForm === 'string' ? e.activeForm : undefined,
      status: 'pending',
    }
    return [...list.filter(t => t.id !== id), task]
  } else if (e.tool === 'TaskUpdate' && typeof e.taskId === 'string') {
    const status = (e.status as TaskStatus | 'deleted' | undefined) ?? undefined
    const subject = typeof e.subject === 'string' ? e.subject : undefined
    const activeForm = typeof e.activeForm === 'string' ? e.activeForm : undefined
    const current = list.find(t => t.id === e.taskId)
    if (current === undefined) return list
    return setTaskStatus(list, e.taskId, status ?? current.status, subject, activeForm)
  }
  return list
}

/**
 * One count under the bar, drawn with its kind's icon; pressed, it opens that kind's details. Its number (`value`) is drawn at full
 * strength, bold when `isStrong`, and its `unit` dim after it; a count with no number is its unit alone.
 */
type Stat = { kind: StatKind; value: string | null; unit: string; color?: Color; isStrong?: boolean; lines?: { added: number; removed: number } }

const stat = (kind: StatKind, value: string | number | null, unit: string, color?: Color): Stat => {
  const s: Stat = { kind, value: value === null ? null : String(value), unit }
  if (color !== undefined) s.color = color
  return s
}

/** The unit for `n` of a thing: its singular for one, else its plural. */
const unitOf = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many)

/**
 * How much of the live row the band's width holds: every count with its unit, from 100 columns; rounds and reads folded behind one
 * button and the output tokens dropped, from 70; below that each count is its glyph and number, and subagents fold too.
 */
export type Tier = 'full' | 'medium' | 'narrow'
export const tierOf = (columns: number): Tier => (columns >= 100 ? 'full' : columns >= 70 ? 'medium' : 'narrow')
/** What each width folds, last in the priority order first: failures › files › cost › calls › subagents › rounds › reads. */
const FOLDS: Record<Tier, readonly StatKind[]> = { full: [], medium: ['steps', 'reads'], narrow: ['subagents', 'steps', 'reads'] }

/** Files changed, with the lines added and removed where every write could be measured. */
export function filesStat(detail: Detail, count = detail.files.length): Stat {
  // A shell command that changed files it did not name: the count is a floor, and its lines are not the turn's.
  const isShell = (detail.shellEdits?.length ?? 0) > 0
  if (isShell) return count === 0 ? stat('files', null, 'files changed by shell') : stat('files', count, `${unitOf(count, 'file')} changed (+ shell edits)`)
  const measured = detail.files.length > 0 && detail.files.every(f => f.added !== null && f.removed !== null)
  if (!measured) return stat('files', count, `${unitOf(count, 'file')} changed`)
  const lines = detail.files.reduce((sum, f) => ({ added: sum.added + (f.added ?? 0), removed: sum.removed + (f.removed ?? 0) }), { added: 0, removed: 0 })
  return { ...stat('files', count, unitOf(count, 'file')), lines }
}

/** The live row's counts: the work in its fixed order, the cost apart from it, and a failure, which the head row shows. */
type LiveStats = { work: Stat[]; cost: Stat | null; alert: Stat | null }

function liveStats(
  run: { toolCalls: number; subagents?: number; subagentToolCalls?: number; steps: number; tokensIn: number; tokensOut: number; cost?: number; errors: number },
  detail: Detail,
  tier: Tier,
  showSteps: boolean,
  forecast: Dollars | null,
): LiveStats {
  const subagents = run.subagents ?? 0
  const work = [
    stat('tools', run.toolCalls, unitOf(run.toolCalls, 'call')),
    subagents > 0 && stat('subagents', subagents, `${unitOf(subagents, 'subagent')} (${run.subagentToolCalls ?? 0} calls)`),
    showSteps && stat('steps', run.steps, unitOf(run.steps, 'round')),
    changedFiles(detail) && filesStat(detail),
    detail.reads.length > 0 && stat('reads', detail.reads.length, 'read'),
  ].filter((s): s is Stat => s !== false)
  return { work, cost: run.tokensOut > 0 ? costStat(run.tokensIn, run.tokensOut, run.cost ?? 0, tier, forecast) : null, alert: run.errors > 0 ? stat('errors', run.errors, 'failed', 'error') : null }
}

/** What a running loop is forecast to cost in all, while its countdown shows: no less than it has spent since it was worked out. */
function forecastOf(eta: EtaTurn | null | undefined, spentUsd: number): Dollars | null {
  if (!config.eta || eta?.last == null || eta.cost == null) return null
  const { usd, lowUsd, highUsd } = eta.cost.total
  return { usd: Math.max(spentUsd, usd), lowUsd: Math.max(spentUsd, lowUsd), highUsd: Math.max(spentUsd, highUsd) }
}

/**
 * Tokens and their cost, dollars first, then the total they are forecast to reach: the forecast's range drops at medium width, and narrow
 * keeps the dollars alone. With no forecast the output tokens have the room, and drop at medium width.
 */
function costStat(tokensIn: number, tokensOut: number, cost: number, tier: Tier, forecast: Dollars | null): Stat {
  if (cost > 0 && forecast !== null && forecast.usd >= FORECAST_MIN_USD) {
    const about = `~${usdAbout(forecast.usd)}`
    if (tier === 'narrow') return { ...stat('tokens', `${usd(cost)}/${about}`, ''), isStrong: true }
    return { ...stat('tokens', usd(cost), `of ${about}${tier === 'full' ? usdRange(forecast) : ''} · ${tokens(tokensIn)} in`), isStrong: true }
  }
  const tokenText = tier === 'full' ? `${tokens(tokensIn)} in · ${tokens(tokensOut)} out` : `${tokens(tokensIn)} in`
  if (cost <= 0) return stat('tokens', null, tokenText)
  return { ...stat('tokens', usd(cost), tier === 'narrow' ? '' : `· ${tokenText}`), isStrong: true }
}

type StepRows = 'auto' | 'always' | 'never'

export const register: Register = (on, options) => {
  const stepRows: StepRows = options.stepRows === 'always' || options.stepRows === 'never' ? options.stepRows : 'auto'
  config.eta = options.eta !== 'off'
  const keepsSpinner = options.spinner === 'keep'
  // A fresh activation reads the history again, at the session's start or its first turn.
  project = null
  history = seeded()

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // The tool the countdown's reports come through; a reload registers it again, replacing it.
    if (config.eta) await $.tool.register(PROGRESS_SPEC).catch(() => {})
    // The history is read afresh whenever a session starts or the mod reloads: another session may have added to it.
    if (config.eta) {
      project = null
      await ensureHistory($)
    }
    // A reload mid-turn: the state survived, the timers did not.
    const current = await read($, live)
    if (current !== null || (await read($, agents)).some(isRunning)) startTicking($)
    if (current?.isLong) startFrames($)
    return started
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const lines = [
      { id: 'session-progress:task-list', text: taskListLine(e.tools) },
      { id: 'session-progress:eta', text: config.eta ? etaLine(e.tools) : null },
    ].filter((line): line is { id: string; text: string } => line.text !== null)
    if (lines.length === 0) return composed
    return { ...composed, sections: [...composed.sections, ...lines.map(line => ({ ...line, scope: 'session' as const }))] }
  }).catch(($, e, next) => next(e))

  // The mod's own tool runs without asking: it only feeds the band. The matcher spells the name out so the host's
  // scan can read it, and the check inside keeps every other tool's decision the engine's.
  on('tool.check', { tool: 'mcp__session-progress__progress' }, async ($, e, next) =>
    e.tool === PROGRESS_TOOL ? { decision: 'allow' as const } : next(e),
  ).catch(($, e, next) => next(e))

  // Claude's reports are answered here and never passed on: no other hook serves the mod's own tool.
  on('tool.call', { tool: 'mcp__session-progress__progress' }, async ($, e, next) => {
    if (e.tool !== PROGRESS_TOOL) return next(e)
    if (config.eta) await takeReport($, e.agentId, e as unknown as Record<string, unknown>)
    return { result: 'ok' }
  }).catch(() => ({ result: 'ok' }))

  // A report is for the band, not the transcript: its rows draw nothing.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== PROGRESS_TOOL) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  }).catch(($, e, next) => next(e))
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.props.tool !== PROGRESS_TOOL) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  }).catch(($, e, next) => next(e))

  // While the band shows, the engine's spinner says nothing it does not (the clock, the tokens), so it gives way; it stays when it
  // names a state (`message`), on a surface with no band, while the person has collapsed the band, and for a subagent, which the
  // hook is not told where it is drawn.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (keepsSpinner || (e.surface !== 'terminal' && e.surface !== 'desktop') || e.props.message !== null) return next(e)
    if (!(await read($, live))?.isLong) return next(e)
    // Redrawn each second, as the band is, so a collapse or reopen (which the band's draw records) reaches it.
    await read($, tick)
    if (collapsedOn.has(e.surface)) return next(e)
    if ((await read($, agents)).some(run => run.id === e.requestId)) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  }).catch(($, e, next) => next(e))

  on('turn.start', async ($, e, next) => {
    // A subagent's turn is its own run's, which its first event starts: the main turn goes on. A held one is let go: it works again.
    if (e.agentId !== undefined) {
      const id = e.agentId
      await update($, agents, list => list.map(run => (run.id === id && run.held !== undefined ? letGo(run) : run)))
      return next(e)
    }
    const now = await $.clock.now()
    underway.delete(MAIN_LOOP)
    await update($, summary, () => null)
    // A task list that finished last turn starts this one clean; an unfinished one carries on.
    await update($, tasks, list => (list.length > 0 && list.every(t => t.status === 'completed') ? [] : list))
    await update($, live, () => freshLive(e.turnId, now))
    await ensureHistory($)
    // A Progress list belongs to its turn: unlike a task list, it does not carry over.
    await update($, etaTurn, () => (config.eta ? freshEta(now) : null))
    stopFrames()
    scene.isFinishing = false
    scene.palette = ACCENT
    scene.shown = 0
    startTicking($)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const loop = e.agentId ?? MAIN_LOOP
    underway.add(loop)
    try {
      const startedAt = await $.clock.now()
      const result = yield* next(e)
      const usage = result.usage
      const stepIn = usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : 0
      const stepOut = usage?.output_tokens ?? 0
      const now = await $.clock.now()
      const step = {
        index: e.index,
        startedAt,
        durationMs: now - startedAt,
        tools: result.toolUses.filter(use => use.name !== PROGRESS_TOOL).map(use => shortToolName(use.name)),
        tokensIn: stepIn,
        tokensOut: stepOut,
        stopReason: result.stopReason,
        ...(usage?.model ? { model: usage.model } : {}),
      }
      const stepUsd = stepCost(usage?.model ?? e.model, usage)
      if (e.agentId !== undefined) {
        await updateAgent($, e.agentId, now, run => ({
          ...run,
          steps: run.steps + 1,
          cost: (run.cost ?? 0) + stepUsd,
          tokensIn: run.tokensIn + stepIn,
          tokensOut: run.tokensOut + stepOut,
          model: usage?.model ?? e.model,
          detail: withStep(detailOf(run), step),
        }))
      }
      let isCounted = true
      await update($, live, l => {
        isCounted = l !== null
        if (l === null) return l
        return {
          ...l,
          steps: e.agentId === undefined ? l.steps + 1 : l.steps,
          tokensIn: l.tokensIn + stepIn,
          tokensCached: l.tokensCached + (usage?.cache_read_input_tokens ?? 0),
          tokensCacheWrite: (l.tokensCacheWrite ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
          tokensOut: l.tokensOut + stepOut,
          cost: (l.cost ?? 0) + stepUsd,
          ...(e.agentId === undefined ? {} : { agentCost: (l.agentCost ?? 0) + stepUsd }),
          model: e.agentId === undefined ? (usage?.model ?? e.model) : l.model,
          detail: e.agentId === undefined ? withStep(detailOf(l), step) : l.detail,
        }
      })
      // A background subagent's request after the turn's end: no turn counts it.
      if (!isCounted && e.agentId !== undefined) {
        const run = (await read($, agents)).find(r => r.id === e.agentId)
        const spent = {
          tokensIn: stepIn,
          tokensCached: usage?.cache_read_input_tokens ?? 0,
          tokensCacheWrite: usage?.cache_creation_input_tokens ?? 0,
          tokensOut: stepOut,
          cost: stepUsd,
        }
        await countAfterTurn($, spent, run?.startedAt ?? startedAt)
      }
      // The forecast is worked out now, between two rounds: the next one often starts at once, before the tick's look.
      underway.delete(loop)
      await refreshEta($, now).catch(() => {})
      return result
    } finally {
      underway.delete(loop)
    }
  })

  on('tool.call', async ($, e, next) => {
    // The mod's own tool is answered by its own hook, and counts toward nothing.
    if (e.tool === PROGRESS_TOOL) return next(e)
    const agentId = e.agentId
    const isSub = agentId !== undefined
    // A background subagent goes on after the main turn ends: its calls still count toward its own run.
    const isLive = (await read($, live)) !== null
    if (!isLive && !isSub) return next(e)

    const input = e as unknown as { tool: string } & Record<string, unknown>
    const name = shortToolName(e.tool)
    const label = activityLabel(e.tool, input)
    const isAgent = e.tool === 'Agent' || String(e.tool) === 'Task'
    const now = await $.clock.now()

    const command = config.eta && e.tool === 'Bash' && typeof input.command === 'string' && input.command.trim() !== '' ? commandKey(input.command) : null
    const call = {
      id: e.tool_use_id,
      tool: e.tool,
      label,
      agentId,
      startedAt: now,
      durationMs: null,
      status: 'running' as const,
      ...(command === null ? {} : { command }),
    }

    if (agentId !== undefined) {
      await updateAgent($, agentId, now, ({ held: _held, ...run }) => ({
        ...run,
        finishedAt: null,
        reason: null,
        toolCalls: run.toolCalls + 1,
        running: [...run.running, { id: e.tool_use_id, label }],
        lastActivity: label,
        detail: withCall(detailOf(run), { ...call, agentId: undefined }),
      }))
      startTicking($)
    }

    await update($, live, l =>
      l === null
        ? l
        : {
            ...l,
            toolCalls: isSub ? l.toolCalls : l.toolCalls + 1,
            subagentToolCalls: isSub ? l.subagentToolCalls + 1 : l.subagentToolCalls,
            subagents: isAgent ? l.subagents + 1 : l.subagents,
            byTool: isSub ? l.byTool : { ...l.byTool, [name]: (l.byTool[name] ?? 0) + 1 },
            running: isSub ? l.running : [...l.running, { id: e.tool_use_id, label, ...(isAgent ? { isAgent: true } : {}) }],
            lastActivity: isSub ? l.lastActivity : label,
            detail: withCall(detailOf(l), call),
          },
    )

    const ran = await next(e)
    const failed = ran.deny !== undefined || ran.isError === true
    const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null
    const ended = await $.clock.now()
    const finished = { durationMs: ended - now, status: failed ? ('error' as const) : ('ok' as const), error: failed ? errorText(ran) : undefined }
    const wrote = !failed && WRITE_TOOLS.has(e.tool) && path !== null
    const lines = wrote ? editLines(e.tool, input, ran.result) : null
    const isRead = !failed && e.tool === 'Read' && path !== null
    // A command's writes count though it failed later on; one refused never ran.
    const shell =
      e.tool === 'Bash' && ran.deny === undefined && typeof input.command === 'string'
        ? shellWrites(input.command, await $.session.cwd().catch(() => null))
        : null
    const started = (ran.result as { agentId?: unknown; agentType?: unknown } | undefined) ?? {}
    const startedId = !failed && isAgent && typeof started.agentId === 'string' ? started.agentId : null
    /** What this call adds to a turn's or a run's details once it has run. */
    const ranInto = (d: Detail): Detail => {
      let out = finishCall(d, e.tool_use_id, finished)
      if (path !== null && wrote) out = withFile(out, path, lines)
      if (path !== null && isRead) out = withRead(out, path)
      if (shell !== null) {
        for (const p of shell.paths) out = withFile(out, p, null)
        out = withShellEdits(out, shell.unnamed)
      }
      if (startedId !== null) out = withAgent(out, startedId)
      return out
    }

    await update($, live, l =>
      l === null
        ? l
        : {
            ...l,
            errors: failed ? l.errors + 1 : l.errors,
            running: l.running.filter(r => r.id !== e.tool_use_id),
            detail: ranInto(detailOf(l)),
          },
    )
    if (agentId !== undefined) {
      await updateAgent($, agentId, now, run => {
        const list = !failed && PLAN_TOOLS.has(e.tool) ? applyPlanTool(run.tasks, input, ran.result) : run.tasks
        return {
          ...run,
          errors: failed ? run.errors + 1 : run.errors,
          running: run.running.filter(r => r.id !== e.tool_use_id),
          detail: ranInto(detailOf(run)),
          tasks: list,
          // A task list's change moves the countdown only while no Progress list leads it.
          ...(run.eta === undefined || run.eta.work !== null ? {} : { eta: withReplan(run.eta, taskChange(run.tasks, list)) }),
        }
      })
    }
    if (startedId !== null) {
      await updateAgent($, startedId, now, run => ({
        ...run,
        description: typeof input.description === 'string' ? input.description : run.description,
        type: typeof started.agentType === 'string' ? started.agentType : typeof input.subagent_type === 'string' ? input.subagent_type : run.type,
        parentId: agentId ?? null,
        dispatchedByMain: !isSub,
      }))
    }
    // A foreground command's time is how long it runs; a background one returns at once, and a refused one never ran.
    if (config.eta && command !== null && input.run_in_background !== true && ran.deny === undefined) {
      const ms = ended - now
      if (agentId !== undefined) await updateAgent($, agentId, ended, run => (run.eta === undefined ? run : { ...run, eta: learnCommand(run.eta, command, ms) }))
      else await update($, etaTurn, eta => (eta === null ? eta : learnCommand(eta, command, ms)))
    }
    if (agentId !== undefined && !failed && PLAN_TOOLS.has(e.tool)) await markReport($, agentId, ended)
    if (!isLive) return ran

    if (!failed && tracksPlanTool(e.tool, isSub)) {
      let change: PlanChange | null = null
      await update($, tasks, list => {
        const after = applyPlanTool(list, input, ran.result)
        change = taskChange(list, after)
        return after
      })
      if (config.eta && change !== null) {
        const changed = change
        await update($, etaTurn, eta => (eta === null || eta.work !== null ? eta : withReplan(eta, changed)))
      }
      await markReport($, undefined, ended)
    }
    if (!isSub && ran.deny === undefined) {
      const isApproved = String(e.tool) === EXIT_PLAN_TOOL && !failed
      const nudge = isApproved ? await startOver($, now) : await nudgeOf($)
      if (nudge !== null) return { ...ran, context: [...(ran.context ?? []), nudge] }
    }

    return ran
  }).catch(($, e, next) => next(e)) // an observer: its failure never blocks the call

  // A foreground Agent call answers only when its subagent does: the spawn is where the band learns the main turn waits on it.
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    // An observer past the spawn: its failure must not spawn the agent again.
    try {
      const agentId = started.deny === undefined ? started.agentId : undefined
      const l = await read($, live)
      // The main loop's own Agent call, not a nested subagent's or a plugin's spawn.
      if (agentId !== undefined && e.parentAgentId === undefined && l !== null && l.running.some(r => r.id === e.tool_use_id)) {
        const now = await $.clock.now()
        await updateAgent($, agentId, now, run => ({ ...run, description: e.description, type: e.subagentType, parentId: null, dispatchedByMain: true }))
        startTicking($)
      }
    } catch {
      // the band misses this one; the Agent call's answer marks it still
    }
    return started
  }).catch(($, e, next) => next(e)) // an observer: its failure never blocks the spawn

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const now = await $.clock.now()
      // Answered while the engine still holds it on background work it owns (a shell, say): it goes on once that work ends.
      if (e.reason === 'answer' && HELD.has((await engineStatuses($))?.get(e.agentId) ?? '')) {
        await updateAgent($, e.agentId, now, run => ({
          ...run,
          running: [],
          lastActivity: WAITING_ON_BACKGROUND,
          held: { at: now, durationMs: e.durationMs },
        }))
        startTicking($)
        return next(e)
      }
      await endAgent($, e.agentId, now, e.durationMs, e.reason)
      return next(e)
    }
    await reconcileAgents($)
    const l = await read($, live)
    // A wait already under way from an earlier turn goes on counting from its own start.
    const since = (await read($, waitSince)) ?? l?.startedAt ?? null
    const wait = e.reason === 'answer' ? waitOf(await read($, agents), since, true) : null
    const waiting = wait?.pending ?? 0
    if (waiting === 0) stopTicking()
    await update($, waitSince, () => (waiting === 0 ? null : since))

    const taskList = await read($, tasks)
    const eta = config.eta ? await read($, etaTurn) : null
    // The first estimate against what followed, for a turn that answered with nothing left running.
    const first = e.reason === 'answer' && waiting === 0 ? (eta?.first ?? null) : null
    // After a plan's approval the estimate is the implementation's, and so is the time it is held against.
    const approvedAt = eta?.restart === undefined ? null : eta.startedAt
    const workedMs = approvedAt === null ? e.durationMs : (await $.clock.now()) - approvedAt
    const verdict =
      first === null
        ? null
        : {
            atMs: first.atMs,
            estimatedMs: first.ms,
            lowMs: first.lowMs,
            highMs: first.highMs,
            tookMs: Math.max(0, workedMs - first.atMs),
            source: first.source,
            ...(first.items === undefined ? {} : { items: first.items }),
            ...(eta?.replanned === undefined ? {} : { replanned: eta.replanned }),
            ...(approvedAt === null || l === null ? {} : { plannedMs: approvedAt - l.startedAt }),
            ...(eta?.firstCost === undefined || l === null ? {} : { cost: { ...eta.firstCost, tookUsd: l.cost ?? 0, agentsUsd: l.agentCost ?? 0 } }),
          }
    if (l !== null) {
      const usage = e.usage
      const tokensIn = Math.max(l.tokensIn, usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : 0)
      const tokensOut = Math.max(l.tokensOut, usage?.output_tokens ?? 0)
      await update($, totals, (t): Totals => ({
        turns: t.turns + 1,
        longTurns: t.longTurns + (l.isLong ? 1 : 0),
        totalMs: t.totalMs + e.durationMs,
        toolCalls: t.toolCalls + l.toolCalls + l.subagentToolCalls,
        tokensIn: t.tokensIn + tokensIn,
        tokensOut: t.tokensOut + tokensOut,
        cost: (t.cost ?? 0) + (l.cost ?? 0),
      }))

      if (l.isLong) {
        const done: Summary = {
          reason: e.reason,
          startedAt: l.startedAt,
          durationMs: e.durationMs,
          steps: l.steps,
          toolCalls: l.toolCalls,
          subagentToolCalls: l.subagentToolCalls,
          subagents: l.subagents,
          errors: l.errors,
          topTools: Object.entries(l.byTool)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6),
          files: detailOf(l).files.length,
          tasksDone: taskList.filter(t => t.status === 'completed').length,
          tasksTotal: taskList.length,
          tokensIn,
          tokensCached: Math.max(l.tokensCached, usage?.cache_read_input_tokens ?? 0),
          tokensCacheWrite: Math.max(l.tokensCacheWrite ?? 0, usage?.cache_creation_input_tokens ?? 0),
          tokensOut,
          cost: l.cost ?? 0,
          model: usage?.model ?? l.model,
          detail: detailOf(l),
          ...(eta !== null && eta.fill !== null ? { fill: eta.fill } : {}),
          ...(verdict === null ? {} : { eta: verdict }),
        }
        await update($, summary, () => done)
        // Handed off to a background subagent, the work is not done: the bar keeps what the task list says.
        scene.palette = waiting > 0 ? ACCENT : e.reason === 'answer' ? DONE : e.reason === 'aborted' ? WARN : FAIL
        scene.target =
          e.reason === 'answer' && waiting === 0 ? 1 : wait !== null && wait.total > 1 ? wait.fill : (eta?.fill ?? planProgress(taskList) ?? scene.shown)
        scene.finishFrom = scene.shown
        scene.finishFrames = 0
        scene.isFinishing = true
        scene.jump = null
        startFrames($)
      } else {
        stopFrames()
      }
    }
    if (eta !== null) {
      const row = first === null || verdict === null ? null : logRowOf(first, verdict.tookMs, await $.clock.now(), verdict.cost)
      // An item still listed when Claude answered was in progress until the closing round: learned with the rest.
      const detail = detailOf(l)
      const learned =
        l !== null && e.reason === 'answer' && waiting === 0
          ? learnOpenTop(eta, closingAt(detail), paceOf(detail, eta.runs), history.sizes)
          : eta
      const ended = l === null ? learned : withSamples(learned, detail, false)
      await flush($, ended.pending, e.reason === 'aborted', row)
      // Waiting on subagents, the countdown goes on with theirs; otherwise it is done with.
      await update($, etaTurn, x => (x === null || waiting === 0 ? null : { ...x, pending: emptyPending() }))
    }
    let last: Live | null = null
    await update($, live, now => {
      last = now
      return null
    })
    // What a background subagent spent while this hook was at work, past what it counted for the turn.
    if (l !== null && last !== null) await countLate($, l, last)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // The band is raised on the terminal and the desktop alone.
    if (e.surface !== 'terminal' && e.surface !== 'desktop') return next(e)
    const isTerminal = e.surface === 'terminal'
    // `isCollapsed` is absent on hosts from before the band could collapse.
    if (e.props.isCollapsed === true) collapsedOn.add(e.surface)
    else collapsedOn.delete(e.surface)
    /** No band of ours on the terminal: the frame loop has nothing to paint. */
    const none = () => {
      if (isTerminal) sceneOf($, null, { isMoving: false })
      return next(e)
    }
    if (e.props.hasSurvey) return none()

    await read($, tick) // redraw each second for the clock
    const { Box, Text, Button } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns)
    const opened = await read($, openStat)
    const isAll = await read($, showAll)
    const isFolded = await read($, showFolded)
    const isAllSteps = await read($, showAllSteps)
    const openRunId = await read($, openAgent)
    const tier = tierOf(e.props.bodyColumns)
    const marks = e.surface === 'terminal' ? terminalMarks($.ui.resolve(e), width) : desktopMarks($.ui.resolve(e))
    // The desktop's icons; null on the terminal, whose rows keep their glyphs and spacing as they always were.
    const icon = marks.icon

    /** The head row: a mark, the title in `color`, and what is on the right (a failure, a count, the clock), if anything. */
    const headRow = (lead: JSX.Element, title: string, color: Color, meta: string | null, truncate = true, alert: Stat | null = null) =>
      alert !== null ? (
        // A failure is status, not a count: it sits opposite the title, before the clock, as a button that opens the failed calls.
        <Box key="head-row" flexDirection="row" justifyContent="space-between" alignItems="center" width={marks.rowWidth} columnGap={2}>
          <Box flexDirection="row" alignItems="center" columnGap={icon === null ? 0 : 'xs'} flexShrink={1}>
            {lead}
            {icon === null ? (
              <Text bold color={color} wrap="truncate-end">
                {' '}
                {title}
              </Text>
            ) : (
              <Text weight="semibold" color={color} wrap="truncate-end">
                {title}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" alignItems="center" columnGap={2} flexShrink={0}>
            {statButton(alert)}
            {meta !== null &&
              (icon === null ? (
                <Text dimColor>{meta}</Text>
              ) : (
                <Text size="footnote" dimColor tabular>
                  {meta}
                </Text>
              ))}
          </Box>
        </Box>
      ) : icon === null ? (
        <Box key="head-row" flexDirection="row" justifyContent="space-between" width={marks.rowWidth}>
          <Box flexDirection="row" flexShrink={1}>
            {lead}
            {truncate ? (
              <Text bold color={color} wrap="truncate-end">
                {' '}
                {title}
              </Text>
            ) : (
              <Text bold color={color}>
                {' '}
                {title}
              </Text>
            )}
          </Box>
          {/* The meta keeps its width and a cell from the title: the title is what gets cut, never the clock wrapped under it. */}
          {meta !== null && (
            <Box flexShrink={0} marginLeft={1}>
              <Text dimColor>{meta}</Text>
            </Box>
          )}
        </Box>
      ) : (
        <Box key="head-row" flexDirection="row" justifyContent="space-between" alignItems="center" width="100%" columnGap={2}>
          <Box flexDirection="row" alignItems="center" columnGap="xs" flexShrink={1}>
            {lead}
            <Text weight="semibold" color={color} wrap="truncate-end">
              {title}
            </Text>
          </Box>
          {meta !== null && (
            <Box flexShrink={0}>
              <Text size="footnote" dimColor tabular>
                {meta}
              </Text>
            </Box>
          )}
        </Box>
      )

    /** What the loop is doing right now, under the stats. */
    const runningRow = (text: string) =>
      icon === null ? (
        <Text key="running" dimColor wrap="truncate-end">
          ↳ {text}
        </Text>
      ) : (
        <Box key="running" flexDirection="row" alignItems="center" columnGap="xs" width="100%">
          {icon('running-icon', 'running', undefined)}
          <Box flexShrink={1}>
            <Text size="footnote" dimColor wrap="truncate-end">
              {text}
            </Text>
          </Box>
        </Box>
      )

    /**
     * One row per subagent waited on, in the `space` rows left under the band: its mark, its row text, and what it is doing now,
     * dim and cut first. Those that do not fit are counted: the finished ones on a `✓ N done` row, the running ones on a `+N more` row.
     * A row with steps is a Button that lists them under it, or folds them again; one is open at a time. Its steps are counted
     * before the others fold, so those fold first, and the open row itself is never folded away.
     */
    const agentRowsOf = (runs: readonly AgentRun[], space: number, now: number) => {
      const openRun = runs.find(run => run.id === openRunId)
      const openList = openRun === undefined ? [] : agentList(openRun, config.eta).list
      const windowRows = (w: ReturnType<typeof stepWindow>) => w.count + (w.above > 0 ? 1 : 0) + (w.below > 0 ? 1 : 0)
      const wanted = openList.length === 0 ? 0 : windowRows(stepWindow(openList, MAX_TASK_ROWS))
      const keep = openList.length === 0 ? null : openRunId
      // The other subagents keep a row at least, their own or a count of them, so none goes uncounted.
      const room = keep === null ? space : Math.min(space, Math.max(runs.length > 1 ? 2 : 1, space - wanted))
      const { shown, doneFolded, moreFolded } = foldAgents(runs, room, keep)
      // The steps get what the rows left, a row fewer at a time until they and their counts fit.
      const stepSpace = space - shown.length - (doneFolded > 0 ? 1 : 0) - (moreFolded > 0 ? 1 : 0)
      let stepRoom = Math.min(MAX_TASK_ROWS, stepSpace)
      let steps = stepWindow(openList, stepRoom)
      while (stepRoom > 0 && windowRows(steps) > stepSpace) steps = stepWindow(openList, --stepRoom)
      const narrow = tier === 'narrow'
      const out: JSX.Element[] = []
      const fold = (key: string, text: string) =>
        icon === null ? (
          <Text key={key} dimColor wrap="truncate-end">
            {text}
          </Text>
        ) : (
          <Text key={key} size="footnote" dimColor wrap="truncate-end">
            {text.trim()}
          </Text>
        )
      if (doneFolded > 0) out.push(fold('agents-done', `  ✓ ${doneFolded} done`))
      const t = Date.now()
      // Each running row pings a little after the one above it, so they ping in turn rather than together.
      let pinging = 0
      for (const run of shown) {
        const line = agentLine(run, { now, eta: config.eta, narrow })
        const color: Color = line.state === 'running' ? 'claude' : line.state === 'answer' ? 'success' : line.state === 'aborted' ? 'warning' : 'error'
        const activity = line.activity === null ? null : ` ↳ ${line.activity}`
        const isLive = line.state === 'running'
        // Each part as the band draws its stats: the name strong while it runs, numbers bright and units dim, the bar's fill in the
        // state's color, the countdown in the accent (amber while it has just grown).
        const parts = line.parts.map((p, i) => {
          const key = `p${i}`
          switch (p.tone) {
            case 'name':
              return isLive ? (
                <Text key={key} bold={icon === null} weight={icon === null ? undefined : 'semibold'}>
                  {p.text}
                </Text>
              ) : (
                <Text key={key}>{p.text}</Text>
              )
            case 'value':
              return <Text key={key}>{p.text}</Text>
            case 'barOn':
              return (
                <Text key={key} color={color}>
                  {p.text}
                </Text>
              )
            case 'eta':
              return (
                <Text key={key} color="claude">
                  {p.text}
                </Text>
              )
            case 'up':
              return (
                <Text key={key} color="warning">
                  {p.text}
                </Text>
              )
            default:
              return (
                <Text key={key} dimColor>
                  {p.text}
                </Text>
              )
          }
        })
        const ping = isLive ? { key: `agent-ping-${run.id}`, phase: PING_STAGGER_MS * pinging++ } : null
        // The row's text presses, not its mark: a Button holds no Raster. Only a subagent with steps has any to open.
        const hasSteps = agentList(run, config.eta).list.length > 0
        const pressable = (text: JSX.Element) =>
          hasSteps ? (
            <Button key={`agent-open-${run.id}`} plain onPress={() => void update($, openAgent, now => (now === run.id ? null : run.id))}>
              {text}
            </Button>
          ) : (
            text
          )
        if (icon === null && ping !== null) {
          scene.pings.push(ping)
          out.push(
            <Box key={`agent-${run.id}`} flexDirection="row">
              <Text>{'  '}</Text>
              {marks.ping(ping.key, ACCENT, t, ping.phase)}
              <Text>{' '}</Text>
              {pressable(
                <Text key="row" wrap="truncate-end">
                  {parts}
                  {activity !== null && <Text dimColor>{activity}</Text>}
                </Text>,
              )}
            </Box>,
          )
        } else if (icon === null) {
          const glyph = line.state === 'answer' ? '✓' : line.state === 'aborted' ? '■' : '✗'
          out.push(
            <Box key={`agent-${run.id}`} flexDirection="row">
              <Text color={color}>{`  ${glyph} `}</Text>
              {pressable(
                <Text key="row" wrap="truncate-end">
                  {parts}
                  {activity !== null && <Text dimColor>{activity}</Text>}
                </Text>,
              )}
            </Box>,
          )
        } else {
          const name: IconName = line.state === 'running' ? 'active' : line.state === 'answer' ? 'done' : line.state === 'aborted' ? 'stopped' : 'failed'
          out.push(
            <Box key={`agent-row-${run.id}`} flexDirection="row" alignItems="center" columnGap="xs" width="100%">
              {ping !== null ? marks.ping(ping.key, ACCENT, t, ping.phase) : icon(`agent-icon-${run.id}`, name, color, ICON_PX)}
              <Box flexShrink={1}>
                {pressable(
                  <Text key="row" wrap="truncate-end">
                    {parts}
                    {activity !== null && <Text size="footnote" dimColor>{activity}</Text>}
                  </Text>,
                )}
              </Box>
            </Box>,
          )
        }
        if (run.id === keep && steps.count > 0) out.push(...agentStepRows(run.id, openList, steps))
      }
      if (moreFolded > 0) out.push(fold('agents-more', `    +${moreFolded} more`))
      return out
    }

    /**
     * An open subagent's steps under its row, indented a level: the window `w` of `list`, with plain counts for those cut off above
     * and below. Its step in progress breathes on the terminal, as the band's own does.
     */
    const agentStepRows = (id: string, list: readonly Task[], w: ReturnType<typeof stepWindow>) => {
      const out: JSX.Element[] = []
      const count = (key: string, text: string) =>
        icon === null ? (
          <Text key={key} dimColor wrap="truncate-end">
            {`      ${text}`}
          </Text>
        ) : (
          <Box key={key} paddingLeft={4}>
            <Text size="footnote" dimColor wrap="truncate-end">
              {text}
            </Text>
          </Box>
        )
      if (w.above > 0) out.push(count(`agent-steps-earlier-${id}`, `+${w.above} done`))
      for (const task of list.slice(w.start, w.start + w.count)) {
        const isDone = task.status === 'completed'
        const isActive = task.status === 'in_progress'
        const key = `agent-step-${id}-${task.id}`
        if (icon !== null) {
          out.push(
            <Box key={key} flexDirection="row" alignItems="center" columnGap="xs" paddingLeft={2} width="100%">
              {icon(`${key}-icon`, isDone ? 'done' : isActive ? 'active' : 'pending', isDone ? 'success' : isActive ? 'claude' : undefined, SMALL_ICON_PX)}
              <Box flexShrink={1}>
                {isActive ? (
                  <Text size="footnote" weight="semibold" wrap="truncate-end">
                    {task.subject}
                  </Text>
                ) : (
                  <Text size="footnote" dimColor wrap="truncate-end">
                    {task.subject}
                  </Text>
                )}
              </Box>
            </Box>,
          )
        } else if (isActive) {
          const breathKey = `agent-step-breath-${id}`
          scene.breaths.push(breathKey)
          out.push(
            <Box key={key} flexDirection="row">
              <Text>{'    '}</Text>
              {marks.breath(breathKey, ACCENT, Date.now())}
              <Text wrap="truncate-end">{` ${task.subject}`}</Text>
            </Box>,
          )
        } else {
          out.push(
            <Text key={key} wrap="truncate-end" dimColor>
              <Text color={isDone ? 'success' : 'inactive'}>{isDone ? '    ✓ ' : '    ○ '}</Text>
              {task.subject}
            </Text>,
          )
        }
      }
      if (w.below > 0) out.push(count(`agent-steps-more-${id}`, `+${w.below} more`))
      return out
    }

    /**
     * A step list in the `space` rows left under the band, at most `MAX_TASK_ROWS` of them until a cut-off count is pressed, keeping
     * the active step in view. The steps cut off above it are counted on a `+N done` row before it, those below on a `+N more` row
     * after it; either opens the whole list, which a `show fewer` row folds again. A row with a trail (its estimate) ends with it. On
     * the terminal the active step's mark breathes: `breath` names its Raster key and the band's time.
     */
    const stepRowsOf = (list: readonly Task[], space: number, trails: Readonly<Record<string, string>>, breath: { key: string; t: number }) => {
      const out: JSX.Element[] = []
      const canFold = isAllSteps && list.length > MAX_TASK_ROWS
      // Open, the list keeps a row for its `show fewer`.
      const room = canFold ? space - 1 : Math.min(MAX_TASK_ROWS, space)
      const { start, count, above, below } = stepWindow(list, room)
      if (count === 0) return out
      const visible = list.slice(start, start + count)
      const overflow = (key: 'earlier' | 'more', text: string) => {
        const shown = isAllSteps ? text : icon === null ? `${text} ▸ show all` : `${text} · Show all`
        const label =
          icon === null ? (
            `    ${shown}`
          ) : (
            <Text size="footnote" dimColor>
              {shown}
            </Text>
          )
        // Already open, the band has no more room to give: the count is only a count.
        return isAllSteps ? (
          <Text key={`steps-${key}`} dimColor>
            {label}
          </Text>
        ) : (
          <Button key={`steps-${key}`} plain dimColor onPress={() => void update($, showAllSteps, () => true)}>
            {label}
          </Button>
        )
      }
      if (above > 0) out.push(overflow('earlier', `+${above} done`))
      if (icon !== null) {
        for (const task of visible) {
          const isDone = task.status === 'completed'
          const isActive = task.status === 'in_progress'
          const trail = trails[task.id]
          out.push(
            <Box key={`task-row-${task.id}`} flexDirection="row" justifyContent="space-between" alignItems="center" width="100%" columnGap={2}>
              <Box flexDirection="row" alignItems="center" columnGap="xs" flexShrink={1}>
                {icon(`task-icon-${task.id}`, isDone ? 'done' : isActive ? 'active' : 'pending', isDone ? 'success' : isActive ? 'claude' : undefined, ICON_PX)}
                {isActive ? (
                  <Text weight="semibold" wrap="truncate-end">
                    {task.subject}
                  </Text>
                ) : (
                  <Text dimColor wrap="truncate-end">
                    {task.subject}
                  </Text>
                )}
              </Box>
              {trail !== undefined && (
                <Text size="footnote" dimColor tabular>
                  {trail}
                </Text>
              )}
            </Box>,
          )
        }
      } else {
        for (const task of visible) {
          const isDone = task.status === 'completed'
          const isActive = task.status === 'in_progress'
          if (isActive) scene.breaths.push(breath.key)
          const row = isActive ? (
            <Box key={`task-${task.id}`} flexDirection="row">
              <Text>{'  '}</Text>
              {marks.breath(breath.key, ACCENT, breath.t)}
              <Text bold wrap="truncate-end">
                {` ${task.subject}`}
              </Text>
            </Box>
          ) : (
            <Text key={`task-${task.id}`} wrap="truncate-end" dimColor strikethrough={false}>
              <Text color={isDone ? 'success' : 'inactive'}>{isDone ? '  ✓ ' : '  ○ '}</Text>
              {task.subject}
            </Text>
          )
          const trail = trails[task.id]
          out.push(
            trail === undefined ? (
              row
            ) : (
              <Box key={`task-row-${task.id}`} flexDirection="row" justifyContent="space-between" width={marks.rowWidth}>
                <Box flexShrink={1}>{row}</Box>
                <Box flexShrink={0}>
                  <Text dimColor>{` ${trail}`}</Text>
                </Box>
              </Box>
            ),
          )
        }
      }
      if (below > 0) out.push(overflow('more', `+${below} more`))
      if (canFold) {
        out.push(
          <Button key="steps-fewer" plain dimColor onPress={() => void update($, showAllSteps, () => false)}>
            {icon === null ? '    ▴ show fewer' : 'Show fewer'}
          </Button>,
        )
      }
      return out
    }

    /** Each listed item's estimate, as its row's trail. */
    const trailsOf = (items: readonly { key: string; ms: number }[] | undefined) => Object.fromEntries((items ?? []).map(item => [item.key, etaValue(item.ms)]))

    /**
     * One stat as a Button that opens its details under the row, or closes them when they are open: its number at full strength, its
     * unit dim. `glyph` false leaves out its icon (a ledger row's label names it); `unit` false its unit, where it has a number.
     */
    const statButton = (stat: Stat, look: { glyph?: boolean; unit?: boolean } = {}) => {
      const isOpen = opened === stat.kind
      const iconColor = stat.color ?? (isOpen ? 'claude' : undefined)
      const showGlyph = look.glyph ?? true
      const showUnit = (look.unit ?? true) || stat.value === null
      const press = () => {
        void update($, showAll, () => false)
        void update($, openStat, now => (now === stat.kind ? null : stat.kind))
      }
      const small = icon === null ? undefined : ('footnote' as const)
      // A colored count (a failure) is drawn in its color whole; else its unit is dim, at full strength while its details are open.
      const label: JSX.Element[] = []
      if (stat.value !== null) {
        label.push(
          <Text key={`value-${stat.kind}`} size={small} color={stat.color} weight={stat.isStrong === true ? 'bold' : undefined}>
            {stat.value}
          </Text>,
        )
      }
      if (showUnit && stat.unit !== '') {
        const text = stat.value === null ? stat.unit : ` ${stat.unit}`
        label.push(
          stat.color !== undefined ? (
            <Text key={`unit-${stat.kind}`} size={small} color={stat.color}>
              {text}
            </Text>
          ) : (
            <Text key={`unit-${stat.kind}`} size={small} dimColor={!isOpen}>
              {text}
            </Text>
          ),
        )
      }
      if (stat.lines !== undefined) {
        label.push(
          <Text key="added" size={small} color="success">{` +${stat.lines.added}`}</Text>,
          <Text key="removed" size={small} color="error">{` −${stat.lines.removed}`}</Text>,
        )
      }
      if (icon !== null) {
        return (
          <Box key={`stat-box-${stat.kind}`} flexDirection="row" alignItems="center" columnGap="xs" flexShrink={0}>
            {showGlyph && icon(`stat-icon-${stat.kind}`, stat.kind, iconColor)}
            <Button key={`stat-${stat.kind}`} plain onPress={press}>
              {label}
            </Button>
            {isOpen && icon(`stat-open-${stat.kind}`, 'open', 'claude', 11)}
          </Box>
        )
      }
      const parts: JSX.Element[] = []
      if (showGlyph) {
        parts.push(
          iconColor === undefined ? (
            <Text key="icon" dimColor>{`${ICONS[stat.kind]} `}</Text>
          ) : (
            <Text key="icon" color={iconColor}>{`${ICONS[stat.kind]} `}</Text>
          ),
        )
      }
      parts.push(...label)
      if (isOpen) parts.push(<Text key="open" color="claude">{' ▾'}</Text>)
      return (
        <Box key={`stat-box-${stat.kind}`} flexShrink={0}>
          <Button key={`stat-${stat.kind}`} plain onPress={press}>
            {parts}
          </Button>
        </Box>
      )
    }

    /** The button a narrow band folds its last counts behind; pressed, it opens them on a row of their own, or closes that row. */
    const moreButton = (count: number, tier: Tier) => {
      const press = () => {
        void update($, showFolded, now => !now)
        // Closing the row closes a folded count's details too: nothing would be left to press them shut.
        if (isFolded) void update($, openStat, now => (now !== null && FOLDS[tier].includes(now) ? null : now))
      }
      const text = isFolded ? (tier === 'narrow' ? '▴' : '▴ fewer') : tier === 'narrow' ? `⋯ ${count}` : `⋯ ${count} more`
      return (
        <Box key="stat-box-more" flexShrink={0}>
          <Button key="stat-more" plain dimColor onPress={press}>
            {icon === null ? text : <Text size="footnote">{text}</Text>}
          </Button>
        </Box>
      )
    }

    /**
     * The live row: the work on the left in its fixed order, the cost on the right where the bar's label ends. What the width folds sits
     * behind one `⋯ N more` button, and on a row of its own, units and all, while that is open. Returns the rows and the stats they draw.
     */
    const statsRows = (key: string, { work, cost }: LiveStats, tier: Tier): { rows: JSX.Element[]; drawn: Stat[] } => {
      const folds = FOLDS[tier]
      const shown = work.filter(s => !folds.includes(s.kind))
      const folded = work.filter(s => folds.includes(s.kind))
      const look = { unit: tier !== 'narrow' }
      const rows = [
        <Box key={key} flexDirection="row" justifyContent="space-between" columnGap={2} width={marks.rowWidth}>
          <Box key={`${key}-work`} flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={1}>
            {shown.map(s => statButton(s, look))}
            {folded.length > 0 && moreButton(folded.length, tier)}
          </Box>
          {cost !== null && (
            <Box key={`${key}-cost`} flexDirection="row" flexShrink={0}>
              {statButton(cost)}
            </Box>
          )}
        </Box>,
      ]
      const isOpenRow = isFolded && folded.length > 0
      if (isOpenRow) {
        rows.push(
          <Box key={`${key}-folded`} flexDirection="row" flexWrap="wrap" columnGap={2} width={marks.rowWidth}>
            {folded.map(s => statButton(s))}
          </Box>,
        )
      }
      return { rows, drawn: [...shown, ...(isOpenRow ? folded : []), ...(cost === null ? [] : [cost])] }
    }

    /** The open stat's details, when this band draws that stat. */
    const detailRowsOf = (items: readonly (Stat | false)[], src: DetailSource, room: number) => {
      if (opened === null || !items.some(item => item !== false && item.kind === opened)) return []
      // Pressing a `+N earlier` row lifts the cap: the list takes whatever room the band has.
      const lines = detailLines(opened, src, isAll ? room : Math.min(MAX_DETAIL_ROWS, room))
      const rows = lines.map(line => detailRow(line))
      if (isAll && lines.length > MAX_DETAIL_ROWS) {
        rows.push(
          <Button key="detail-fewer" plain dimColor onPress={() => void update($, showAll, () => false)}>
            {icon === null ? '  ▴ show fewer' : 'Show fewer'}
          </Button>,
        )
      }
      return rows
    }

    /** A detail row on the desktop: its status as an icon, its text in the band's small size, and the columns the terminal pads apart joined by dots. */
    const desktopDetailRow = (line: DetailLine, draw: NonNullable<Marks['icon']>) => {
      if (line.isMore === true && !isAll) {
        return (
          <Button key={`detail-${line.key}`} plain dimColor onPress={() => void update($, showAll, () => true)}>
            {`${line.text} · Show all`}
          </Button>
        )
      }
      const name = line.glyph === undefined ? undefined : GLYPH_ICONS[line.glyph]
      const parts: (string | JSX.Element)[] = [line.text.trimEnd().replace(/ {3}/g, ' · ')]
      if (line.lines !== undefined) {
        parts.push(' ', <Text key="added" color="success">{`+${line.lines.added}`}</Text>, ' ', <Text key="removed" color="error">{`−${line.lines.removed}`}</Text>)
      }
      if (line.trail !== undefined) parts.push(<Text key="trail" dimColor>{` · ${line.trail}`}</Text>)
      return (
        <Box key={`detail-${line.key}`} flexDirection="row" alignItems="center" columnGap="xs" paddingLeft={2} width="100%">
          {name !== undefined
            ? draw(`detail-icon-${line.key}`, name, line.color)
            : line.glyph !== undefined && (
                <Text size="footnote" tabular color={line.color ?? 'inactive'}>
                  {line.glyph}
                </Text>
              )}
          <Box flexShrink={1}>
            {line.isNote ? (
              <Text size="footnote" dimColor wrap="truncate-end">
                {parts}
              </Text>
            ) : (
              <Text size="footnote" wrap="truncate-end">
                {parts}
              </Text>
            )}
          </Box>
        </Box>
      )
    }

    const detailRow = (line: DetailLine) => {
      if (icon !== null) return desktopDetailRow(line, icon)
      const parts: (string | JSX.Element)[] = ['  ']
      if (line.glyph !== undefined) {
        parts.push(line.color === undefined ? `${line.glyph} ` : <Text key="glyph" color={line.color}>{`${line.glyph} `}</Text>)
      }
      parts.push(line.text)
      if (line.lines !== undefined) {
        parts.push('  ', <Text key="added" color="success">{`+${line.lines.added}`}</Text>, ' ', <Text key="removed" color="error">{`−${line.lines.removed}`}</Text>)
      }
      if (line.trail !== undefined) parts.push(<Text key="trail" dimColor>{`  ${line.trail}`}</Text>)
      if (line.isMore === true && !isAll) {
        return (
          <Button key={`detail-${line.key}`} plain dimColor onPress={() => void update($, showAll, () => true)}>
            {`  ${line.text} ▸ show all`}
          </Button>
        )
      }
      return line.isNote ? (
        <Text key={`detail-${line.key}`} dimColor wrap="truncate-end">
          {parts}
        </Text>
      ) : (
        <Text key={`detail-${line.key}`} wrap="truncate-end">
          {parts}
        </Text>
      )
    }

    // A subagent's transcript in view: its own run, never the main conversation's.
    const viewed = e.props.view.agentId
    if (viewed !== undefined) {
      const run = (await read($, agents)).find(a => a.id === viewed)
      if (run === undefined) return none()
      const below = await next(e)
      const maxRows = Math.max(1, e.props.maxRows - (below == null ? 0 : 2))
      const now = await $.clock.now()
      const t = Date.now()
      const isDone = !isRunning(run)
      const runEta = config.eta ? run.eta : undefined
      const work = runEta?.work ?? null
      // Claude Code draws no list for a subagent: its band lists its tasks, or its reports when it keeps no tasks.
      const usesWork = work !== null && run.tasks.length === 0
      const list = usesWork ? workTasks(work) : run.tasks
      const progress = isDone && run.reason === 'answer' ? 1 : config.eta ? (runEta?.fill ?? null) : planProgress(list)
      const palette = !isDone ? ACCENT : run.reason === 'answer' ? DONE : run.reason === 'aborted' ? WARN : FAIL
      const color = !isDone ? 'claude' : run.reason === 'answer' ? 'success' : run.reason === 'aborted' ? 'warning' : 'error'
      const current = list.find(task => task.status === 'in_progress')
      const named = current === undefined ? undefined : usesWork ? capitalize(current.subject) : (current.activeForm ?? current.subject)
      const headline = isDone
        ? run.reason === 'answer'
          ? 'Subagent complete'
          : run.reason === 'aborted'
            ? 'Subagent interrupted'
            : 'Subagent ended with an error'
        : (named ?? run.running[run.running.length - 1]?.label ?? run.lastActivity ?? 'Starting')
      const elapsed = isDone ? (run.durationMs ?? (run.finishedAt ?? now) - run.startedAt) : now - run.startedAt
      const doneCount = list.filter(task => task.status === 'completed').length
      const barWidth = Math.max(12, width - BAR_SLACK)
      const isUp = !isDone && isGrowing(runEta?.upUntil, now)
      const note = isDone ? null : noteOf(runEta, now)
      // Running with the countdown on, the label counts down; finished, or without it, it is the share done.
      // A fill paced by time is no share, so with the countdown on only an answer names one.
      const label =
        config.eta && !isDone
          ? countdownLabel(runEta?.last ?? null, isUp, isTerminal, barWidth, note)
          : progress === null || (config.eta && run.reason !== 'answer')
            ? ''
            : pctLabel(progress)
      const labelColor = label === '' ? MUTED : isUp ? WARN.base : note?.isDown ? DONE.base : palette.base
      // On the desktop its jump steps on with each redraw; on the terminal the frame loop moves it on between them too.
      const jump = isDone ? null : jumpOf(runEta, now)
      if (isTerminal) {
        const frame = (ft: number): Frame[] => {
          const change = jump === null ? null : changeSpan(jump, jump.ageMs + (ft - t), palette)
          return [
            { key: AGENT_BAR_KEY, cells: barCells(barWidth, progress, ft, palette, { shimmer: true, label, labelColor, change }) },
            { key: AGENT_SPINNER_KEY, cells: spinnerCells(ft, palette) },
          ]
        }
        sceneOf($, e.requestId, isDone ? { isMoving: false } : { isMoving: true, agentFrame: frame })
      }
      const detail = detailOf(run)
      const counts = liveStats(run, detail, tier, run.steps > 0, isDone ? null : forecastOf(runEta, run.cost ?? 0))
      const statRows = statsRows('stats', counts, tier)
      const src: DetailSource = {
        detail,
        agents: [],
        tasks: list,
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        model: null,
        now,
        columns: width,
      }
      const mark = !isDone ? null : run.reason === 'answer' ? '✓' : run.reason === 'aborted' ? '■' : '✗'

      const rows = [
        headRow(
          mark === null ? marks.spinner(AGENT_SPINNER_KEY, palette, t) : marks.mark(AGENT_SPINNER_KEY, mark, palette),
          headline,
          color,
          tier === 'narrow'
            ? duration(elapsed)
            : `${agentName(run)} · ${list.length > 0 ? `${doneCount}/${list.length} ${usesWork ? 'items' : 'tasks'} · ` : ''}${duration(elapsed)}`,
          true,
          counts.alert,
        ),
        <Box key="bar-row" flexDirection="row" width={marks.rowWidth} flexShrink={0}>
          {marks.bar(AGENT_BAR_KEY, barWidth, progress, t, palette, { shimmer: !isDone, label, labelColor, jump })}
        </Box>,
        ...statRows.rows,
      ]
      rows.push(...detailRowsOf([...statRows.drawn, counts.alert ?? false], src, maxRows - rows.length - 1))
      if (!isDone && run.running.length > 1) {
        rows.push(runningRow(`${plural(run.running.length, 'call')} running: ${run.running.map(r => r.label).join(', ')}`))
      } else if (!isDone && current !== undefined && run.lastActivity !== null) {
        rows.push(runningRow(run.lastActivity))
      }
      // Claude Code draws no list for a subagent, so its band lists it unless step rows are off.
      if (stepRows !== 'never') rows.push(...stepRowsOf(list, maxRows - rows.length - 1, usesWork ? trailsOf(runEta?.items) : {}, { key: AGENT_BREATH_KEY, t }))

      return (
        <Box flexDirection="column">
          {below}
          {rows.slice(0, Math.max(1, maxRows))}
        </Box>
      )
    }

    const l = await read($, live)
    const s = await read($, summary)
    const taskList = await read($, tasks)

    const now = await $.clock.now()
    const showLive = l !== null && l.isLong
    const showSummary = !showLive && s !== null && !e.props.isWorking
    // With neither, a wait on background subagents still gets the band once it has run as long as a turn needs to: after a quick
    // hand-off, and through Claude's short turns between their answers. Two or more are a known list of work, as a plan of two is.
    const since = showLive || showSummary ? null : await read($, waitSince)
    const waited = since === null ? null : waitOf(await read($, agents), since, true)
    const wave = waited === null || now - since! < (waited.total >= 2 ? SHOW_WITH_PLAN_AFTER_MS : SHOW_AFTER_MS) ? null : waited
    if (!showLive && !showSummary && wave === null) return none()

    // Another mod's band beneath this one (factory-floor's strip, say) stays visible, drawn above ours.
    const below = await next(e)
    const maxRows = Math.max(1, e.props.maxRows - (below == null ? 0 : 2))

    const t = Date.now()

    const barWidth = Math.max(12, width - BAR_SLACK)

    if (wave !== null && since !== null) {
      const label = wave.longest === null ? '' : countdownLabel(wave.longest, false, isTerminal, barWidth)
      // The frame loop shimmers it; its fill steps to each share done, since Claude's short turns between answers start the bar anew.
      if (isTerminal) {
        Object.assign(scene, { barWidth, target: wave.fill, shown: wave.fill ?? scene.shown, palette: ACCENT, showPct: false, label, labelColor: ACCENT.base, jump: null })
        sceneOf($, e.requestId, { isMoving: true, spins: true })
      }
      return (
        <Box flexDirection="column">
          {below}
          {headRow(
            marks.spinner(SPINNER_KEY, ACCENT, t),
            `Waiting for ${plural(wave.pending, 'subagent')}`,
            'claude',
            `${waitCount(wave)} · ${duration(now - since)}`,
          )}
          <Box key="bar-row" flexDirection="row" width={marks.rowWidth} flexShrink={0}>
            {marks.bar(BAR_KEY, barWidth, wave.fill, t, ACCENT, { shimmer: true, label, labelColor: ACCENT.base })}
          </Box>
          {agentRowsOf(wave.runs, maxRows - 2, now)}
        </Box>
      )
    }

    if (showLive) {
      const eta = config.eta ? await read($, etaTurn) : null
      // Blocked on its own Agent calls alone, the turn waits on its subagents: the bar follows them instead.
      const wait = l.running.length > 0 && l.running.every(r => r.isAgent === true) ? waitOf(await read($, agents), l.startedAt, false) : null
      // With the countdown on, the bar follows its fill; without it, the share of the task list done.
      const progress = wait !== null ? wait.fill : config.eta ? (eta?.fill ?? null) : planProgress(taskList)
      const isUp = wait === null && isGrowing(eta?.upUntil, now)
      const note = wait === null ? noteOf(eta, now) : null
      // With nothing to measure the bar goes unlabelled: the head row already shows the clock.
      const label =
        wait !== null
          ? wait.longest === null
            ? ''
            : countdownLabel(wait.longest, false, isTerminal, barWidth)
          : !config.eta
            ? progress === null
              ? ''
              : pctLabel(progress)
            : countdownLabel(eta?.last ?? null, isUp, isTerminal, barWidth, note)
      const labelColor = label === '' ? MUTED : isUp ? WARN.base : note?.isDown ? DONE.base : ACCENT.base
      // A last live draw can land after the turn ended: it must not repaint the finish orange.
      if (isTerminal && !scene.isFinishing) {
        scene.target = progress
        scene.palette = ACCENT
        scene.showPct = !config.eta && progress !== null
        scene.label = label
        scene.labelColor = labelColor
        // A jump not yet taken in: given back, the bar drops at once and the span drains after it; gained, the bar eases up and the span glows.
        const rebase = wait === null ? eta?.rebase : undefined
        if (rebase !== undefined && rebase.at !== scene.rebaseAt) {
          scene.rebaseAt = rebase.at
          if (progress !== null && now - rebase.at < CHANGE_MS) {
            scene.jump = { from: scene.shown, to: progress, t0: t - (now - rebase.at) }
            if (progress < scene.shown) scene.shown = progress
          }
        }
      }
      const jump = isTerminal ? sceneJump(t) : wait === null ? jumpOf(eta, now) : null
      if (isTerminal) {
        scene.barWidth = barWidth
        sceneOf($, e.requestId, { isMoving: true, spins: true })
      }

      const work = eta?.work ?? null
      // Claude Code draws no list for Claude's reports, so the band lists them, unless a task list has the rows.
      const usesWork = work !== null && taskList.length === 0
      const list = usesWork ? workTasks(work) : taskList
      const unit = usesWork ? 'items' : 'tasks'
      const current = list.find(task => task.status === 'in_progress')
      const named = current === undefined ? undefined : usesWork ? capitalize(current.subject) : (current.activeForm ?? current.subject)
      const headline =
        wait !== null ? `Waiting for ${plural(wait.pending, 'subagent')}` : (named ?? l.running[l.running.length - 1]?.label ?? l.lastActivity ?? 'Thinking')
      const done = list.filter(task => task.status === 'completed').length
      const detail = detailOf(l)
      const counts = liveStats(l, detail, tier, true, forecastOf(eta, l.cost ?? 0))
      const statRows = statsRows('stats', counts, tier)
      const src: DetailSource = {
        detail,
        agents: await read($, agents),
        tasks: list,
        tokensIn: l.tokensIn,
        tokensOut: l.tokensOut,
        tokensCached: l.tokensCached,
        tokensCacheWrite: l.tokensCacheWrite,
        model: l.model,
        now,
        columns: width,
      }

      const rows = [
        headRow(
          marks.spinner(SPINNER_KEY, ACCENT, t),
          headline,
          'claude',
          // Narrow, the head keeps the clock alone: the step list under the bar already shows how far the items have got.
          `${wait !== null ? `${waitCount(wait)} · ` : list.length > 0 && tier !== 'narrow' ? `${done}/${list.length} ${unit} · ` : ''}${duration(now - l.startedAt)}`,
          true,
          counts.alert,
        ),
        // A fixed width, as the head row has: in a band laid out narrower than bodyColumns the bar would be squeezed and its last cells wrap.
        <Box key="bar-row" flexDirection="row" width={marks.rowWidth} flexShrink={0}>
          {marks.bar(BAR_KEY, barWidth, progress === null ? null : isTerminal ? scene.shown : progress, t, ACCENT, { shimmer: true, label, labelColor, jump })}
        </Box>,
        ...statRows.rows,
      ]
      rows.push(...detailRowsOf([...statRows.drawn, counts.alert ?? false], src, maxRows - rows.length - 1))

      if (wait !== null) {
        rows.push(...agentRowsOf(wait.runs, maxRows - rows.length - 1, now))
      } else if (l.running.length > 1) {
        rows.push(runningRow(`${plural(l.running.length, 'call')} running: ${l.running.map(r => r.label).join(', ')}`))
      } else if (current !== undefined && l.lastActivity !== null) {
        rows.push(runningRow(l.lastActivity))
      }

      // A task list's rows only in `always`: Claude Code draws its own list for it.
      if (usesWork ? stepRows !== 'never' : stepRows === 'always') {
        rows.push(...stepRowsOf(list, maxRows - rows.length - 1, usesWork ? trailsOf(eta?.items) : {}, { key: BREATH_KEY, t }))
      }

      return (
        <Box flexDirection="column">
          {below}
          {rows.slice(0, Math.max(1, maxRows))}
        </Box>
      )
    }

    const sum = s as Summary
    const total = await read($, totals)
    const wait = sum.reason === 'answer' ? waitOf(await read($, agents), (await read($, waitSince)) ?? sum.startedAt ?? null, true) : null
    const waiting = wait?.pending ?? 0
    // More than one subagent fill the bar by the share done and label it with the longest countdown; one keeps the turn's own.
    const isShare = wait !== null && wait.total > 1
    const palette: Palette = waiting > 0 ? ACCENT : sum.reason === 'answer' ? DONE : sum.reason === 'aborted' ? WARN : FAIL
    const color = waiting > 0 ? 'claude' : sum.reason === 'answer' ? 'success' : sum.reason === 'aborted' ? 'warning' : 'error'
    const mark = waiting > 0 ? '◐' : sum.reason === 'answer' ? '✓' : sum.reason === 'aborted' ? '■' : '✗'
    const title =
      waiting > 0
        ? `Waiting for ${plural(waiting, 'subagent')}`
        : sum.reason === 'answer'
          ? 'Task complete'
          : sum.reason === 'aborted'
            ? 'Interrupted'
            : sum.reason === 'refusal'
              ? 'Stopped (refusal)'
              : 'Ended with an error'
    const eta = config.eta ? await read($, etaTurn) : null
    // With the countdown on, the bar stays where its fill got to; without it, at the task list's share done.
    const planned = sum.fill ?? (sum.tasksTotal > 0 ? sum.tasksDone / sum.tasksTotal : null)
    // Waiting on subagents, the fill goes on with their countdowns.
    const held = isShare ? wait.fill : waiting > 0 ? (eta?.fill ?? planned) : planned
    const finalProgress = sum.reason === 'answer' && waiting === 0 ? 1 : held
    // The finish eases in on the terminal's frame loop; the desktop draws where it lands.
    const isEasing = isTerminal && scene.isFinishing
    // A wait with the countdown on shows the subagents' countdown or nothing: never a share it does not have. A share of subagents done names none either.
    const isCounting = waiting > 0 && (config.eta || isShare)
    // Counting on the terminal, the frame loop shimmers the bar and eases it on to where the wait has got to.
    if (isTerminal && isCounting && !isEasing) scene.target = held
    // Waiting with nothing to measure, the bar sweeps rather than settle on a number it does not have.
    const barProgress = waiting > 0 && held === null ? null : isEasing || (isTerminal && isCounting) ? scene.shown : (finalProgress ?? 0)
    // Only a wait counts down here, so a ↑ from it must not tint a settled finish.
    const isUp = waiting > 0 && !isShare && isGrowing(eta?.upUntil, now)
    const waitLabel = isShare
      ? wait.longest === null
        ? ''
        : countdownLabel(wait.longest, false, isTerminal, barWidth)
      : waiting > 0
        ? countdownLabel(eta?.last ?? null, isUp, isTerminal, barWidth)
        : ''
    // The same for a turn that did not answer: its fill is paced by time, so with the countdown on only the answer's 100% names a share.
    const showsPct = !isCounting && finalProgress !== null && (!config.eta || sum.reason === 'answer')
    if (isTerminal) {
      scene.barWidth = barWidth
      scene.palette = palette
      scene.showPct = showsPct
      scene.label = waitLabel
      scene.labelColor = isUp ? WARN.base : palette.base
      // While subagents run its head row spins; its bar moves only while it counts down, and keeps its drawn share otherwise.
      sceneOf($, e.requestId, { isMoving: waiting > 0, spins: waiting > 0, barStill: !isCounting })
    }
    const label = waitLabel !== '' ? waitLabel : !showsPct || barProgress === null ? '' : pctLabel(barProgress)
    const cachePct = sum.tokensIn > 0 ? Math.round((sum.tokensCached / sum.tokensIn) * 100) : 0

    const detail = detailOf(sum)
    const cost = sum.cost ?? 0
    const usageText = `${tokens(sum.tokensIn)} in (${cachePct}% cached) · ${tokens(sum.tokensOut)} out${sum.model ? ` · ${sum.model}` : ''}`
    const costEstimate = costAccuracy(sum.eta)
    const costText = costEstimate === '' ? usageText : `${costEstimate} · ${usageText}`
    // The ledger's counts, row by row; a row with nothing to say is left out, never shown as zero.
    const counts: Record<'failed' | 'changed' | 'work' | 'cost', Stat[]> = {
      // Drawn like the other rows: in red it read as if the whole turn had failed.
      failed: sum.errors > 0 ? [stat('errors', sum.errors, unitOf(sum.errors, 'call'))] : [],
      changed: sum.files > 0 || changedFiles(detail) ? [filesStat(detail, sum.files)] : [],
      work: [
        stat('tools', sum.toolCalls, unitOf(sum.toolCalls, 'call')),
        sum.subagents > 0 && stat('subagents', sum.subagents, `${unitOf(sum.subagents, 'subagent')} (${sum.subagentToolCalls} calls)`),
        stat('steps', sum.steps, unitOf(sum.steps, 'round')),
        detail.reads.length > 0 && stat('reads', detail.reads.length, 'read'),
        sum.tasksTotal > 0 && stat('tasks', `${sum.tasksDone}/${sum.tasksTotal}`, unitOf(sum.tasksTotal, 'task')),
      ].filter((s): s is Stat => s !== false),
      cost: [cost > 0 ? { ...stat('tokens', usd(cost), `· ${costText}`), isStrong: true } : stat('tokens', null, usageText)],
    }
    const src: DetailSource = {
      detail,
      agents: await read($, agents),
      tasks: taskList,
      tokensIn: sum.tokensIn,
      tokensOut: sum.tokensOut,
      tokensCached: sum.tokensCached,
      tokensCacheWrite: sum.tokensCacheWrite,
      model: sum.model,
      now,
      columns: width,
    }

    // The whole turn's time, as the first estimate put it and as it went, and after re-plans what changed and the last estimate.
    const etaLine = sum.eta === undefined ? null : accuracyLine(sum.eta).replace(/^⏱ /, '')
    // After one turn the session's totals are that turn's.
    const sessionText =
      total.turns > 1
        ? `${plural(total.turns, 'turn')} · ${duration(total.totalMs)} · ${tokens(total.tokensIn)} in · ${tokens(total.tokensOut)} out · ${(total.cost ?? 0) > 0 ? `${usd(total.cost ?? 0)} · ` : ''}${plural(total.toolCalls, 'call')}`
        : null
    const toolsText = sum.topTools.length > 0 ? sum.topTools.map(([tool, n]) => `${tool} ${n}`).join(' · ') : null

    /** One ledger row: its label in a fixed column, then its counts joined by dots, or its text. */
    const ledgerRow = (name: string, body: Stat[] | string) => {
      const values: JSX.Element[] = []
      if (typeof body === 'string') {
        values.push(
          icon === null ? (
            <Text key={`ledger-${name}-text`} dimColor wrap="truncate-end">
              {body}
            </Text>
          ) : (
            <Text key={`ledger-${name}-text`} size="footnote" dimColor wrap="truncate-end">
              {body}
            </Text>
          ),
        )
      } else {
        body.forEach((s, i) => {
          if (i > 0) {
            values.push(
              <Text key={`ledger-${name}-sep-${i}`} size={icon === null ? undefined : 'footnote'} dimColor>
                {' · '}
              </Text>,
            )
          }
          values.push(statButton(s, { glyph: false }))
        })
      }
      return (
        <Box key={`ledger-${name}`} flexDirection="row" alignItems="flex-start" width={marks.rowWidth}>
          <Box flexShrink={0} minWidth={LEDGER_LABEL}>
            {icon === null ? (
              <Text key={`ledger-${name}-label`} dimColor>
                {name.padEnd(LEDGER_LABEL)}
              </Text>
            ) : (
              <Text key={`ledger-${name}-label`} size="footnote" dimColor>
                {name}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" flexShrink={1}>
            {values}
          </Box>
        </Box>
      )
    }

    // The open stat's details sit under the row it belongs to.
    const ledger: JSX.Element[] = []
    for (const name of ['failed', 'changed', 'work', 'cost'] as const) {
      if (counts[name].length === 0) continue
      ledger.push(ledgerRow(name, counts[name]))
      ledger.push(...detailRowsOf(counts[name], src, maxRows - 4))
    }
    if (toolsText !== null) ledger.push(ledgerRow('tools', toolsText))
    if (etaLine !== null) ledger.push(ledgerRow('time', etaLine))
    if (sessionText !== null) ledger.push(ledgerRow('session', sessionText))

    return (
      <Box flexDirection="column">
        {below}
        {/* No turn time: the engine's closing line (`Brewed for 5m 59s`) or the desktop's footer already says it. */}
        {headRow(
          waiting > 0 ? marks.spinner(SPINNER_KEY, palette, t) : marks.mark(SPINNER_KEY, mark, palette),
          title,
          color,
          wait !== null ? waitCount(wait) : null,
          false,
        )}
        <Box key="bar-row" flexDirection="row" width={marks.rowWidth} flexShrink={0}>
          {marks.bar(BAR_KEY, barWidth, barProgress, t, palette, { shimmer: isEasing || isCounting, label, labelColor: isUp ? WARN.base : palette.base })}
        </Box>
        {/* Still waiting, the subagents come before the ledger: they are what the turn is waiting on. */}
        {wait !== null && agentRowsOf(wait.runs, maxRows - 2 - ledger.length, now)}
        {ledger}
      </Box>
    )
  })
}
