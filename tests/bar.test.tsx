import { expect, test } from 'claude-code/testing'

import { ACCENT, CHANGE_MS, WARN, barCells, barSegments, changeSpan } from '../hooks/frames'

/** A bar's cells read back: each cell's glyph and colour. */
function cellsOf(cells: string): { glyph: string; color: number }[] {
  const bytes = Uint8Array.from(atob(cells), c => c.charCodeAt(0))
  const words = new Uint32Array(bytes.buffer)
  const out: { glyph: string; color: number }[] = []
  for (let i = 0; i < words.length; i += 3) out.push({ glyph: String.fromCodePoint(words[i] ?? 0x20), color: words[i + 1] ?? 0 })
  return out
}

test('a span given back holds in amber, then drains into the fill; one gained glows, then fades', () => {
  const back = { from: 0.75, to: 0.25 }
  const held = changeSpan(back, 0, ACCENT)
  expect(held).toEqual({ from: 0.75, color: WARN.base, k: 0.85 })
  expect(changeSpan(back, CHANGE_MS * 0.25, ACCENT)?.from, 'still held').toBe(0.75)
  const draining = changeSpan(back, CHANGE_MS * 0.6, ACCENT)!.from
  expect(draining > 0.25 && draining < 0.75).toBe(true)
  expect(changeSpan(back, CHANGE_MS, ACCENT), 'over').toBeNull()
  const gained = changeSpan({ from: 0.25, to: 0.75 }, CHANGE_MS / 2, ACCENT)
  expect(gained).toEqual({ from: 0.25, color: ACCENT.glow, k: 0.5 })
  expect(changeSpan({ from: 0.5, to: 0.5 }, 0, ACCENT)).toBeNull()

  const cells = cellsOf(barCells(20, 0.25, 0, ACCENT, { shimmer: false, change: held }))
  expect(cells.slice(5, 15).every(c => c.glyph === '━'), 'the span given back is drawn filled').toBe(true)
  expect(cells[15]?.glyph).toBe('─')
  const glowing = cellsOf(barCells(20, 0.75, 0, ACCENT, { shimmer: false, change: { from: 0.25, color: 0xffffff, k: 1 } }))
  expect(glowing[10]?.color, 'the span gained in the glow colour').toBe(0xffffff)
  expect(glowing[2]?.color).not.toBe(0xffffff)
})

test('the desktop bar is its fill over the track in whole percents, with the span a jump gave back in amber or gained in the glow while it shows', () => {
  expect(barSegments(null, ACCENT), 'nothing measured: the track alone').toEqual([])
  expect(barSegments(0, ACCENT)).toEqual([])
  expect(barSegments(0.625, ACCENT)).toEqual([{ key: 'fill', percent: 63, color: '#d97757' }])
  expect(barSegments(1.2, ACCENT)).toEqual([{ key: 'fill', percent: 100, color: '#d97757' }])
  expect(barSegments(0.25, ACCENT, { from: 0.75, to: 0.25, ageMs: 0 })).toEqual([
    { key: 'fill', percent: 25, color: '#d97757' },
    { key: 'drop', percent: 50, color: '#d8a64a' },
  ])
  expect(barSegments(0.75, ACCENT, { from: 0.25, to: 0.75, ageMs: 0 })).toEqual([
    { key: 'fill', percent: 25, color: '#d97757' },
    { key: 'gain', percent: 50, color: '#ffc9a8' },
  ])
  expect(barSegments(0, ACCENT, { from: 0.5, to: 0, ageMs: 0 }), 'all given back').toEqual([{ key: 'drop', percent: 50, color: '#d8a64a' }])
  const draining = barSegments(0.25, ACCENT, { from: 0.75, to: 0.25, ageMs: CHANGE_MS * 0.6 })[1]!.percent
  expect(draining > 0 && draining < 50, 'the span given back drains').toBe(true)
  expect(barSegments(0.75, ACCENT, { from: 0.25, to: 0.75, ageMs: CHANGE_MS }), 'over').toEqual([{ key: 'fill', percent: 75, color: '#d97757' }])
})
