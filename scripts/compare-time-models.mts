// Whether timing items by their tokens would beat today's rounds and pace, on the items this mod has recorded.
//
//   node --experimental-strip-types scripts/compare-time-models.mts [store.json]
//
// With no file it reads the newest of the mod's stores under the Claude Code configuration folder.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Comparison, Score } from '../hooks/evaluate.ts'

// The hooks import each other without extensions, as Claude Code loads them.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (err) {
      if (specifier.startsWith('.')) return next(`${specifier}.ts`, context)
      throw err
    }
  },
})
const { compareTimeModels } = await import('../hooks/evaluate.ts')

/** The store written last: each way the mod is installed has one of its own. */
function newestStore(): string | null {
  const dir = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'plugins', 'store')
  try {
    const files = readdirSync(dir)
      .filter(name => name.startsWith('session-progress_') && name.endsWith('.json'))
      .map(name => join(dir, name))
    return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null
  } catch {
    return null
  }
}

const path = process.argv[2] ?? newestStore()
if (path === null) {
  console.log('No store of the mod was found. Give its path: compare-time-models.mts <store.json>')
  process.exit(0)
}
console.log(path)

const items = (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)['eta.items']
if (!Array.isArray(items) || items.length === 0) {
  console.log('No finished items are recorded there yet.')
  process.exit(0)
}

/** A score as it reads: the usual miss as a factor, and the share of items inside the range. */
const read = (s: Score) => `off by ${Math.exp(s.error).toFixed(2)}×, ${Math.round(s.coverage * 100)}% in range`
const line = (c: Comparison) => `${c.name.padEnd(12)}${String(c.n).padStart(4)}   today: ${read(c.rounds)}   tokens: ${read(c.tokens)}`

const { all, groups, shouldSwitch } = compareTimeModels(items)
console.log(`${items.length} items recorded, ${all.n} with enough before them to be guessed.`)
if (all.n > 0) {
  for (const c of [all, ...groups]) console.log(line(c))
  console.log(shouldSwitch ? 'The token model has earned a switch.' : 'Stay with rounds and pace.')
}
