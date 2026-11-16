// Turning a widget's FILE TREE into something the sandbox can execute.
//
// ───────────────────────────── the constraint ─────────────────────────────
// The sandbox is an opaque-origin `sandbox="allow-scripts"` srcdoc iframe. It has no
// bundler, no resolver, and no server it can fetch modules from — the only module URL
// that works there is a `data:` URL (blob: is unreliable in an opaque origin). And a
// module loaded from a `data:` URL has an OPAQUE base, so `import './x.js'` inside it
// cannot resolve: relative specifiers are simply not available.
//
// ───────────────────────── why an import map, measured ────────────────────
// Three designs were possible and two of them are wrong:
//
//  · NESTED data: URLs — rewrite each file's specifiers to the resolved file's own
//    data: URL, leaf-first. Correct (identical content ⇒ identical URL ⇒ the browser's
//    module map dedupes, so identity holds) but the size is O(paths through the DAG),
//    not O(depth): one lib/format.js imported by eight siblings is embedded eight
//    times, and those eight are then embedded into the entry. It fails on exactly the
//    widget shape files exist to support. It also cannot express a cycle.
//
//  · FLATTENING into one module host-side — needs an ESM parser, a scope renamer,
//    live-binding emulation, `export * from`, and TDZ ordering. Guaranteed to be
//    subtly wrong in ways the MODEL gets blamed for.
//
//  · ONE IMPORT MAP per document — linear size, exact module identity, and cycles work
//    the way they do on any normal page. This is what we do.
//
// The catch is that an import map must be registered BEFORE the first module load is
// triggered, and only Chrome 133+ tolerates a second/late one — Firefox has not shipped
// multiple import maps. The way out is that the sandbox's own bridge does not have to be
// a module: it has no static `import` and no top-level `await`, so as a CLASSIC script it
// triggers no module load at parse time, and the map can be appended when `init` arrives.
//
// VERIFIED IN REAL BROWSERS, not inferred: with a classic bridge, Chrome 151 and
// Firefox 153 both accept the late map, preserve one module instance across a diamond,
// and run an import cycle. With a MODULE bridge, Chrome accepts it and Firefox REJECTS
// it ("bare specifier … was not remapped to anything") — so testing Chrome alone would
// have shipped a sandbox where every cross-file import fails in Firefox.

import { ENTRY_PATH, isValidPath, type WidgetFile, isFrontendPath } from '~/widgets/files'
import { isAssetPointerPath } from '~/widgets/assets'
import { applyStarterPersistenceCompatibility } from './starterRuntimeCompatibility'

/** What the host posts to the sandbox for a bootable widget. */
export interface LinkedModules {
  /** `data:` URL of the entry module — the one thing boot() import()s. */
  entryUrl: string
  /**
   * The import map's `imports`. ABSENT for a single-file widget: no map is injected and
   * the runtime path stays byte-for-byte what it was before repos existed, which keeps
   * the overwhelmingly common case off the new code entirely.
   */
  imports?: Record<string, string>
  /** Total bytes of module URLs the iframe will hold — the guard, and telemetry. */
  bytes: number
}

export type LinkResult =
  | { ok: true; linked: LinkedModules }
  | { ok: false; error: string }

/**
 * Ceiling on the linked payload. Roughly 1.34x the tree (base64), so MAX_TREE_CHARS
 * (300k) lands near 400KB and this only trips on something pathological.
 */
export const MAX_LINKED_BYTES = 1_000_000

/**
 * Import-map key for a repo path.
 *
 * A BARE specifier prefix on purpose. A bare specifier normalises to itself, so the map
 * lookup is an exact string match — the most-exercised path in every engine. A relative
 * specifier would first have to URL-parse against the importer's base, and a data: URL's
 * base is opaque, so that parse fails; relying on what a map then does with the leftover
 * is spec-lawyering we should not ship.
 */
export function specifierFor(path: string): string {
  return `@w/${path}`
}

/** One import/export-from/dynamic-import specifier, with the offsets of the string
 *  literal's CONTENTS (not the quotes) so a rewrite can splice in place. */
export interface ImportRef {
  specifier: string
  start: number
  end: number
  /** Offset of the `import` / `export` keyword that opens the statement. With `end`
   *  (the closing quote is at `end`) it spans the whole declaration, which is what a
   *  parse-only lint needs to blank a static import before feeding the rest to a
   *  script parser — regex can't do that once an import spans lines. */
  statementStart: number
  /** `import('…')` — an expression, not a declaration; valid in script syntax and
   *  therefore never blanked by that lint. */
  dynamic: boolean
}

/**
 * Every module specifier in one file.
 *
 * A hand-written scanner, not a regex — the same reason scanWidgetCode.ts hand-rolls
 * `stripComments`: a regex cannot tell code from a string containing `import '` or a
 * comment containing `from "`, and this function's output drives a REWRITE. Because it
 * only ever reports the span of a string literal's contents, the worst a mistake can do
 * is mangle one specifier; it can never restructure the module into something that
 * parses but means something else.
 *
 * Tracks: single/double/template strings (with escapes), line and block comments, and
 * regex literals — the last because `/import 'x'/` is a valid regex and would otherwise
 * be read as code.
 */
export function importsOf(code: string): ImportRef[] {
  const out: ImportRef[] = []
  const n = code.length
  let i = 0
  // Whether a `/` here starts a regex literal or is division. Approximated the standard
  // way: a regex may follow an operator/keyword/open bracket, not a value.
  let prevSignificant = ''

  const readStringAt = (q: number): { value: string; start: number; end: number; next: number } | null => {
    const quote = code[q]!
    let j = q + 1
    let value = ''
    while (j < n && code[j] !== quote) {
      if (code[j] === '\\' && j + 1 < n) { value += code[j + 1]; j += 2; continue }
      if (quote === '`' && code[j] === '$' && code[j + 1] === '{') return null // interpolated — not a static specifier
      value += code[j]
      j++
    }
    if (j >= n) return null
    return { value, start: q + 1, end: j, next: j + 1 }
  }

  while (i < n) {
    const c = code[i]!
    // ── strings ──
    if (c === '"' || c === "'" || c === '`') {
      const s = readStringAt(i)
      if (!s) { i++; continue }
      i = s.next
      prevSignificant = 'str'
      continue
    }
    // ── comments ──
    if (c === '/' && code[i + 1] === '/') { while (i < n && code[i] !== '\n') i++; continue }
    if (c === '/' && code[i + 1] === '*') {
      i += 2
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++
      i += 2
      continue
    }
    // ── regex literal ──
    if (c === '/' && prevSignificant !== 'val' && prevSignificant !== 'str') {
      let j = i + 1
      let inClass = false
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue }
        if (code[j] === '[') inClass = true
        else if (code[j] === ']') inClass = false
        else if (code[j] === '/' && !inClass) break
        else if (code[j] === '\n') { j = n; break }
        j++
      }
      if (j < n) { i = j + 1; prevSignificant = 'val'; continue }
    }
    // ── import / export ... from '…'  and  import('…') ──
    if ((c === 'i' || c === 'e') && isWordStart(code, i)) {
      const word = readWord(code, i)
      if (word === 'import' || word === 'export') {
        const hit = specifierAfter(code, i + word.length, word === 'import')
        if (hit) {
          const s = readStringAt(hit)
          if (s) {
            out.push({
              specifier: s.value,
              start: s.start,
              end: s.end,
              statementStart: i,
              dynamic: word === 'import' && isDynamicImport(code, i + word.length)
            })
            i = s.next
            prevSignificant = 'val'
            continue
          }
        }
      }
      i += word.length
      prevSignificant = 'val'
      continue
    }
    if (/[A-Za-z0-9_$)\]]/.test(c)) prevSignificant = 'val'
    else if (!/\s/.test(c)) prevSignificant = 'op'
    i++
  }
  return out
}

/** `import(` — the first non-space character after the keyword opens a call. */
function isDynamicImport(code: string, from: number): boolean {
  let i = from
  while (i < code.length && /\s/.test(code[i]!)) i++
  return code[i] === '('
}

function isWordStart(code: string, i: number): boolean {
  const before = i > 0 ? code[i - 1]! : ' '
  return !/[A-Za-z0-9_$.]/.test(before)
}

function readWord(code: string, i: number): string {
  let j = i
  while (j < code.length && /[A-Za-z0-9_$]/.test(code[j]!)) j++
  return code.slice(i, j)
}

/**
 * Given the offset just past `import`/`export`, find the quote that opens this
 * statement's module specifier — or null when the statement has none (`export const x`,
 * `import.meta`, a bare identifier called `importantThing` already excluded upstream).
 *
 * Only these shapes carry one: `import(` … `'x'`, the side-effect form `import 'x'`, an
 * import clause followed by `from 'x'`, and `export { … } from 'x'` / `export * from 'x'`.
 * `export const`, `export function` and `export default` carry none. Scanning those for a
 * `from` read the strings and bodies of ordinary exports as imports: `export const NAME =
 * 'x'` imported x, and a function whose text said "moved from './y'" imported ./y, which
 * then failed to link with a missing-file error about a file nobody ever imported.
 */
function specifierAfter(code: string, from: number, isImport: boolean): number | null {
  const n = code.length
  let i = from
  // `import(` — dynamic import.
  while (i < n && /\s/.test(code[i]!)) i++
  if (isImport && code[i] === '(') {
    i++
    while (i < n && /\s/.test(code[i]!)) i++
    return code[i] === '"' || code[i] === "'" || code[i] === '`' ? i : null
  }
  // `import 'x'` — side-effect import.
  if (isImport && (code[i] === '"' || code[i] === "'" || code[i] === '`')) return i
  // `import.meta`: no specifier. Any other export than a re-export: no clause to look for.
  if (isImport && code[i] === '.') return null
  if (!isImport && code[i] !== '{' && code[i] !== '*') return null
  // Otherwise scan to the statement's `from` clause, which only ever sits outside the braces.
  // Multi-line `import { a,\n b } from 'x'` is normal, so a newline does not end the search.
  let depth = 0
  while (i < n) {
    const c = code[i]!
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (depth <= 0) {
      if (c === ';' || c === '=' || c === '(' || c === '"' || c === "'" || c === '`') return null
      if (c === 'f' && isWordStart(code, i) && readWord(code, i) === 'from') {
        i += 4
        while (i < n && /\s/.test(code[i]!)) i++
        return code[i] === '"' || code[i] === "'" || code[i] === '`' ? i : null
      }
    }
    i++
  }
  return null
}

/** True for a specifier that points at another file in this widget. */
function isRelative(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../')
}

/**
 * Resolve a relative specifier against the importing file's directory.
 * Returns null when it escapes the repo root or is otherwise unusable.
 */
export function resolvePath(fromPath: string, specifier: string): string | null {
  if (!isRelative(specifier)) return null
  const base = fromPath.split('/').slice(0, -1)
  const parts = specifier.split('/')
  const out = [...base]
  for (const p of parts) {
    if (p === '' || p === '.') continue
    if (p === '..') {
      if (!out.length) return null // escaped the root
      out.pop()
      continue
    }
    out.push(p)
  }
  const path = out.join('/')
  return isValidPath(path) ? path : null
}

/**
 * UTF-8-safe `data:` URL for a module.
 *
 * base64, not `encodeURIComponent`: percent-encoding expands JS source ~2x (it escapes
 * space, newline, `{`, `}`, `=`, `<`, `>`, `:`, `,`, `/`, `;` — most of a program),
 * while base64 is a flat 1.33x. `btoa` throws above code point 255, so the source is
 * UTF-8 encoded first; the bytes are fed through in chunks because
 * `String.fromCharCode(...bytes)` blows the call stack past ~100KB.
 */
export function moduleDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(source)
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  // The charset parameter is redundant (module scripts are UTF-8 by spec) but explicit.
  return `data:text/javascript;charset=utf-8;base64,${btoa(bin)}`
}

/**
 * The files that become part of the running document — everything except documentation.
 *
 * `.md` is the one extension a widget may hold that the sandbox can never load: it is
 * prose for a reader (~/widgets/docs), not a module. One definition, because two places
 * need the same answer and they must not drift: the linker (below) and the sandbox's
 * frameKey, which decides when a running iframe has to be thrown away.
 */
export function linkableFiles(files: readonly WidgetFile[]): WidgetFile[] {
  // Nor the backend half of an app widget: `backend/*` runs on the server and `app.json`
  // is its manifest. Keeping them out of the import map is what makes a backend-only
  // commit leave the running iframe alone (same frameKey), and what makes a frontend
  // `import './backend/x.js'` fail to link — the right outcome, since that code has no
  // business in the browser (call it with ctx.backend.call instead).
  //
  // Nor a file POINTER (`assets/report.pdf.json`, see ~/widgets/assets): it names bytes in
  // storage and is read through ctx.files, never imported. Keeping it out of the frame key
  // is what lets an edit to a document swap the bytes under a running widget instead of
  // tearing its iframe down.
  return files.filter((f) => !f.path.endsWith('.md') && isFrontendPath(f.path) && !isAssetPointerPath(f.path))
}

/**
 * Link a widget's files into an entry URL plus an import map.
 *
 * No topological order is needed and CYCLES ARE FINE — every file becomes its own
 * data: URL and the browser's module map does the rest, which is the main thing this
 * buys over nested data: URLs.
 *
 * Non-relative specifiers (`https://esm.sh/…`) pass through untouched: they are the
 * CDN imports the sandbox CSP already allows.
 *
 * MARKDOWN IS NOT LINKED. `.md` files are documentation (~/widgets/docs) — every widget
 * carries a README and most carry more under `docs/`, and none of it is a module. Feeding
 * them through here was actively harmful on two counts: each became a data: URL in the
 * import map that nothing could ever import (charged against MAX_LINKED_BYTES), and
 * `importsOf` ran over their prose — so a README containing the ordinary code sample
 * `import { fmt } from './lib/format.js'` inside a fence made the WHOLE widget fail to
 * link the moment that example drifted from the real tree. A doc must never be able to
 * stop a widget booting.
 */
export function linkWidgetFiles(files: readonly WidgetFile[], mode: 'widget' | 'link' = 'widget'): LinkResult {
  if (!files.length) return { ok: false, error: 'this widget has no code yet.' }
  const byPath = new Map(linkableFiles(files).map((f) => [f.path, f.code]))
  if (!byPath.size) return { ok: false, error: 'this widget has no code yet.' }
  // Only the exact original single-file program qualifies. Even an added file
  // is a customization; compatibility must never rewrite the user's work.
  if (mode === 'widget' && files.length === 1 && files[0]!.path === ENTRY_PATH) {
    try { byPath.set(ENTRY_PATH, applyStarterPersistenceCompatibility(byPath.get(ENTRY_PATH)!)) }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'The starter persistence fix could not be verified.' } }
  }
  const entry = mode === 'link'
    ? (byPath.has(ENTRY_PATH) ? ENTRY_PATH : [...byPath.keys()][0]!)
    : ENTRY_PATH
  if (!byPath.has(entry)) {
    return { ok: false, error: `this widget has no ${ENTRY_PATH} entry file.` }
  }

  // Rewrite each file's relative specifiers to bare `@w/…` keys, right to left so the
  // earlier offsets stay valid.
  const rewritten = new Map<string, string>()
  for (const [path, code] of byPath) {
    const refs = importsOf(code).filter((r) => isRelative(r.specifier))
    let out = code
    for (let i = refs.length - 1; i >= 0; i--) {
      const ref = refs[i]!
      const target = resolvePath(path, ref.specifier)
      // A missing extension is the single most likely authoring mistake — the sandbox
      // has no resolver, so `./lib/fmt` can never mean `lib/fmt.js` — and it lands HERE
      // rather than in the not-found branch below, because a path with no known
      // extension fails isValidPath and never resolves at all. Say the actual rule.
      if (!target) {
        const hint = /\.[A-Za-z0-9]+$/.test(ref.specifier)
          ? ''
          : ' Relative imports must include the file extension, e.g. "' + ref.specifier + '.js".'
        return { ok: false, error: `${path} imports "${ref.specifier}", which is not a file in this widget.${hint}` }
      }
      if (!byPath.has(target)) {
        return { ok: false, error: `${path} imports "${ref.specifier}" but there is no ${target} in this widget.` }
      }
      out = out.slice(0, ref.start) + specifierFor(target) + out.slice(ref.end)
    }
    rewritten.set(path, out)
  }

  const single = byPath.size === 1 && byPath.has(entry)
  const entryUrl = moduleDataUrl(rewritten.get(entry)!)
  if (single) {
    return { ok: true, linked: { entryUrl, bytes: entryUrl.length } }
  }

  const imports: Record<string, string> = {}
  let bytes = entryUrl.length
  for (const [path, code] of rewritten) {
    const url = path === entry ? entryUrl : moduleDataUrl(code)
    imports[specifierFor(path)] = url
    bytes += url.length
  }
  if (bytes > MAX_LINKED_BYTES) {
    return { ok: false, error: `this widget is too large to run (${Math.round(bytes / 1024)}KB of modules).` }
  }
  return { ok: true, linked: { entryUrl, imports, bytes } }
}
