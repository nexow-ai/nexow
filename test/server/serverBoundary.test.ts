// @vitest-environment node
// The server imports pure code from app/ and shared/, but nothing it reaches at runtime may
// import Vue or Nuxt: that code expects a component tree or a Nuxt instance the server does
// not have, and it bloats the Worker bundle. Type-only imports are erased at build, so they
// do not count. (A module that is half state, half predicates, is split: see
// app/billing/entitlements.ts and premiumTier.ts.)

import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'

const ROOT = join(__dirname, '../..')
const BANNED = /^(vue|#app|#imports|#build|nuxt|@nuxt\/|@vueuse\/|vue-router|pinia)(\/|$)/
const STATEMENT = /^\s*(?:import|export)\b([^;'"]*?)\bfrom\s*(['"])([^'"\n]+)\2|^\s*import\s*(['"])([^'"\n]+)\4|\bimport\(\s*(['"])([^'"\n]+)\6\s*\)/gms

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? tsFiles(path) : name.endsWith('.ts') ? [path] : []
  })
}

/** `import type …`, `export type …` and `import { type A, type B }` vanish at build. */
function typeOnly(clause: string): boolean {
  const c = clause.trim()
  if (/^type[\s{]/.test(c)) return true
  const braces = /^\{([^}]*)\}$/.exec(c)
  const names = braces?.[1]!.split(',').map((n) => n.trim()).filter(Boolean) ?? []
  return names.length > 0 && names.every((n) => n.startsWith('type '))
}

function runtimeSpecifiers(file: string): string[] {
  const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const out: string[] = []
  for (const m of source.matchAll(STATEMENT)) {
    if (m[3] !== undefined) {
      if (!typeOnly(m[1]!)) out.push(m[3])
    } else out.push((m[5] ?? m[7])!)
  }
  return out
}

function resolve(from: string, spec: string): string | null {
  let base: string
  if (/^(~~|@@)\//.test(spec)) base = join(ROOT, spec.slice(3))
  else if (/^[~@]\//.test(spec)) base = join(ROOT, 'app', spec.slice(2))
  else if (spec.startsWith('#shared/')) base = join(ROOT, 'shared', spec.slice(8))
  else if (spec.startsWith('.')) base = normalize(join(dirname(from), spec))
  else return null
  for (const candidate of [base, `${base}.ts`, `${base}.js`, `${base}.vue`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/** Every file the server reaches at runtime, with the file that pulled it in. */
function reach(): Map<string, string | null> {
  const parent = new Map<string, string | null>()
  const stack: [string, string | null][] = tsFiles(join(ROOT, 'server')).map((f) => [f, null])
  while (stack.length) {
    const [file, from] = stack.pop()!
    if (parent.has(file)) continue
    parent.set(file, from)
    if (file.endsWith('.vue')) continue
    for (const spec of runtimeSpecifiers(file)) {
      const target = resolve(file, spec)
      if (target && /^(app|shared|server)\//.test(relative(ROOT, target))) stack.push([target, file])
    }
  }
  return parent
}

describe('the server import boundary', () => {
  const reached = reach()
  const rel = (f: string) => relative(ROOT, f)

  it('follows the aliases into app/ and shared/', () => {
    const files = [...reached.keys()].map(rel)
    expect(files.filter((f) => f.startsWith('app/')).length).toBeGreaterThan(200)
    expect(files).toContain('app/billing/entitlements.ts')
    expect(files).not.toContain('app/billing/premiumTier.ts')
  })

  it('reaches no Vue or Nuxt code at runtime', () => {
    const offenders: string[] = []
    for (const [file] of reached) {
      const why = file.endsWith('.vue') ? 'is a Vue component' : runtimeSpecifiers(file).find((s) => BANNED.test(s))
      if (!why) continue
      const chain = [rel(file)]
      for (let up = reached.get(file); up; up = reached.get(up)) chain.push(rel(up))
      offenders.push(`${why.startsWith('is ') ? why : `imports ${why}`}: ${chain.join(' <- ')}`)
    }
    expect(offenders).toEqual([])
  })
})
