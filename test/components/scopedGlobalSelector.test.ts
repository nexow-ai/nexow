// `:global(.x) .y` in a scoped <style> does NOT mean "a .y inside a global .x": Vue's
// compiler replaces the WHOLE selector with the :global() argument, so the rule ships
// as plain `.x { … }`. That turned `:global(.dark) .dao-kind-art { opacity: .3 }` into
// `.dark { opacity: .3 }` — the entire app at 30% opacity in dark mode — and left every
// `:global(.dao-visible) .y { animation-play-state: running }` applying to nothing.
// In scoped CSS, a plain `.x .y` is the right form: the scope attribute goes on `.y` only.

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '../../app')

function vueFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : vueFiles(path)
    return name.endsWith('.vue') ? [path] : []
  })
}

/** `:global(...)` followed by more selector — the part Vue silently drops. */
const GLOBAL_WITH_TAIL = /:global\([^)]*\)\s*[.#[\w:*>+~]/

describe('scoped styles', () => {
  it('never put a selector after :global(...) (Vue drops it and the rule goes global)', () => {
    const offenders: string[] = []
    for (const file of vueFiles(ROOT)) {
      const source = readFileSync(file, 'utf8')
      for (const block of source.matchAll(/<style\b[^>]*\bscoped\b[^>]*>([\s\S]*?)<\/style>/g)) {
        for (const line of block[1]!.split('\n')) {
          if (GLOBAL_WITH_TAIL.test(line)) offenders.push(`${relative(ROOT, file)}: ${line.trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})
