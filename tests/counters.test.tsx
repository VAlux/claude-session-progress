import { expect, mock, test } from 'claude-code/testing'
import type { Engine, FoundElement } from 'claude-code/testing'
import type { On } from 'claude-code'

// The counts under the bar: work on the left and cost on the right, numbers bright and units dim, a failure in the head row,
// counts folded by priority when the band is narrow, and a labelled ledger in the summary.

const PLUGIN = 'session-progress'

function engineBottom(on: On) {
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.blit', () => ({ value: {} }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine-band</Text>
  })
  on('turn.step', async function* ($, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: e.index === 0 ? [{ id: 'u1', name: 'Read', input: {} }] : [],
      stopReason: e.index === 0 ? ('tool_use' as const) : ('end_turn' as const),
      usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, model: 'claude-opus-5-5' },
    } as never
  })
  on('tool.call', ($, e) => {
    if (e.tool === 'Agent') return { result: { agentId: 'a1', agentType: 'Explore' } } as never
    if (e.tool === 'Bash' && e.command === 'false') return { result: 'Exit code 1\nboom', isError: true } as never
    if (e.tool === 'Edit') {
      return {
        result: { structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' keep', '-old', '+new', '+more'] }] },
      } as never
    }
    if (e.tool === 'Write') return { result: { type: 'create', structuredPatch: [], originalFile: null } } as never
    return { result: 'ok' } as never
  })
}

function mount($: Engine, surface: 'terminal' | 'desktop', isWorking: boolean, bodyColumns = 120) {
  return $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 30, bodyColumns, scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
}

async function step($: Engine, index: number) {
  const s = $.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of s) {
    // drain
  }
}

/** Six calls (one failed, one a subagent), two files changed, two read, two rounds. */
async function busyTurn($: Engine, on: On, failing = true) {
  engineBottom(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'work', turnId: 't1' })
  await step($, 0)
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/a.ts' })
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/b.ts' })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'old', new_string: 'new\nmore' })
  await $.tool.call({ tool: 'Write', file_path: '/repo/docs/notes.md', content: 'one\ntwo\nthree\n' })
  await $.tool.call({ tool: 'Bash', command: failing ? 'false' : 'true', description: 'Run the check' })
  await $.tool.call({ tool: 'Agent', description: 'Survey the repo', prompt: 'look', subagent_type: 'Explore' })
  await step($, 1)
  await clock.advance(30_000)
  return clock
}

type Mounted = Awaited<ReturnType<typeof mount>>

/** The keys of the Buttons drawn inside `el`, in order. */
function buttonKeys(el: FoundElement | undefined): string[] {
  const out: string[] = []
  const walk = (node: unknown) => {
    const child = node as { type?: string; key?: string; props?: { key?: string }; children?: unknown[] }
    if (typeof node !== 'object' || node === null) return
    const key = child.key ?? child.props?.key
    if (child.type === 'Button' && key !== undefined) out.push(key)
    for (const c of child.children ?? []) walk(c)
  }
  for (const c of el?.children ?? []) walk(c)
  return out
}

const buttonsIn = async (ui: Mounted, key: string) => buttonKeys(await ui.find({ type: 'Box', key }))
const buttonText = async (ui: Mounted, kind: string) => (await ui.find({ type: 'Button', key: `stat-${kind}` }))?.text

type Part = { text: string; props: Record<string, unknown> }
/** The Text parts a stat's Button draws, each with its own text and props (the kit keeps no keys inside a Button). */
async function partsOf(ui: Mounted, kind: string): Promise<Part[]> {
  const button = await ui.find({ type: 'Button', key: `stat-${kind}` })
  return (button?.children ?? []).flatMap(child => {
    const el = child as { type?: string; props?: Record<string, unknown>; children?: unknown[] }
    return el.type === 'Text' ? [{ text: (el.children ?? []).join(''), props: el.props ?? {} }] : []
  })
}
const partOf = async (ui: Mounted, kind: string, text: string) => (await partsOf(ui, kind)).find(p => p.text === text)

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the live row puts the work on the left and the cost apart on the right`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true)
    expect(await buttonsIn(ui, 'stats-work')).toEqual(['stat-tools', 'stat-subagents', 'stat-steps', 'stat-files', 'stat-reads'])
    expect(await buttonsIn(ui, 'stats-cost')).toEqual(['stat-tokens'])
    const row = await ui.find({ type: 'Box', key: 'stats' })
    expect(row?.props.justifyContent, 'the two clusters are spaced apart').toBe('space-between')
    await ui.unmount()
  })

  test(`${surface}: counts say calls and rounds, and tokens say in and out, dollars first`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true)
    const glyph = (g: string) => (surface === 'terminal' ? `${g} ` : '')
    expect(await buttonText(ui, 'tools')).toBe(`${glyph('⚒')}6 calls`)
    expect(await buttonText(ui, 'steps')).toBe(`${glyph('↻')}2 rounds`)
    expect(await buttonText(ui, 'reads')).toBe(`${glyph('⌕')}2 read`)
    expect(await buttonText(ui, 'tokens')).toMatch(new RegExp(`^${glyph('⇅')}\\$\\d+\\.\\d\\d · 20k in · 400 out$`))
    await ui.unmount()
  })

  test(`${surface}: a count's number is drawn at full strength and its unit dim`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true)
    const value = await partOf(ui, 'tools', '6')
    const unit = await partOf(ui, 'tools', ' calls')
    expect(value, 'the number is a part of its own').toBeDefined()
    expect(value?.props.dimColor ?? false).toBe(false)
    expect(unit?.props.dimColor).toBe(true)
    const dollars = (await partsOf(ui, 'tokens')).find(p => /^\$/.test(p.text))
    expect(dollars?.props.weight, 'the dollars stand out').toBe('bold')
    await ui.unmount()
  })

  test(`${surface}: a failure leaves the row for the head row, in red`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true)
    expect(await buttonsIn(ui, 'stats')).not.toContain('stat-errors')
    expect(await buttonsIn(ui, 'head-row')).toContain('stat-errors')
    expect(await buttonText(ui, 'errors')).toBe(surface === 'terminal' ? '⚠ 1 failed' : '1 failed')
    expect((await partOf(ui, 'errors', '1'))?.props.color).toBe('error')
    await ui.press({ key: 'stat-errors' })
    expect((await ui.findAll({})).some(t => /boom|Exit code 1/.test(t.text)), 'it still opens the failed calls').toBe(true)
    await ui.unmount()
  })

  test(`${surface}: from 70 to 99 columns, rounds and reads fold behind one button that opens them on a second row`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true, 80)
    expect(await buttonsIn(ui, 'stats-work')).toEqual(['stat-tools', 'stat-subagents', 'stat-files', 'stat-more'])
    expect(await buttonText(ui, 'more')).toMatch(/2 more$/)
    expect(await buttonText(ui, 'tokens'), 'output tokens drop, dollars stay').toMatch(/\$\d+\.\d\d · 20k in$/)
    expect(await ui.find({ type: 'Box', key: 'stats-folded' })).toBeFalsy()

    await ui.press({ key: 'stat-more' })
    expect(await buttonsIn(ui, 'stats-folded')).toEqual(['stat-steps', 'stat-reads'])
    expect(await buttonText(ui, 'more')).toMatch(/fewer$/)
    await ui.press({ key: 'stat-more' })
    expect(await ui.find({ type: 'Box', key: 'stats-folded' })).toBeFalsy()
    await ui.unmount()
  })

  test(`${surface}: under 70 columns, counts are glyph and number, subagents fold too, and the head keeps only the clock`, async ($, on) => {
    await busyTurn($, on)
    const ui = await mount($, surface, true, 60)
    expect(await buttonsIn(ui, 'stats-work')).toEqual(['stat-tools', 'stat-files', 'stat-more'])
    const glyph = (g: string) => (surface === 'terminal' ? `${g} ` : '')
    expect(await buttonText(ui, 'tools')).toBe(`${glyph('⚒')}6`)
    expect(await buttonText(ui, 'files')).toBe(`${glyph('✎')}2 +5 −1`)
    expect(await buttonText(ui, 'more')).toMatch(/3$/)
    expect(await buttonText(ui, 'tokens')).toMatch(/\$\d+\.\d\d$/)
    await ui.unmount()
  })
}

test('the summary is a ledger: one labelled row per topic, failures first, each count still a button', async ($, on) => {
  await busyTurn($, on)
  await $.turn.complete({ turnId: 't1', durationMs: 30_000, answer: 'ok', isAborted: false, reason: 'answer' })
  const ui = await mount($, 'terminal', false)
  const labels = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => /^(failed|changed|work|cost|tools|time|session) *$/.test(t))
  expect(labels.map(t => t.trim())).toEqual(['failed', 'changed', 'work', 'cost', 'tools'])
  expect(labels.every(t => t.length === 9), 'a fixed label column').toBe(true)

  expect(await buttonsIn(ui, 'ledger-failed')).toEqual(['stat-errors'])
  expect(await buttonText(ui, 'errors')).toBe('1 call')
  expect(await buttonsIn(ui, 'ledger-changed')).toEqual(['stat-files'])
  expect(await buttonText(ui, 'files')).toBe('2 files +5 −1')
  expect(await buttonsIn(ui, 'ledger-work')).toEqual(['stat-tools', 'stat-subagents', 'stat-steps', 'stat-reads'])
  expect(await buttonText(ui, 'tools')).toBe('6 calls')
  expect(await buttonText(ui, 'steps')).toBe('2 rounds')
  expect(await buttonsIn(ui, 'ledger-cost')).toEqual(['stat-tokens'])
  expect(await buttonText(ui, 'tokens')).toMatch(/^\$\d+\.\d\d · 20k in \(90% cached\) · 400 out · claude-opus-5-5$/)
  expect((await ui.find({ type: 'Box', key: 'ledger-tools' }))?.text ?? (await ui.findAll({})).map(t => t.text).join('\n')).toMatch(/Read 2/)

  await ui.press({ key: 'stat-files' })
  expect((await ui.findAll({})).some(t => /notes\.md\s+\+3 −0/.test(t.text)), 'a ledger row opens its details').toBe(true)
  await ui.unmount()
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the summary's failed row is drawn like the others, not as if the whole turn had failed`, async ($, on) => {
    await busyTurn($, on)
    await $.turn.complete({ turnId: 't1', durationMs: 30_000, answer: 'ok', isAborted: false, reason: 'answer' })
    const ui = await mount($, surface, false)
    const label = (await ui.findAll({ type: 'Text' })).find(t => t.text.trim() === 'failed')
    expect(label, 'the label is drawn').toBeDefined()
    expect(label?.props.color).toBe(undefined)
    expect(label?.props.dimColor).toBe(true)
    expect((await partsOf(ui, 'errors')).every(p => p.props.color === undefined)).toBe(true)
    expect((await partOf(ui, 'errors', '1'))?.props.dimColor ?? false, 'the number at full strength, as in the other rows').toBe(false)
    await ui.unmount()
  })
}

test('a summary with nothing failed draws no failed row', async ($, on) => {
  await busyTurn($, on, false)
  await $.turn.complete({ turnId: 't1', durationMs: 30_000, answer: 'ok', isAborted: false, reason: 'answer' })
  const ui = await mount($, 'terminal', false)
  expect(await ui.find({ type: 'Box', key: 'ledger-failed' })).toBeFalsy()
  expect(await ui.find({ type: 'Box', key: 'ledger-work' })).toBeTruthy()
  await ui.unmount()
})

test('desktop: the summary is the same ledger, labels and all', async ($, on) => {
  await busyTurn($, on)
  await $.turn.complete({ turnId: 't1', durationMs: 30_000, answer: 'ok', isAborted: false, reason: 'answer' })
  const ui = await mount($, 'desktop', false)
  for (const row of ['failed', 'changed', 'work', 'cost', 'tools']) {
    expect(await ui.find({ type: 'Box', key: `ledger-${row}` }), row).toBeTruthy()
    expect((await ui.find({ type: 'Box', key: `ledger-${row}` }))?.text, row).toMatch(new RegExp(`^${row}`))
  }
  expect(await buttonText(ui, 'tools')).toBe('6 calls')
  await ui.unmount()
})

test('a ledger row that wraps keeps its label on its first line', async ($, on) => {
  const clock = await busyTurn($, on)
  await $.turn.complete({ turnId: 't1', durationMs: 60_000, answer: 'ok', isAborted: false, reason: 'answer' })
  await clock.advance(2_000)
  const ui = await mount($, 'terminal', false, 60)
  const row = (await ui.findAll({ type: 'Box' })).find(box => box.key === 'ledger-cost')
  expect(row?.props.alignItems).toBe('flex-start')
  await ui.unmount()
})
