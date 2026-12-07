// The widget tree a build turn is editing, plus the exact words the model reads back.
//
// ───────────────────────────── why this exists ─────────────────────────────
// `write_widget` took the COMPLETE module, so every edit of a large widget paid for the
// whole program four times in one turn (output tokens → assistant tool_use block →
// tool_result echo → next turn's prompt), and again in the verifier's repair round. Past
// ~20-40KB that no longer fits in a build's wall clock, deterministically. These tools let
// an edit cost the size of the EDIT.
//
// Everything here is pure: one draft, one `apply`, one string back. All three executors —
// the generate route, the widgets:build sweep, and the BYOK client loop — share it, for
// the same reason probe.ts is shared: three implementations of "what does the model see"
// would drift, and the sweep replays turns the route recorded.
//
// ─────────────────────── the tool results are the product ──────────────────
// A tool result is the model's entire feedback channel, so these strings are written to be
// ACTED ON, not merely accurate: they end in the next move, they name the file and the
// line, and a failure says what to do differently. Vagueness here costs a whole round.

import { isSizedModule, moduleSummary, outgrew, oversizedWriteNote } from './granularity'
import { BACKEND_DIR, ENTRY_PATH, isBackendPath, isManifestPath, isValidPath, MANIFEST_PATH, MAX_FILE_CHARS, MAX_FILES, MAX_TREE_CHARS, normalizeFiles, treeSize, type WidgetFile } from '~/widgets/files'
import { importsOf, resolvePath } from '~/widgets/moduleGraph'
import { DOCS_DIR, README_PATH, docHomeFor, isStrayDocPath } from '~/widgets/docs'
import { formatManifestIssues, parseManifest } from '~/widgets/apps/manifest'
import { assetDisplayPath, isAssetPointerPath } from '~/widgets/assets'
import { lineDiff } from './lineDiff'
import { locateEdit, nearestExcerpt } from './editMatch'
import { writeFeedback } from './moduleSyntax'
import type { WidgetToolMeta } from './turnEvents'

/** Bytes of file content this turn may read back. Reading fills the context window just as
 *  surely as writing does; past this the model must work with what it has. */
export const READ_BUDGET_CHARS = 120_000
/** The read budget of a SUBAGENT lane (a review agent reading the tree) — separate from
 *  the builder's, so a child's reads never starve the parent's. */
export const SUBAGENT_READ_BUDGET_CHARS = 100_000
/** Lines returned by an unbounded read_file before it truncates with a resume hint. */
export const READ_DEFAULT_LINES = 600
/** Consecutive failed edits of ONE path before the result orders a re-read. */
export const EDIT_FAIL_LIMIT = 2

/** What the last mutating `apply` did, for the transcript row (the model reads the
 *  prose result; the UI reads this). */
export interface RepoChange {
  op: 'create' | 'write' | 'edit' | 'delete' | 'move'
  path: string
  lines?: number
  bytes?: number
  line?: number
  replacements?: number
  added?: number
  removed?: number
}

/** The transcript-row meta of a change (what the tool row prints: lines, +/−, line). */
export function changeMeta(change: RepoChange | null): WidgetToolMeta | undefined {
  if (!change) return undefined
  const meta: WidgetToolMeta = {}
  for (const k of ['lines', 'bytes', 'line', 'replacements', 'added', 'removed'] as const) {
    const v = change[k]
    if (typeof v === 'number') meta[k] = v
  }
  return Object.keys(meta).length ? meta : undefined
}

export interface RepoDraft {
  /** Apply a file tool and return the string the model reads. Never throws. `scope` names
   *  the lane calling (a subagent's id); each lane has its own re-read de-dup and read
   *  budget, so a review agent's first read of index.js is never answered "unchanged since
   *  you read it" because the BUILDER read it. */
  apply(name: string, input: Record<string, unknown>, scope?: string): string
  /** What the last `apply` changed, or null when it changed nothing (a read, a refusal). */
  readonly lastChange: RepoChange | null
  /** Whether the last `apply` succeeded (a refused write, a missing file or a failed edit is false). */
  readonly lastOk: boolean
  /** The tree as it now stands. */
  snapshot(): WidgetFile[]
  /** Bumped on every mutation — the verifier arms once per round off this, rather than
   *  once per tool call (a round with four edits used to arm it four times). */
  readonly revision: number
  /** Whether this turn changed anything at all. */
  readonly dirty: boolean
  /** Paths written or edited this turn, in order — drives the UI's file chips. */
  readonly touched: string[]
}

const FILE_TOOLS = new Set(['list_files', 'read_file', 'write_file', 'edit_file', 'delete_file', 'move_file'])

/** Is this a tool this module owns? Lets an executor dispatch without a name list. */
export function isRepoTool(name: string): boolean {
  return FILE_TOOLS.has(name)
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function lineOf(text: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') line++
  return line
}

function fmtSize(chars: number): string {
  return chars < 1024 ? `${chars} B` : `${(chars / 1024).toFixed(1)} KB`
}

function countLines(code: string): number {
  return code ? code.split('\n').length : 0
}

/** SMALL FILES, ALWAYS (see ~/codegen/granularity): a write that leaves a code module over
 *  the limit says so while the model is still building, when a split costs least. */
function sizeNote(path: string, code: string, linesBefore: number): string {
  if (!isSizedModule(path)) return ''
  const lines = countLines(code)
  return outgrew(lines, linesBefore) ? oversizedWriteNote(path, lines) : ''
}

/** Named exports a file declares — the map's most useful column, and cheap. */
function exportsOf(code: string): string[] {
  const out = new Set<string>()
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]!)
  for (const m of code.matchAll(/export\s+(?:const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]!)
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = part.split(/\s+as\s+/).pop()?.trim()
      if (name) out.add(name)
    }
  }
  return [...out]
}

/**
 * A file index for the prompt: path, size, exports, imports, entry marker.
 *
 * What replaces inlining the whole program once a widget is large. Exported here rather
 * than in widgetPrompt so the tools and the prompt describe the repo identically.
 */
export function repoMap(files: readonly WidgetFile[]): string {
  const rows = files.map((f) => {
    const rel = importsOf(f.code).map((r) => r.specifier).filter((s) => s.startsWith('.'))
    const ex = exportsOf(f.code)
    // The module's own one-line description (its leading comment): with it a later build
    // picks the file it needs from the map instead of opening the others to find out.
    const about = isSizedModule(f.path) ? moduleSummary(f.code) : ''
    return [
      `${f.path}${f.path === ENTRY_PATH ? '  (entry)' : ''}`,
      `${countLines(f.code)} lines`,
      about ? `— ${about}` : '',
      ex.length ? `exports: ${ex.slice(0, 6).join(', ')}` : '',
      rel.length ? `imports: ${rel.join(', ')}` : ''
    ].filter(Boolean).join('   ')
  })
  return `${files.length} files · ${fmtSize(treeSize(files))}\n${rows.join('\n')}`
}

/**
 * Create the draft for one turn.
 *
 * `seed` is the version being edited — a legacy single-file widget arrives as one
 * index.js, so there is no second shape to handle here either.
 */
export function createRepoDraft(seed: readonly WidgetFile[]): RepoDraft {
  const files = new Map<string, string>(normalizeFiles(seed).map((f) => [f.path, f.code]))
  const seedLines = new Map([...files].map(([path, code]) => [path, countLines(code)]))
  // Per lane: which LINES of which text it has been shown this turn (for the re-read de-dup),
  // and how much. Lines, not files: a file longer than one read was marked read after its
  // first page, so asking for the next page was answered "unchanged since you read it".
  const readByScope = new Map<string, Map<string, { code: string, seen: [number, number][] }>>()
  const readCharsByScope = new Map<string, number>()
  let scope = 'main'
  const readThisTurn = {
    /** Does this lane already have every line of [from, to) as the file stands now? */
    has: (path: string, code: string, from: number, to: number) => {
      const r = readByScope.get(scope)?.get(path)
      if (!r || r.code !== code) return false
      let at = from
      for (const [a, b] of [...r.seen].sort((x, y) => x[0] - y[0])) if (a <= at && b > at) at = b
      return at >= to
    },
    add: (path: string, code: string, from: number, to: number) => {
      let m = readByScope.get(scope)
      if (!m) { m = new Map(); readByScope.set(scope, m) }
      const r = m.get(path)
      if (r && r.code === code) r.seen.push([from, to])
      else m.set(path, { code, seen: [[from, to]] })
    },
    /** This lane's copy is in doubt (an edit missed): its next read answers with the text. */
    forget: (path: string) => { readByScope.get(scope)?.delete(path) },
    delete: (path: string) => { for (const m of readByScope.values()) m.delete(path) }
  }
  const readBudget = () => (scope === 'main' ? READ_BUDGET_CHARS : SUBAGENT_READ_BUDGET_CHARS)
  const editFailures = new Map<string, number>()
  const touched: string[] = []
  let revision = 0
  let dirty = false
  let lastChange: RepoChange | null = null
  let lastOk = true

  const known = () => [...files.keys()].sort()
  const listing = () => known().slice(0, 12).join(', ') + (files.size > 12 ? ` … (${files.size} total)` : '')

  /** `knows`: the model has the whole new text — it wrote the file, or had read all of it
   *  before this edit. */
  function mark(path: string, knows: boolean): void {
    revision++
    dirty = true
    const code = files.get(path) ?? ''
    if (knows) readThisTurn.add(path, code, 0, countLines(code))
    else readThisTurn.forget(path)
    editFailures.delete(path)
    if (!touched.includes(path)) touched.push(path)
  }

  /** The pointer guard, shared by write/edit (through refuseWrite), delete and move. */
  function refusePointer(path: string): string | null {
    if (!isAssetPointerPath(path)) return null
    return `${path} is a pointer to the uploaded file ${assetDisplayPath(path)} — the user's file, not code. `
      + 'It cannot be written, edited, moved or deleted by the builder. Read it with ctx.files '
      + '(ctx.files.url / ctx.files.read) or show it with ctx.embed.file / ctx.files.open; '
      + 'the user adds and removes files from the Code tab or the chat "+" menu.'
  }

  /** Guard shared by every write. Returns a refusal string, or null to proceed.
   *  `vacating` is a path that will be gone after this write (a rename's source),
   *  so the file-count and tree-size checks see the net result rather than
   *  treating the destination as a brand-new file sitting next to the old one. */
  function refuseWrite(path: string, content: string, adding: boolean, vacating?: string): string | null {
    // A file POINTER (assets/<name>.<ext>.json) names an uploaded image/video/PDF/Word/Excel
    // file's bytes in storage. Only uploads and the file editors write one: a pointer the
    // model wrote would name bytes that don't exist (or someone else's), and the build's
    // commit keeps the head's pointers anyway (withHeadAssets) — so refuse it here, where
    // the refusal costs one round and says what to do instead.
    const pointerRefusal = refusePointer(path)
    if (pointerRefusal) return pointerRefusal
    if (!isValidPath(path)) {
      return `Invalid path "${path}". Use a relative POSIX path with an extension — chart.js, `
        + 'lib/format.js, data.json. No leading slash, no ".." segments.'
    }
    // The documentation layout, enforced where it is cheapest: at the tool boundary, on
    // CREATE only. A refusal here costs one round and names the destination; letting the
    // file land costs a verifier round to notice it and a move_file to fix it — and until
    // then the Docs tab does not show a doc the model believes it wrote. An EXISTING
    // stray (an old widget, an installed artifact) stays editable: refusing to let the
    // model touch a file it can see is the one outcome worse than the misplacement.
    if (adding && isStrayDocPath(path)) {
      return `Documentation goes in one of two places: ${README_PATH} at the root, or ${DOCS_DIR}/ for `
        + `everything else. Write it to ${docHomeFor(path)} instead of "${path}".`
    }
    // The app manifest is validated where it is written, for the same reason the docs
    // layout is: a bad `app.json` that lands costs a verifier round to notice and a deploy
    // that fails later with the same message, while a refusal here costs one round and
    // names the exact field. Edits go through this too (the caller passes the merged text),
    // so a half-applied edit cannot leave an unparseable manifest in the tree.
    if (isManifestPath(path)) {
      const parsed = parseManifest(content)
      if (!parsed.ok) {
        return `${MANIFEST_PATH} was not written — it is invalid:\n${formatManifestIssues(parsed.issues)}\n`
          + 'Fix these and write it again (version 1, a lowercase slug, a name, then only the api/jobs/events/tools/collections/membership/channels/permissions/secrets you use).'
      }
    }
    // Only modules run on the server. A data file belongs in a collection (ctx.db) and a
    // note under docs/; refusing on CREATE keeps the backend upload a pure module graph.
    if (adding && isBackendPath(path) && !path.endsWith('.js')) {
      return `Only .js modules may live under ${BACKEND_DIR}/ (the backend is uploaded as a Worker's module graph). `
        + 'Put data in a collection declared in app.json and read it with ctx.db, and notes under docs/.'
    }
    if (content.length > MAX_FILE_CHARS) {
      return `${path} would be ${content.length} characters, over the ${MAX_FILE_CHARS} limit for one file. Split it into modules.`
    }
    const occupied = files.size - (vacating && files.has(vacating) && vacating !== path ? 1 : 0)
    if (adding && occupied >= MAX_FILES) {
      return `This widget already has ${files.size} files (limit ${MAX_FILES}). Consolidate or delete one before adding another.`
    }
    const next = treeSize(
      [...files].filter(([p]) => p !== path && p !== vacating).map(([p, c]) => ({ path: p, code: c }))
    ) + content.length
    if (next > MAX_TREE_CHARS) {
      return `That would put the widget at ${fmtSize(next)}, over the ${fmtSize(MAX_TREE_CHARS)} limit. Remove or shorten something first.`
    }
    return null
  }

  /** Importers of `path` that would dangle if it went away. */
  function importersOf(path: string): string[] {
    const out: string[] = []
    for (const [p, code] of files) {
      if (p === path) continue
      for (const ref of importsOf(code)) {
        if (ref.specifier.startsWith('.') && resolvePath(p, ref.specifier) === path) { out.push(p); break }
      }
    }
    return out
  }

  function doList(input: Record<string, unknown>): string {
    const under = str(input.path).replace(/\/+$/, '')
    const sel = known().filter((p) => !under || p === under || p.startsWith(`${under}/`))
    if (!sel.length) { lastOk = false; return `No files under "${under}". The repo has: ${listing()}` }
    return repoMap(sel.map((p) => ({ path: p, code: files.get(p)! })))
  }

  function doRead(input: Record<string, unknown>): string {
    const path = str(input.path)
    const code = files.get(path)
    if (code === undefined) {
      lastOk = false
      return `No file at "${path}". The repo has: ${listing()}`
        + (files.size > 12 ? ' Call list_files for all of them.' : '')
    }
    // Re-read de-duplication. The largest saving available and trivially correct: a file
    // unchanged since this turn already read it teaches the model nothing new, and the
    // body would cost its full size in context again.
    const lines = code.split('\n')
    const offset = Math.min(Math.max(0, Math.floor(Number(input.offset) || 0)), lines.length - 1)
    const limit = Math.max(1, Math.floor(Number(input.limit) || READ_DEFAULT_LINES))
    const to = Math.min(lines.length, offset + limit)
    if (readThisTurn.has(path, code, offset, to)) {
      return `${path} is unchanged since you read it earlier this turn (${countLines(code)} lines). `
        + 'Use what you already have rather than re-reading it.'
    }
    if ((readCharsByScope.get(scope) ?? 0) >= readBudget()) {
      return `Read budget for this turn is used up (${fmtSize(readBudget())}). Work with the files you have `
        + 'already read, or edit with a short, uniquely-anchored old_string.'
    }
    const slice = lines.slice(offset, to)
    readThisTurn.add(path, code, offset, to)
    readCharsByScope.set(scope, (readCharsByScope.get(scope) ?? 0) + slice.join('\n').length)
    const numbered = slice.map((l, i) => `${String(offset + i + 1).padStart(5)}→${l}`).join('\n')
    const more = to < lines.length
      ? `\n…(truncated at line ${to} of ${lines.length} — read_file with offset: ${to} for the rest)`
      : ''
    return `${path} (${lines.length} lines)\n${numbered}${more}`
  }

  function doWrite(input: Record<string, unknown>): string {
    const path = str(input.path)
    const content = str(input.content)
    const adding = !files.has(path)
    const refusal = refuseWrite(path, content, adding)
    if (refusal) { lastOk = false; return refusal }
    const previous = files.get(path)
    files.set(path, content)
    mark(path, true)
    lastChange = { op: adding ? 'create' : 'write', path, lines: countLines(content), bytes: content.length }
    const note = adding && path !== ENTRY_PATH && !importersOf(path).length
      ? ` Nothing imports ${path} yet — add the import in the file that needs it.`
      : ''
    return `${adding ? 'Created' : 'Wrote'} ${path} (${countLines(content)} lines, ${fmtSize(content.length)}). `
      + `${files.size} files in the widget.${note}${sizeNote(path, content, seedLines.get(path) ?? 0)}${writeFeedback(path, content, previous)}`
  }

  function doEdit(input: Record<string, unknown>): string {
    const path = str(input.path)
    let oldStr = str(input.old_string)
    let newStr = str(input.new_string)
    const all = input.replace_all === true
    const code = files.get(path)
    if (code === undefined) { lastOk = false; return `No file at "${path}". The repo has: ${listing()}` }

    const fail = (msg: string): string => {
      lastOk = false
      const n = (editFailures.get(path) ?? 0) + 1
      editFailures.set(path, n)
      readThisTurn.forget(path)
      // A deterministic anti-loop guard, not prompt-hope: a model that keeps guessing at an
      // anchor will keep failing the same way until something tells it to go look.
      const nudge = n > EDIT_FAIL_LIMIT
        ? ` You have now failed to edit ${path} ${n} times — call read_file("${path}") and copy the text exactly, or replace the file with write_file.`
        : ''
      return msg + nudge
    }

    if (!oldStr) return fail(`edit_file needs a non-empty old_string. To create or replace a whole file, use write_file.`)
    if (oldStr === newStr) return fail('edit_file failed: old_string and new_string are identical, so there is nothing to change.')

    // Exact first; then the three ways a correct edit misses without the model being able to
    // see why (line endings, read_file's own "12→" prefixes, indentation). See editMatch.
    const found = locateEdit(code, oldStr, newStr)
    if (!found) {
      const near = nearestExcerpt(code, oldStr)
      return fail(
        `edit_file failed: old_string does not appear in ${path}. Nothing was changed.`
        + (near ? ` The closest text in the file is:\n${near}\nCopy old_string from these lines (without the line numbers) and try again.` : '')
      )
    }
    oldStr = found.oldStr
    newStr = found.newStr
    const hits = found.hits
    if (oldStr === newStr) return fail('edit_file failed: the file already reads that way, so there is nothing to change.')

    if (hits.length > 1 && !all) {
      const where = hits.slice(0, 5).map((i) => lineOf(code, i)).join(', ')
      return fail(
        `edit_file failed: old_string appears ${hits.length} times in ${path} (lines ${where}). Nothing was changed. `
        + 'Add surrounding lines to make it unique, or pass replace_all: true to change every occurrence.'
      )
    }

    const next = all ? code.split(oldStr).join(newStr) : code.slice(0, hits[0]!) + newStr + code.slice(hits[0]! + oldStr.length)
    const refusal = refuseWrite(path, next, false)
    if (refusal) { lastOk = false; return refusal }
    const knows = readThisTurn.has(path, code, 0, countLines(code))
    files.set(path, next)
    mark(path, knows)
    const diff = lineDiff(oldStr, newStr)
    lastChange = {
      op: 'edit',
      path,
      lines: countLines(next),
      replacements: all ? hits.length : 1,
      ...(all ? {} : { line: lineOf(code, hits[0]!) }),
      added: diff.added * (all ? hits.length : 1),
      removed: diff.removed * (all ? hits.length : 1)
    }
    return (all
      ? `Edited ${path}: ${hits.length} replacements. The file is now ${countLines(next)} lines.`
      : `Edited ${path}: 1 replacement at line ${lineOf(code, hits[0]!)}. The file is now ${countLines(next)} lines.`)
      + (found.note ? ` ${found.note}` : '')
      + sizeNote(path, next, seedLines.get(path) ?? 0)
      + writeFeedback(path, next, code)
  }

  function doDelete(input: Record<string, unknown>): string {
    const path = str(input.path)
    if (!files.has(path)) { lastOk = false; return `No file at "${path}". The repo has: ${listing()}` }
    if (path === ENTRY_PATH) {
      lastOk = false
      return `${ENTRY_PATH} is the entry point the app imports and cannot be deleted. Rewrite it with write_file instead.`
    }
    const pointerRefusal = refusePointer(path)
    if (pointerRefusal) { lastOk = false; return pointerRefusal }
    const importers = importersOf(path)
    files.delete(path)
    revision++
    dirty = true
    readThisTurn.delete(path)
    lastChange = { op: 'delete', path }
    return `Deleted ${path}. ${files.size} files left.`
      + (importers.length ? ` WARNING: still imported by ${importers.join(', ')} — fix those imports or the widget will not load.` : '')
  }

  function doMove(input: Record<string, unknown>): string {
    const from = str(input.from)
    const to = str(input.to)
    const code = files.get(from)
    if (code === undefined) { lastOk = false; return `No file at "${from}". The repo has: ${listing()}` }
    if (files.has(to)) { lastOk = false; return `${to} already exists. Delete it first, or pick another name.` }
    if (from === ENTRY_PATH) {
      lastOk = false
      return `${ENTRY_PATH} is the entry point the app imports and cannot be renamed.`
    }
    const fromRefusal = refusePointer(from)
    if (fromRefusal) { lastOk = false; return fromRefusal }
    const refusal = refuseWrite(to, code, true, from)
    if (refusal) { lastOk = false; return refusal }

    files.delete(from)
    files.set(to, code)

    // Rewrite the specifiers that pointed at the old path, and the moved file's own
    // relative imports (its directory may have changed). A rename that silently breaks
    // every importer is worse than refusing to rename.
    const fixed: string[] = []
    for (const [p, c] of [...files]) {
      const refs = importsOf(c).filter((r) => r.specifier.startsWith('.'))
      let out = c
      let changed = false
      for (let i = refs.length - 1; i >= 0; i--) {
        const ref = refs[i]!
        const target = resolvePath(p === to ? from : p, ref.specifier)
        if (!target) continue
        const nextTarget = target === from ? to : target
        const spec = relativeSpecifier(p, nextTarget)
        if (spec && spec !== ref.specifier) {
          out = out.slice(0, ref.start) + spec + out.slice(ref.end)
          changed = true
        }
      }
      if (changed) { files.set(p, out); fixed.push(p) }
    }
    revision++
    dirty = true
    if (!touched.includes(to)) touched.push(to)
    lastChange = { op: 'move', path: to, lines: countLines(code), bytes: code.length }
    return `Renamed ${from} → ${to}.`
      + (fixed.length ? ` Rewrote imports in ${fixed.join(', ')}.` : '')
  }

  return {
    apply(name, input, lane) {
      scope = lane || 'main'
      lastChange = null
      lastOk = true
      switch (name) {
        case 'list_files': return doList(input)
        case 'read_file': return doRead(input)
        case 'write_file': return doWrite(input)
        case 'edit_file': return doEdit(input)
        case 'delete_file': return doDelete(input)
        case 'move_file': return doMove(input)
        default: lastOk = false; return `Unknown tool: ${name}`
      }
    },
    get lastChange() { return lastChange },
    get lastOk() { return lastOk },
    snapshot: () => normalizeFiles([...files].map(([path, code]) => ({ path, code }))),
    get revision() { return revision },
    get dirty() { return dirty },
    get touched() { return touched }
  }
}

/** A `./`-prefixed specifier from `fromPath` to `target`. */
function relativeSpecifier(fromPath: string, target: string): string | null {
  const from = fromPath.split('/').slice(0, -1)
  const to = target.split('/')
  const name = to.pop()!
  let i = 0
  while (i < from.length && i < to.length && from[i] === to[i]) i++
  const up = from.length - i
  const down = to.slice(i)
  const parts = [...Array.from({ length: up }, () => '..'), ...down, name]
  const spec = parts.join('/')
  return up === 0 ? `./${spec}` : spec
}
