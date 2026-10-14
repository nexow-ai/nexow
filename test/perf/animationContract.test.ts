// @vitest-environment node
//
// Static guard from the e2e perf findings (no browser, runs in normal CI).
//
// A @keyframes that animates a registered CUSTOM PROPERTY (`--x: 360deg`) is a style animation:
// the compositor cannot run it, so every frame re-resolves whatever reads the variable and
// repaints on the main thread. 17 such animations (the connected-venue border spin) pinned a
// core and halved the frame rate with the Connections panel merely open and idle. Animate
// `transform` / `rotate` / `opacity` on a pseudo-element instead.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', 'app')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(vue|css)$/.test(name)) out.push(p)
  }
  return out
}

/** Every `@keyframes name { … }` body, with balanced braces. */
function keyframes(src: string): { name: string, body: string }[] {
  const found: { name: string, body: string }[] = []
  const re = /@keyframes\s+([\w-]+)\s*\{/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 1, i = re.lastIndex
    while (i < src.length && depth) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') depth--
      i++
    }
    found.push({ name: m[1]!, body: src.slice(re.lastIndex, i - 1) })
  }
  return found
}

describe('animation contract', () => {
  it('no @keyframes animates a custom property (main-thread style animation)', () => {
    const offenders: string[] = []
    for (const file of walk(ROOT)) {
      for (const k of keyframes(readFileSync(file, 'utf8'))) {
        // A declaration whose property starts with `--` (not a `var(--x)` read on the value side).
        if (/(^|[;{\s])--[\w-]+\s*:/.test(k.body)) offenders.push(`${relative(ROOT, file)}: @keyframes ${k.name}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
