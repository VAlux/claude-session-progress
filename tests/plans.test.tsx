import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { tracksPlanTool } from '../hooks/register'

const PLUGIN = 'session-progress'

function bottom(on: On) {
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.blit', () => ({ value: {} }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine-band</Text>
  })
  on('tool.call', () => ({ result: 'ok' }) as never)
}

/** The bar's cells read back as text: its track glyphs and its label. */
function rasterText(cells: string): string {
  const bytes = Uint8Array.from(atob(cells), c => c.charCodeAt(0))
  const words = new Uint32Array(bytes.buffer)
  let text = ''
  for (let i = 0; i < words.length; i += 3) text += String.fromCodePoint(words[i] ?? 0x20)
  return text
}

async function shows($: Engine, text: RegExp) {
  const ui = await $.ui.mount({
    plugin: PLUGIN,
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  const found = await ui.find({ text })
  const bar = await ui.find({ key: 'bar', type: 'Raster' })
  await ui.unmount()
  return found !== undefined || (bar !== undefined && text.test(rasterText(String(bar.props.cells))))
}

test('a task list drives the bar without the countdown', { options: { eta: 'off' } }, async ($, on) => {
  bottom(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'build it', turnId: 't1' })
  const todos = [
    { content: 'Write types', status: 'completed', activeForm: 'Writing types' },
    { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
  ]
  await $.tool.call({ tool: 'TodoWrite', todos } as never)
  await clock.advance(9_000)
  expect(await shows($, /75%/)).toBe(true)
  expect(await shows($, /Writing tests/)).toBe(true)
  expect(await shows($, /1\/2 tasks/)).toBe(true)
})

test("a subagent's own list never replaces the main one, but its TaskUpdate still counts", () => {
  expect(tracksPlanTool('TodoWrite', false)).toBe(true)
  expect(tracksPlanTool('TodoWrite', true)).toBe(false)
  expect(tracksPlanTool('TaskCreate', true)).toBe(false)
  expect(tracksPlanTool('TaskUpdate', true)).toBe(true)
  expect(tracksPlanTool('Bash', false)).toBe(false)
})

test('the system prompt asks for a task list when a task tool is available', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'engine', scope: 'shared' as const }] }))
  const base = { model: 'm', promptModel: 'm', surfaces: ['terminal' as const], outputStyle: null, traits: [] }
  const withTasks = await $.prompt.compose({ ...base, tools: ['Bash', 'TaskCreate', 'TaskUpdate'] })
  const last = withTasks.sections[withTasks.sections.length - 1]
  expect(last?.id).toBe('session-progress:task-list')
  expect(last?.text).toContain('TaskCreate and TaskUpdate')
  const without = await $.prompt.compose({ ...base, tools: ['Bash'] })
  expect(without.sections.length).toBe(1)
})

/** The band on `surface`, with `stepRows` on. */
function mountBand($: Engine, surface: 'terminal' | 'desktop') {
  return $.ui.mount({
    plugin: PLUGIN,
    surface,
    component: 'AbovePrompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 20, bodyColumns: 100, scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
}

/** Every text the band draws, in document order, trimmed. */
async function textsOf(ui: Awaited<ReturnType<typeof mountBand>>) {
  return (await ui.findAll({})).map(t => t.text.trim())
}

/** The steps listed, in order, each once: the terminal's marks dropped, and the desktop's nested copies of a row folded into one. */
const stepsIn = (texts: readonly string[]) => {
  const names = texts.map(t => t.replace(/^[✓○]\s*/, '')).filter(t => /^Step \d+$/.test(t))
  return names.filter((name, i) => names.indexOf(name) === i)
}

const indexOf = (texts: readonly string[], re: RegExp) => texts.findIndex(t => re.test(t))

/** Twelve steps, the ones before `active` done. */
const twelve = (active: number) =>
  Array.from({ length: 12 }, (_, i) => ({
    content: `Step ${i + 1}`,
    status: i < active ? 'completed' : i === active ? 'in_progress' : 'pending',
    activeForm: `Doing step ${i + 1}`,
  }))

async function planOfTwelve($: Engine, on: On, active: number) {
  bottom(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  await $.turn.start({ text: 'build it', turnId: 't1' })
  await $.tool.call({ tool: 'TodoWrite', todos: twelve(active) } as never)
  await clock.advance(10_000)
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: steps cut off above the list are counted above it as done, not below it as more`, { options: { stepRows: 'always' } }, async ($, on) => {
    await planOfTwelve($, on, 11)
    const ui = await mountBand($, surface)
    const texts = await textsOf(ui)
    await ui.unmount()
    const earlier = indexOf(texts, /^\+7 done\b/)
    expect(earlier, texts.join(' | ')).toBeGreaterThanOrEqual(0)
    expect(earlier).toBeLessThan(indexOf(texts, /Step 8$/))
    expect(stepsIn(texts)).toEqual(['Step 8', 'Step 9', 'Step 10', 'Step 11', 'Step 12'])
    expect(indexOf(texts, /^\+\d+ more\b/), 'nothing comes after the last step').toBe(-1)
  })

  test(`${surface}: a list cut off on both sides counts each side apart, in no more rows than one cut`, { options: { stepRows: 'always' } }, async ($, on) => {
    await planOfTwelve($, on, 5)
    const ui = await mountBand($, surface)
    const texts = await textsOf(ui)
    await ui.unmount()
    expect(stepsIn(texts), texts.join(' | ')).toEqual(['Step 5', 'Step 6', 'Step 7', 'Step 8'])
    const earlier = indexOf(texts, /^\+4 done\b/)
    expect(earlier).toBeGreaterThanOrEqual(0)
    expect(earlier).toBeLessThan(indexOf(texts, /Step 5$/))
    expect(indexOf(texts, /^\+4 more\b/)).toBeGreaterThan(indexOf(texts, /Step 8$/))
  })

  test(`${surface}: pressing a cut-off count lists every step, and show fewer folds them again`, { options: { stepRows: 'always' } }, async ($, on) => {
    await planOfTwelve($, on, 5)
    let ui = await mountBand($, surface)
    await ui.press({ key: 'steps-more' })
    await ui.unmount()
    ui = await mountBand($, surface)
    const all = await textsOf(ui)
    expect(stepsIn(all), all.join(' | ')).toEqual(twelve(0).map(s => s.content))
    expect(indexOf(all, /^\+\d+ (done|more)\b/), 'nothing is cut off').toBe(-1)
    await ui.press({ key: 'steps-fewer' })
    await ui.unmount()
    ui = await mountBand($, surface)
    const folded = await textsOf(ui)
    await ui.unmount()
    expect(stepsIn(folded)).toEqual(['Step 5', 'Step 6', 'Step 7', 'Step 8'])
    // Pressing the count above the list opens it too.
    ui = await mountBand($, surface)
    await ui.press({ key: 'steps-earlier' })
    await ui.unmount()
    ui = await mountBand($, surface)
    expect(stepsIn(await textsOf(ui))).toHaveLength(12)
    await ui.unmount()
  })
}
