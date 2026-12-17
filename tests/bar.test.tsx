import { expect, test } from 'claude-code/testing'

import { ACCENT, CHANGE_MS, COMET_CELLS, COMET_MS, DONE, PING_MS, WARN, barCells, barSegments, breathCells, changeSpan, pingCells, pingSvg, spinnerCells, spinnerSvg } from '../hooks/frames'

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

test('the spinner is a comet: a bright head with a fading tail sweeping across its cells, then a pause with them all dim', () => {
  const at = (t: number) => cellsOf(spinnerCells(t, ACCENT))
  expect(at(0)).toHaveLength(COMET_CELLS)
  expect(at(0).every(c => c.glyph === '·'), 'before the head enters, every cell is dim').toBe(true)
  // The head crosses each cell in turn: the brightest cell moves right as the sweep goes on.
  const brightest = (t: number) => {
    const cells = at(t)
    return cells.indexOf(cells.find(c => c.glyph === '●')!)
  }
  const step = COMET_MS / (COMET_CELLS + 2)
  expect([1.1, 2.1, 3.1].map(k => brightest(k * step))).toEqual([0, 1, 2])
  const head = at(2.1 * step)
  expect(head[1]?.color, 'the head glows').not.toBe(head[0]?.color)
  expect(head[0]?.glyph, 'the tail behind it is smaller').not.toBe('●')
  // One period on, it starts over; the colours change between frames, not only the glyphs.
  expect(at(COMET_MS + 1.1 * step)).toEqual(at(1.1 * step))
  expect(at(1.1 * step)).not.toEqual(at(1.1 * step + 70))
  expect(at(2.1 * step)[1]?.color, 'in the palette of the band').not.toBe(cellsOf(spinnerCells(2.1 * step, DONE))[1]?.color)
})

test("the desktop's comet is three dots that light in turn on their own", () => {
  const svg = spinnerSvg(ACCENT)
  expect(svg.match(/<circle/g)).toHaveLength(3)
  expect(svg.match(/<animate /g)).toHaveLength(3)
  expect(svg).toContain('#d97757')
})

test("a subagent's ping spreads a ring out from the dot, fading, then rests a beat before the next", () => {
  const at = (t: number, phase = 0) => cellsOf(pingCells(t, ACCENT, phase))[0]!
  expect(at(0).glyph, 'it starts as the full dot').toBe('●')
  expect(at(0.45 * PING_MS).glyph, 'then a ring spreads').toBe('◎')
  expect(at(0.6 * PING_MS).glyph, 'to its widest').toBe('○')
  expect(at(0.9 * PING_MS).glyph, 'and rests').toBe('•')
  expect(at(0.6 * PING_MS).color, 'fading as it spreads').not.toBe(at(0).color)
  expect(at(PING_MS).glyph, 'then pings again').toBe('●')
  expect(at(0, 0.45 * PING_MS).glyph, 'a later row is further on in its ping').toBe('◎')
})

test('the ping is not the breathing dot', () => {
  const glyphs = (cells: (t: number) => string) => new Set(Array.from({ length: 40 }, (_, i) => cellsOf(cells(i * 50))[0]!.glyph))
  const ping = glyphs(t => pingCells(t, ACCENT))
  expect(ping.has('◎')).toBe(true)
  expect(glyphs(t => breathCells(t, ACCENT)).has('◎')).toBe(false)
})

test("the desktop's ping animates on its own and starts later for a later row", () => {
  const svg = pingSvg(ACCENT, 0)
  expect(svg.includes('<animate')).toBe(true)
  expect(svg.includes('repeatCount="indefinite"')).toBe(true)
  expect(pingSvg(ACCENT, 350)).not.toBe(svg)
})
