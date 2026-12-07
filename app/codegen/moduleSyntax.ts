// What the builder can know about a module WITHOUT running it: does it parse, and do its
// imports and names line up with the rest of the tree.
//
// The parser itself is installed by the host (see ~/codegen/moduleParser for why); without one
// moduleSyntaxError falls back to `new Function` and the cross-file checks stay silent.

import { importsOf, linkableFiles, resolvePath } from '~/widgets/moduleGraph'
import type { WidgetFile } from '~/widgets/files'

export interface ModuleFacts {
  /** The parser's message with its line, or null when the module is valid. */
  error: string | null
  errorLine?: number
  /** Every name the module binds, at any depth. */
  declared: ReadonlySet<string>
  /** Names it uses and never binds, with the line of the first use (globals included). */
  referenced: ReadonlyMap<string, number>
  exported: ReadonlySet<string>
  imports: { source: string, names: string[] }[]
  /** Sources of `export * from '…'`. */
  reExportsAll: string[]
}

let parser: ((code: string) => ModuleFacts) | null = null

export function installModuleParser(parse: ((code: string) => ModuleFacts) | null): void {
  parser = parse
  facts.clear()
}

/** Parses by source text: one build lints the same files many times over. */
const facts = new Map<string, ModuleFacts>()
const FACTS_MAX = 80

function factsOf(code: string): ModuleFacts | null {
  if (!parser) return null
  let f = facts.get(code)
  if (!f) {
    f = parser(code)
    if (facts.size >= FACTS_MAX) facts.delete(facts.keys().next().value!)
    facts.set(code, f)
  }
  return f
}

/** Why this module would not load, or null when it parses (or nothing here can tell). */
export function moduleSyntaxError(code: string): string | null {
  const f = factsOf(code)
  return f ? f.error : evalSyntaxError(code)
}

function numbered(lines: readonly string[], from: number, to: number): string {
  return lines.slice(from, to).map((l, i) => `${String(from + i + 1).padStart(5)}→${l.slice(0, 200)}`).join('\n')
}

/** Up to `radius` numbered lines either side of `line` (1-based), as read_file prints them. */
export function sourceExcerpt(code: string, line: number, radius = 3, span = 1): string {
  const lines = code.split('\n')
  return numbered(lines, Math.max(0, line - 1 - radius), Math.min(lines.length, line - 1 + span + radius))
}

/**
 * What a write should say back to the model about the file it just left behind: the syntax
 * error with the lines around it, or the names the edit removed while the file still uses
 * them. Empty when the file is fine. Told here, this costs the model one edit while it has
 * the code in mind; told by the verifier, a repair round; told by the widget, a user.
 */
export function writeFeedback(path: string, next: string, previous?: string): string {
  if (!path.endsWith('.js') || !next.trim()) return ''
  const err = moduleSyntaxError(next)
  const f = factsOf(next)
  if (err) {
    return ` WARNING: ${path} does not parse now: ${err}. Fix this before anything else.`
      + (f?.errorLine ? `\n${sourceExcerpt(next, f.errorLine)}` : '')
  }
  const before = previous && f ? factsOf(previous) : null
  if (!f || !before || before.error) return ''
  const lost = [...f.referenced].filter(([name]) => before.declared.has(name))
  return lost.length
    ? ` WARNING: this change removed ${lost.map(([n, line]) => `\`${n}\` (still used at line ${line})`).slice(0, 5).join(', ')} from ${path}. Declare or import it again, or remove those uses.`
    : ''
}

/**
 * Cross-file mistakes every browser rejects and no per-file check can see:
 *  - importing a name the target module does not export ("does not provide an export named");
 *  - using a function another module exports without importing it (a ReferenceError at run time).
 * Anything doubtful (a module that does not parse, an `export *` from a CDN) stays unreported.
 */
export function lintModuleBindings(files: readonly WidgetFile[]): string[] {
  if (!parser) return []
  const issues: string[] = []
  const mods = new Map(linkableFiles(files).filter((f) => f.path.endsWith('.js')).map((f) => [f.path, factsOf(f.code)!]))

  /** Everything `path` exports, or null when that cannot be known. */
  const exportsOf = (path: string, seen = new Set<string>()): Set<string> | null => {
    const m = mods.get(path)
    if (!m || m.error) return null
    const out = new Set(m.exported)
    seen.add(path)
    for (const source of m.reExportsAll) {
      const target = source.startsWith('.') ? resolvePath(path, source) : null
      if (!target) return null
      if (seen.has(target)) continue
      const inner = exportsOf(target, seen)
      if (!inner) return null
      for (const n of inner) if (n !== 'default') out.add(n)
    }
    return out
  }

  const exporter = new Map<string, string>()
  for (const [path, m] of mods) for (const n of m.exported) if (n !== 'default' && n !== 'render') exporter.set(n, path)

  for (const [path, m] of mods) {
    if (m.error) continue
    for (const imp of m.imports) {
      const target = imp.source.startsWith('.') ? resolvePath(path, imp.source) : null
      const available = target ? exportsOf(target) : null
      if (!available) continue
      const missing = imp.names.filter((n) => !available.has(n))
      if (!missing.length) continue
      issues.push(
        `${path} imports ${missing.map((n) => `\`${n}\``).join(', ')} from ${target}, which does not export ${missing.length > 1 ? 'them' : 'it'}, so the widget cannot load. `
        + `${target} exports: ${[...available].slice(0, 20).join(', ') || 'nothing'}.`
      )
    }
    for (const [name, line] of m.referenced) {
      const from = exporter.get(name)
      if (from && from !== path && !(name in globalThis)) issues.push(`${path} uses \`${name}\` at line ${line} without importing it (${from} exports it), which throws a ReferenceError when that line runs.`)
    }
  }
  return issues
}

// ── Fallback, for a host with no parser installed ────────────────────────────

/**
 * Blank every STATIC import / export-from declaration, leaving the offsets of
 * everything else intact.
 *
 * Uses the module-graph scanner rather than a regex: the old line-anchored regex only
 * matched a single-line `import … from '…'`, so a multi-line `import {\n a,\n b\n} from
 * './lib/x.js'`, an `export { a } from './x.js'` or an `export * from './x.js'` — all
 * ordinary in a multi-file widget — reached `new Function()` untouched and were reported
 * as "not valid JavaScript". That marked a working tree red and fed a bogus finding into
 * the next turn. Dynamic `import('…')` stays: it is an expression and parses as script.
 */
const STATIC_IMPORT_HEAD = new RegExp(
  // `import 'x'` — side effect.
  '^import\\s*$'
  // `import x, { a as b } from 'x'` / `import * as ns from 'x'`. The clause is restricted to
  // what an import clause may actually contain, which is what keeps a run-on scan out: a
  // `const from = 'y'` two statements below an `export` reaches the same scanner, and its
  // head carries an `=` that no real clause has.
  + "|^import\\s+[A-Za-z_$0-9{},*\\s]*\\bfrom\\s*$"
  // `export * from 'x'` / `export * as ns from 'x'` / `export { a } from 'x'`.
  + "|^export\\s*(?:\\*(?:\\s+as\\s+[A-Za-z_$][\\w$]*)?|\\{[^}]*\\})\\s*from\\s*$"
)

function stripStaticImports(code: string): string {
  const refs = importsOf(code).filter((r) => !r.dynamic)
  let out = code
  for (let i = refs.length - 1; i >= 0; i--) {
    const r = refs[i]!
    // ONLY a real declaration is removed. importsOf reports the first string literal that
    // follows an `import`/`export` keyword at brace depth 0, which for `export function
    // render(ctx) { … }` is a literal in a LATER statement — deleting from the keyword to
    // there would swallow the whole function and make valid code fail to parse. So the text
    // between the keyword and the quote has to look like the declaration it claims to be.
    const head = out.slice(r.statementStart, Math.max(r.statementStart, r.start - 1))
    if (!STATIC_IMPORT_HEAD.test(head)) continue
    // Past the closing quote, then an optional trailing `;` on the same line.
    let end = r.end + 1
    const tail = /^[ \t]*;?/.exec(out.slice(end))
    if (tail) end += tail[0].length
    out = out.slice(0, r.statementStart) + out.slice(end)
  }
  return out
}

function evalSyntaxError(code: string): string | null {
  try {
    // Parse only, never execute. The generated code is an ES module, so normalize
    // the small export surface we support into script syntax first. Static CDN
    // imports are outside the preferred contract but still valid modules, and
    // cross-file imports are how a multi-file widget is wired; drop the
    // declarations so this parser does not reject them outright.
    const script = stripStaticImports(code)
      .replace(/\bexport\s+(async\s+function\s+)/g, '$1')
      .replace(/\bexport\s+(function\s+)/g, '$1')
      .replace(/\bexport\s+(class\s+)/g, '$1')
      .replace(/\bexport\s+(const|let|var)\s+/g, '$1 ')
      .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')
      // Every backend entry is `export default { … }`. Left in, it fails this parser
      // wherever `new Function` is allowed, and a correct backend buys a repair round.
      .replace(/\bexport\s+default\s+/g, 'const __default__ = ')
    // eslint-disable-next-line no-new-func
    new Function(script)
    return null
  } catch (err) {
    if (err instanceof SyntaxError) return err.message
    // If a future page CSP blocks Function construction, skip this lint rather
    // than forcing every generated widget through a doomed repair pass.
    return null
  }
}
