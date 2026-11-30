// The desktop band's icons: small vector drawings the page shows as still images, in place of the terminal's glyphs.
// Each source depends only on its name and color, so a redraw hands the page the same markup and nothing reloads.
//
// The line icons' paths are adapted from Lucide (https://lucide.dev), ISC License, Copyright (c) for portions of Lucide
// are held by Cole Bemis 2013-2022 as part of Feather (MIT); all other copyright (c) for Lucide are held by Lucide Contributors 2022.

import type { Color } from 'claude-code'

import { ACCENT, DONE, FAIL, WARN, hex } from './frames'

/** The status marks (filled), and one line icon per stat kind and row kind. */
export type IconName =
  | 'done'
  | 'failed'
  | 'stopped'
  | 'active'
  | 'pending'
  | 'tools'
  | 'subagents'
  | 'files'
  | 'reads'
  | 'steps'
  | 'tokens'
  | 'errors'
  | 'tasks'
  | 'running'
  | 'timer'
  | 'session'
  | 'up'
  | 'down'
  | 'context'
  | 'model'
  | 'open'

/** The gray of a quiet icon: readable on the light and the dark theme alike, since an image cannot follow the page's theme. */
export const NEUTRAL = '#8c8c8c'

const LINES: Record<Exclude<IconName, 'done' | 'failed' | 'stopped' | 'active' | 'pending'>, string> = {
  tools:
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  subagents:
    '<circle cx="12" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9"/><path d="M12 12v3"/>',
  files:
    '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  reads:
    '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  steps:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  tokens: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  errors: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  tasks: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  running: '<path d="m15 10 5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
  timer: '<path d="M10 2h4"/><path d="m12 14 3-3"/><circle cx="12" cy="14" r="8"/>',
  session: '<path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/>',
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  context:
    '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  model:
    '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>',
  open: '<path d="m6 9 6 6 6-6"/>',
}

const OPEN = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"'

/** A status mark: a filled disc with a white sign, or a ring (half filled while in progress). */
function statusSvg(name: 'done' | 'failed' | 'stopped' | 'active' | 'pending', color: string): string {
  const disc = `<circle cx="12" cy="12" r="10" fill="${color}"/>`
  const sign = 'fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"'
  switch (name) {
    case 'done':
      return `${OPEN}>${disc}<path d="m7.5 12.5 3 3 6-6.5" ${sign}/></svg>`
    case 'failed':
      return `${OPEN}>${disc}<path d="m8.5 8.5 7 7M15.5 8.5l-7 7" ${sign}/></svg>`
    case 'stopped':
      return `${OPEN}>${disc}<rect x="8.5" y="8.5" width="7" height="7" rx="1.2" fill="#ffffff"/></svg>`
    case 'active':
      return `${OPEN}><circle cx="12" cy="12" r="9" fill="none" stroke="${color}" stroke-width="2.5"/><path d="M12 6.5a5.5 5.5 0 0 1 0 11z" fill="${color}"/></svg>`
    case 'pending':
      return `${OPEN}><circle cx="12" cy="12" r="9" fill="none" stroke="${color}" stroke-width="2.5"/></svg>`
  }
}

/** The icon `name` drawn in `color` (a hex color), as SVG markup. */
export function iconSvg(name: IconName, color: string): string {
  if (name === 'done' || name === 'failed' || name === 'stopped' || name === 'active' || name === 'pending') return statusSvg(name, color)
  return `${OPEN} fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${LINES[name]}</svg>`
}

/** A theme color as an image can draw it: the band's own palette for the keys it uses, gray for the rest. */
export function iconColor(color: Color | undefined): string {
  switch (color) {
    case 'claude':
      return hex(ACCENT.base)
    case 'success':
      return hex(DONE.base)
    case 'error':
      return hex(FAIL.base)
    case 'warning':
      return hex(WARN.base)
    case undefined:
    case 'inactive':
    case 'subtle':
    case 'text':
      return NEUTRAL
    default:
      return color.startsWith('#') ? color : NEUTRAL
  }
}

/** The icon the desktop draws for one of the terminal's status glyphs; none for a glyph it keeps as text (a step's `#3`). */
export const GLYPH_ICONS: Readonly<Record<string, IconName>> = {
  '✓': 'done',
  '✗': 'failed',
  '■': 'stopped',
  '◐': 'active',
  '○': 'pending',
  '↑': 'up',
  '↓': 'down',
  '◧': 'context',
  '◆': 'model',
}
