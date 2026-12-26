// Pure drawing helpers: Raster cells (terminal), the desktop bar's runs and spinner SVG, and text formatting.

import type { Dollars, SummaryEta } from '../types'

export type Palette = { base: number; glow: number; dim: number }

export const ACCENT: Palette = { base: 0xd97757, glow: 0xffc9a8, dim: 0x8a4a35 }
export const DONE: Palette = { base: 0x4eba65, glow: 0xb8f0c4, dim: 0x2f7a3f }
export const WARN: Palette = { base: 0xd8a64a, glow: 0xffe2a6, dim: 0x8a6a2c }
export const FAIL: Palette = { base: 0xd2555a, glow: 0xffb0b2, dim: 0x8a3236 }

const TRACK = 0x5c5c5c
const DEFAULT_BG = 0x01000000
const FILLED = 0x2501 // ━
const EMPTY = 0x2500 // ─
const HALF = 0x2578 // ╸


function lerp(a: number, b: number, t: number): number {
  const k = Math.max(0, Math.min(1, t))
  const ch = (shift: number) => {
    const x = (a >> shift) & 0xff
    const y = (b >> shift) & 0xff
    return Math.round(x + (y - x) * k) << shift
  }
  return ch(16) | ch(8) | ch(0)
}

function encode(words: Uint32Array): string {
  const bytes = new Uint8Array(words.buffer)
  const withBase64 = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof withBase64.toBase64 === 'function') return withBase64.toBase64()
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export const MUTED = 0x9a9a9a

export type BarOptions = {
  /** The moving highlight along the filled part; off for a settled bar. */
  shimmer?: boolean
  /** Text drawn in the bar's own last cells (a percentage, a clock), so it can never wrap away from it. */
  label?: string
  labelColor?: number
  /** The span the bar just gave back (`from` above it) or just gained (`from` below it), drawn in `color` at strength `k` in [0, 1]. */
  change?: ChangeSpan | null
}

export type ChangeSpan = { from: number; color: number; k: number }

/** How long a jump of the bar back onto the share done shows, and the part of it a span given back holds before it drains. */
export const CHANGE_MS = 1_200
const HOLD = 0.25

/**
 * A jump of the bar `ageMs` after it, as the span it draws: one given back holds in amber, then drains into the fill;
 * one gained glows, then fades. Null once it is over.
 */
export function changeSpan(jump: { from: number; to: number }, ageMs: number, palette: Palette): ChangeSpan | null {
  const k = Math.max(0, ageMs) / CHANGE_MS
  if (k >= 1 || jump.from === jump.to) return null
  if (jump.from > jump.to) {
    const d = Math.max(0, (k - HOLD) / (1 - HOLD))
    return { from: jump.to + (jump.from - jump.to) * (1 - d) ** 3, color: WARN.base, k: 0.85 }
  }
  return { from: jump.from, color: palette.glow, k: 1 - k }
}

export function pctLabel(progress: number): string {
  return `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`.padStart(4)
}

/**
 * One row of bar cells, `width` wide including the label. `progress` in [0, 1],
 * or null for an indeterminate comet sweeping the track. `t` is milliseconds,
 * driving the shimmer.
 */
export function barCells(width: number, progress: number | null, t: number, palette: Palette, options: BarOptions = {}): string {
  const { shimmer = true, label = '', labelColor = palette.base, change = null } = options
  const w = Math.max(1, Math.min(512, Math.floor(width)))
  const words = new Uint32Array(w * 3)
  const put = (i: number, glyph: number, color: number) => {
    words[i * 3] = glyph
    words[i * 3 + 1] = color
    words[i * 3 + 2] = DEFAULT_BG
  }
  const text = label.length > 0 && label.length + 2 <= w ? label : ''
  const barW = text.length > 0 ? w - text.length - 1 : w
  if (text.length > 0) {
    put(barW, 0x20, labelColor)
    for (let k = 0; k < text.length; k++) put(barW + 1 + k, text.charCodeAt(k), labelColor)
  }

  if (progress === null) {
    const tail = Math.max(6, Math.round(barW / 5))
    const period = 2200
    const head = ((t % period) / period) * (barW + tail)
    for (let i = 0; i < barW; i++) {
      const d = head - i
      if (d >= 0 && d < tail) {
        const k = 1 - d / tail
        put(i, FILLED, lerp(TRACK, d < 1 ? palette.glow : palette.base, k * k))
      } else {
        put(i, EMPTY, TRACK)
      }
    }
    return encode(words)
  }

  const exact = Math.max(0, Math.min(1, progress)) * barW
  const full = Math.floor(exact)
  const head = exact - full >= 0.5 ? full + 1 : full
  const shimmerAt = ((t % 2600) / 2600) * (full + 16) - 8
  const changeAt = change === null ? exact : Math.max(0, Math.min(1, change.from)) * barW
  for (let i = 0; i < barW; i++) {
    if (i < full) {
      const gradient = lerp(palette.dim, palette.base, full <= 1 ? 1 : 0.35 + (0.65 * i) / (full - 1))
      const glow = shimmer ? Math.exp(-((i - shimmerAt) ** 2) / 10) : 0
      const color = lerp(gradient, palette.glow, glow * 0.85)
      put(i, FILLED, change !== null && i >= Math.floor(changeAt) ? lerp(color, change.color, change.k) : color)
    } else if (i === full && exact - full >= 0.5) {
      put(i, HALF, palette.base)
    } else if (change !== null && i < Math.round(changeAt)) {
      put(i, FILLED, lerp(TRACK, change.color, change.k))
    } else {
      put(i, EMPTY, TRACK)
    }
  }
  return encode(words)
}

/** The comet spinner's width in cells, and how long one sweep and the pause after it take. */
export const COMET_CELLS = 3
export const COMET_MS = 1_100
// The tail, in cells: the head at full strength, fading to nothing this far behind it.
const COMET_TAIL = 2

/**
 * The live spinner: a comet whose head sweeps across its cells, then off them, leaving them dim for a beat before it comes round again.
 * Its colours move on every frame, not only its glyphs, so it glides rather than ticks.
 */
export function spinnerCells(t: number, palette: Palette): string {
  // The head runs from one cell before the first to the tail's length past the last, so it enters and leaves cleanly.
  const head = ((t % COMET_MS) / COMET_MS) * (COMET_CELLS + COMET_TAIL) - 1
  const words = new Uint32Array(COMET_CELLS * 3)
  for (let i = 0; i < COMET_CELLS; i++) {
    const d = head - i
    const k = d >= 0 && d < COMET_TAIL ? 1 - d / COMET_TAIL : 0
    const glyph = k > 0.6 ? '●' : k > 0.2 ? '•' : '·'
    const color = k < 0.5 ? lerp(TRACK, palette.base, k * 2) : lerp(palette.base, palette.glow, (k - 0.5) * 2)
    words.set([glyph.charCodeAt(0), color, DEFAULT_BG], i * 3)
  }
  return encode(words)
}

/** How long the breathing dot takes to swell and fade back. */
export const BREATH_MS = 1_600

/** The mark of the item in progress: a dot that swells from a speck to full and back, brightening as it grows. */
export function breathCells(t: number, palette: Palette): string {
  const k = (1 - Math.cos(((t % BREATH_MS) / BREATH_MS) * 2 * Math.PI)) / 2
  const glyph = k < 0.2 ? '·' : k < 0.45 ? '∙' : k < 0.75 ? '•' : '●'
  return encode(Uint32Array.of(glyph.charCodeAt(0), lerp(palette.dim, palette.glow, k), DEFAULT_BG))
}

/** How long a subagent's sonar ping takes: its ring spreading out, then a beat at rest. */
export const PING_MS = 1_400
// The share of a ping the ring spends spreading; the rest of it is the beat at rest.
const PING_SPREAD = 0.7
const PING_GLYPHS = ['●', '◉', '◎', '○'] as const

/** Where a ping is at `t`, `phase` ms further on: 0 to 1 while the ring spreads, null in the beat at rest. */
function pingAt(t: number, phase: number): number | null {
  const k = ((((t + phase) % PING_MS) + PING_MS) % PING_MS) / PING_MS
  return k < PING_SPREAD ? k / PING_SPREAD : null
}

/**
 * The mark of a subagent at work: a sonar ping, unlike the breathing dot of the step in progress. The dot flares, a ring spreads out
 * from it and fades, then a small dim dot rests a beat before the next. `phase` sets each row a little further on, so they ping in turn.
 */
export function pingCells(t: number, palette: Palette, phase = 0): string {
  const s = pingAt(t, phase)
  if (s === null) return glyphCells('•', palette.dim)
  const glyph = PING_GLYPHS[Math.min(PING_GLYPHS.length - 1, Math.floor(s * PING_GLYPHS.length))]!
  const color = s < 0.25 ? lerp(palette.base, palette.glow, s * 4) : lerp(palette.glow, TRACK, (s - 0.25) / 0.75)
  return glyphCells(glyph, color)
}

/** The desktop's ping: a dot with a ring that spreads and fades on its own, `phase` ms further on, as `pingCells` draws it. */
export function pingSvg(palette: Palette, phase = 0): string {
  const dur = `${PING_MS / 1000}s`
  const begin = `${(-phase / 1000).toFixed(3)}s`
  const color = hex(palette.base)
  const times = `0;${PING_SPREAD};1`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14">` +
    `<circle cx="7" cy="7" r="2.5" fill="${color}"/>` +
    `<circle cx="7" cy="7" r="2.5" fill="none" stroke="${color}" stroke-width="1.4" opacity="0">` +
    `<animate attributeName="r" values="2.5;6.2;6.2" keyTimes="${times}" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>` +
    `<animate attributeName="opacity" values="0.9;0;0" keyTimes="${times}" dur="${dur}" begin="${begin}" repeatCount="indefinite"/>` +
    `</circle></svg>`
  )
}

export function glyphCells(char: string, color: number): string {
  return encode(Uint32Array.of(char.charCodeAt(0), color, DEFAULT_BG))
}

// The desktop's bar and spinner. The bar is plain boxes, as the desktop draws its own progress bars: a track as wide as its row
// and a fill sized by a share of it, so it spans the band at any width, and a redraw only changes a width (no frame to reload).
// The spinner is SVG that turns on its own; nothing in it depends on the clock, so the once-a-second redraw leaves it running.

export const hex = (color: number) => `#${(color & 0xffffff).toString(16).padStart(6, '0')}`

/** The desktop track: gray at 30%, which reads on the light and the dark theme alike. */
export const TRACK_CSS = '#8c8c8c4d'
/** The desktop bar's thickness, in rows of the band (about 6 px). */
export const BAR_ROWS = 0.3

/** One run of the desktop bar from its left end, in order: the fill, then a span the bar just gained or gave back; `percent` of the track, whole. */
export type BarSegment = { key: 'fill' | 'gain' | 'drop'; percent: number; color: string }

/** A share as the whole percent a Box width takes (the engine refuses a fraction of one). */
const wholePercent = (share: number) => Math.round(Math.max(0, Math.min(1, share)) * 100)

/**
 * The desktop bar's runs over its track: `progress` in [0, 1], or null for none (the head row's spinner shows the work goes on).
 * A jump of the bar `jump.ageMs` ago adds the span it gave back in amber, or tints the span it gained with the glow, while it shows.
 */
export function barSegments(progress: number | null, palette: Palette, jump: { from: number; to: number; ageMs: number } | null = null): BarSegment[] {
  if (progress === null) return []
  const change = jump === null ? null : changeSpan(jump, jump.ageMs, palette)
  const fill = wholePercent(progress)
  const at = change === null ? fill : wholePercent(change.from)
  const base = hex(palette.base)
  const runs: BarSegment[] = []
  if (Math.min(fill, at) > 0) runs.push({ key: 'fill', percent: Math.min(fill, at), color: base })
  if (change !== null && at < fill) runs.push({ key: 'gain', percent: fill - at, color: hex(lerp(palette.base, change.color, change.k)) })
  if (change !== null && at > fill) runs.push({ key: 'drop', percent: at - fill, color: hex(change.color) })
  return runs
}

/** The desktop's live spinner: the terminal's comet as three dots that light in turn, animated on their own. */
export function spinnerSvg(palette: Palette): string {
  const dur = `${COMET_MS / 1000}s`
  const dots = [0, 1, 2]
    .map(i => {
      // Each dot flares as the head passes, a third of the way further on in the sweep than the one before it.
      const begin = `${((i * COMET_MS) / (COMET_CELLS + COMET_TAIL) / 1000).toFixed(3)}s`
      return (
        `<circle cx="${3 + i * 7}" cy="6" r="2.2" fill="${hex(palette.base)}" opacity="0.25">` +
        `<animate attributeName="opacity" values="0.25;1;0.25;0.25" keyTimes="0;0.15;0.5;1" dur="${dur}" begin="${begin}" repeatCount="indefinite"/></circle>`
      )
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="12" viewBox="0 0 20 12">${dots}</svg>`
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** The countdown rounded to the unit its label shows: whole minutes from 2 minutes, 10 s steps under them, 0 under 10 s. */
export function shownMs(ms: number): number {
  if (ms >= 120_000) return Math.round(ms / 60_000) * 60_000
  if (ms >= 10_000) return Math.round(ms / 10_000) * 10_000
  return 0
}

/** The countdown's value as its label reads: `~4m`, `~1m 30s`, `~40s`, or `a few seconds`. */
export function etaValue(ms: number): string {
  const shown = shownMs(ms)
  if (shown === 0) return 'a few seconds'
  if (ms >= 120_000) return `~${shown / 60_000}m`
  const m = Math.floor(shown / 60_000)
  const s = (shown % 60_000) / 1000
  if (m === 0) return `~${s}s`
  return s === 0 ? `~${m}m` : `~${m}m ${s}s`
}

/** The range after a countdown of 2 minutes or more, ` (3–6m)`; null under 2 minutes or when its ends round to the same minute. */
export function etaRange(est: { ms: number; lowMs: number; highMs: number }): string | null {
  if (est.ms < 120_000) return null
  const lo = Math.max(1, Math.round(est.lowMs / 60_000))
  const hi = Math.round(est.highMs / 60_000)
  return hi > lo ? ` (${lo}–${hi}m)` : null
}

/** The countdown's labels, longest first: with its range, without it, the value alone. */
export function etaLabels(est: { ms: number; lowMs: number; highMs: number }): string[] {
  const value = etaValue(est.ms)
  const range = etaRange(est)
  return range === null ? [`${value} left`, value] : [`${value} left${range}`, `${value} left`, value]
}

/** The cells a bar keeps for its track beside its label. */
export const MIN_BAR_CELLS = 20

/** The longest label that leaves the bar its track in `width` cells, or the shortest when none does. */
export function fitLabel(labels: readonly string[], width: number): string {
  return labels.find(label => width - label.length - 1 >= MIN_BAR_CELLS) ?? labels[labels.length - 1] ?? ''
}

/** Whether a countdown grew a moment ago, so its label shows `↑`. */
export const isGrowing = (upUntil: number | null | undefined, now: number) => upUntil !== null && upUntil !== undefined && now < upUntil

/** What a countdown's label adds for a moment after the bar jumped: the plan change ahead of it, and `↓` when the bar moved forward. */
export type LabelNote = { change: string | null; isDown: boolean }

/**
 * A countdown's label on a bar of `width` cells, `↑` after it while it has just grown (`↓` after a jump forward), a plan change ahead of it:
 * the fullest that fits on the terminal, dropping the plan change before the range; the whole one on the desktop.
 */
export function countdownLabel(
  est: { ms: number; lowMs: number; highMs: number } | null,
  isUp: boolean,
  isTerminal: boolean,
  width: number,
  note: LabelNote | null = null,
): string {
  if (est === null) return ''
  const arrow = isUp ? ' ↑' : note?.isDown ? ' ↓' : ''
  const plain = etaLabels(est).map(text => `${text}${arrow}`)
  const change = note?.change ?? null
  const labels = change === null ? plain : [...plain.slice(0, -1).map(text => `${change} · ${text}`), ...plain]
  return isTerminal ? fitLabel(labels, width) : labels[0]!
}

/** A plan change as the label names it: `+2 items`, `−1 task`, or `re-planned` for one that both added and dropped. */
export function planNote(change: { added: number; dropped: number } | null, unit: 'item' | 'task'): string | null {
  if (change === null || change.added + change.dropped === 0) return null
  if (change.added > 0 && change.dropped > 0) return 're-planned'
  return change.added > 0 ? `+${plural(change.added, unit)}` : `−${plural(change.dropped, unit)}`
}

/**
 * The summary's `⏱` line: the whole turn's time as first estimated against what it took, the time before that estimate counted on both
 * sides. After a plan's approval the times are the implementation's, and it says how long came before. After re-plans it also says what
 * the first estimate was for, what the plan changes added and dropped, and the last estimate.
 */
export function accuracyLine(eta: SummaryEta): string {
  const first = { ms: eta.atMs + eta.estimatedMs, lowMs: eta.atMs + eta.lowMs, highMs: eta.atMs + eta.highMs }
  const head = `⏱ estimated ${etaValue(first.ms)}${etaRange(first) ?? ''}`
  const took = `took ${duration(eta.atMs + eta.tookMs)}${eta.plannedMs === undefined ? '' : ` after ${duration(eta.plannedMs)} of planning`}`
  const re = eta.replanned
  if (re === undefined) return `${head} · ${took}`
  const unit = eta.source === 'tasks' ? 'task' : eta.source === 'plan' ? 'step' : 'item'
  const what = eta.items === undefined ? '' : ` for ${plural(eta.items, unit)}`
  const changes = [re.added > 0 ? `+${re.added}` : '', re.dropped > 0 ? `−${re.dropped}` : ''].filter(Boolean).join(' ')
  const replanned = `re-planned${re.count > 1 ? ` ${re.count}×` : ''}${changes === '' ? '' : ` (${changes})`}`
  return `${head}${what} · ${took} · ${replanned} → ${etaValue(re.ms)} left at ${duration(re.atMs)}`
}

/** What a turn's cost was first estimated at: its range, or after a re-plan the total that led to. Nothing for a turn with no forecast. */
export function costAccuracy(eta: SummaryEta | undefined): string {
  const cost = eta?.cost
  if (cost === undefined || cost.usd < FORECAST_MIN_USD) return ''
  const replanned = eta?.replanned?.costUsd
  const then = replanned === undefined ? usdRange(cost) : ` → ~${usdAbout(replanned)} after re-plan`
  return `estimated ~${usdAbout(cost.usd)}${then}`
}

/** The text with its first letter in capitals. */
export const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** USD per million tokens: fresh input, output, cache read. Cache writes bill at 1.25x input. */
const PRICES: [prefix: string, input: number, output: number, cacheRead: number][] = [
  ['claude-fable-5', 10, 50, 0.25],
  ['claude-mythos-5', 10, 50, 0.25],
  ['claude-opus-5-5', 4, 20, 0.2],
  ['claude-opus-5', 5, 25, 0.5],
  ['claude-opus-4', 5, 25, 0.5],
  ['claude-sonnet-5', 2, 10, 0.2],
  ['claude-sonnet-4', 3, 15, 0.3],
  ['claude-haiku-5', 0.1, 0.5, 0.01],
  ['claude-haiku-4', 1, 5, 0.1],
]

export type StepUsage = { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

/** A model's list prices, in USD per million tokens. */
export type Price = { input: number; output: number; cacheRead: number }

/** A model's list prices; null for one the table does not know. */
export function priceOf(model: string | null | undefined): Price | null {
  const price = model ? PRICES.find(([prefix]) => model.startsWith(prefix)) : undefined
  if (price === undefined) return null
  const [, input, output, cacheRead] = price
  return { input, output, cacheRead }
}

/** What one model request costs, from list prices. 0 for a model the table does not know. */
export function stepCost(model: string | null | undefined, usage: StepUsage | null | undefined): number {
  const price = priceOf(model)
  if (price === null || !usage) return 0
  const { input, output, cacheRead } = price
  return (
    (usage.input_tokens * input +
      usage.cache_creation_input_tokens * input * 1.25 +
      usage.cache_read_input_tokens * cacheRead +
      usage.output_tokens * output) /
    1_000_000
  )
}

export function usd(n: number): string {
  if (n < 0.005) return '<$0.01'
  return `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`
}

/** The smallest total worth forecasting: a smaller one reads as no cost at all. */
export const FORECAST_MIN_USD = 0.005

/** Dollars as a forecast reads: two figures, with cents under ten dollars, so it does not jitter. */
export function usdAbout(n: number): string {
  const about = Number(n.toPrecision(2))
  return `$${about < 10 ? about.toFixed(2) : about}`
}

/** The range after a forecast, ` ($0.55–0.95)`; nothing when its ends read the same. */
export function usdRange(d: Dollars): string {
  const [low, high] = [usdAbout(d.lowUsd), usdAbout(d.highUsd)]
  return low === high ? '' : ` (${low}–${high.slice(1)})`
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

export function basename(path: string): string {
  const parts = path.split('/')
  return parts[parts.length - 1] || path
}

function firstLine(text: string, max = 60): string {
  const line = (text.split('\n')[0] ?? '').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** A short "what is happening" label for a tool call. */
export function activityLabel(tool: string, input: Record<string, unknown>): string {
  const str = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (tool) {
    case 'Bash':
      return `$ ${firstLine(str('description') || str('command'))}`
    case 'Read':
      return `reading ${basename(str('file_path'))}`
    case 'Edit':
    case 'MultiEdit':
      return `editing ${basename(str('file_path'))}`
    case 'Write':
      return `writing ${basename(str('file_path'))}`
    case 'NotebookEdit':
      return `editing ${basename(str('notebook_path'))}`
    case 'Grep':
      return `searching “${firstLine(str('pattern'), 40)}”`
    case 'Glob':
      return `finding ${firstLine(str('pattern'), 40)}`
    case 'Agent':
    case 'Task':
      return `subagent: ${firstLine(str('description'), 50)}`
    case 'WebFetch':
      try {
        return `fetching ${new URL(str('url')).host}`
      } catch {
        return 'fetching a page'
      }
    case 'WebSearch':
      return `searching the web: ${firstLine(str('query'), 40)}`
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return 'updating the plan'
    default:
      if (tool.startsWith('mcp__')) {
        const [, server, name] = tool.split('__')
        return `${server} · ${name}`
      }
      return tool
  }
}

export function shortToolName(tool: string): string {
  if (!tool.startsWith('mcp__')) return tool
  const parts = tool.split('__')
  return parts[parts.length - 1] || tool
}
