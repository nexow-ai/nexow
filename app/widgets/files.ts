// A widget's SOURCE TREE — the "repo" a widget is, replacing the single code string.
//
// Pure and dependency-free on purpose: the IndexedDB driver, the cloud driver, the collab
// driver, the Nitro routes and starter/scripts all need the same answers, and none of them
// may import each other (same rule as ./db/prune.ts and ./db/codeHash.ts).
//
// ────────────────────────── WHY A TREE AT ALL ──────────────────────────
// Not for storage efficiency — see the note on write amplification below, it does NOT get
// sparse. The reason is the BUILD TURN. When a widget is one string, every edit makes the
// model re-emit the whole program: as output tokens, as the assistant tool_use block, as the
// tool_result echo, and again in the next turn's prompt. Past ~20-40KB that no longer fits
// in a build's wall clock, and the failure is deterministic — the retry rebuilds the same
// request and dies at the same point. Addressing one file at a time is what makes an edit
// cost the size of the edit instead of the size of the program.
//
// ──────────────────────── WHY AN ARRAY, NOT A RECORD ───────────────────
// `Record<path, string>` is the obvious shape and it is wrong here: POSTGRES jsonb DOES NOT
// PRESERVE OBJECT KEY ORDER. It normalises keys (by length, then bytewise). A record written
// through IndexedDB (structured clone — insertion order kept) and the same record round-tripped
// through user_docs come back ordered DIFFERENTLY. Everything that derives a canonical
// serialisation from the tree — the content hash, the sandbox frame key, the file strip —
// would then disagree between privacy mode and cloud mode, for some widgets only. An array
// survives jsonb verbatim. (Same class of cross-backend divergence app/sync/docStore.ts exists
// to prevent.)
//
// The cost of an array is that duplicate paths are representable; normalizeFiles() is the one
// write-path chokepoint that removes them.

/** One module in a widget's tree. `path` is POSIX-relative to the widget root. */
export interface WidgetFile {
  path: string
  code: string
}

/** The module the host imports. Every widget has exactly one, and it is the file that must
 *  export `render` — a `render` in a helper file is not an entry point. */
export const ENTRY_PATH = 'index.js'

// ─────────────────────────── APP WIDGETS: THE BACKEND HALF ───────────────────────────
// A widget with an `app.json` manifest and a `backend/` folder is an APP widget: the
// frontend half (everything else) still runs in the sandbox iframe exactly as before, and
// the backend half is deployed as its own server-side Worker (see ~/widgets/apps/*). Both
// halves live in ONE tree and ONE version, so a commit is always a coherent pair — but the
// sandbox must never link `backend/*` into the running document, and the backend must never
// be fed to the frontend scanners. These three predicates are the whole split; every
// frontend-only chokepoint (linkableFiles, scannableCode, frameKey) reads them.

/** The manifest that makes a tree an app widget. */
export const MANIFEST_PATH = 'app.json'
/** The folder whose modules run on the server, and its entry. */
export const BACKEND_DIR = 'backend'
export const BACKEND_ENTRY = 'backend/index.js'

/** True for `backend/index.js` and everything under `backend/`. */
export function isBackendPath(path: string): boolean {
  return path === BACKEND_ENTRY || path.startsWith(`${BACKEND_DIR}/`)
}

export function isManifestPath(path: string): boolean {
  return path === MANIFEST_PATH
}

/** The files the FRONTEND runtime and scanners may see. */
export function isFrontendPath(path: string): boolean {
  return !isBackendPath(path) && !isManifestPath(path)
}

/** Caps. MAX_TREE_CHARS is the load-bearing one: a version doc carries the whole tree, and
 *  screen_collab_docs constrains `pg_column_size(data) <= 524288` (0129_screen_collab.sql).
 *  300k chars keeps a version doc under that even UNCOMPRESSED, with room for the envelope
 *  (prompt, provenance, usage). Exceeding it on a shared screen would otherwise be dropped
 *  by the RPC with no error the author ever sees. */
/** 48, up from 32 (2026-10): an app widget adds `app.json` plus a handful of backend
 *  modules on top of an ordinary tree, and one number for every widget keeps the backend
 *  split out of this module and out of the SQL sanitizer. `sanitize_widget_files` and
 *  requestGuards.FIELD_CAPS carry hard-coded copies, pinned equal by tests. */
export const MAX_FILES = 48
export const MAX_TREE_CHARS = 300_000
/** Per-file cap. Deliberately the SAME number as the tree: a single-file widget is the
 *  common shape, so an independent (smaller) per-file ceiling only ever refused trees the
 *  storage could hold — an imported or pasted single module of 120k characters was rejected
 *  with "split it into modules" while 300k of it spread over three files was fine. The only
 *  real ceiling is the version doc's, so that is the only one left (#117). */
export const MAX_FILE_CHARS = MAX_TREE_CHARS

/** Extensions a widget may contain. Deliberately short: `.js` is the only thing the sandbox
 *  can import, and the rest exist to be read by the widget's own code (a fetched `.json`
 *  fixture, a `.css` string, a `.md` note). Anything else is a path the runtime cannot use. */
export const ALLOWED_EXT = ['.js', '.json', '.css', '.md'] as const

/** POSIX-relative, no traversal, no absolutes, no backslashes, bounded length.
 *
 *  This is a SECURITY boundary as well as a tidiness one: a path from an installed
 *  marketplace artifact ends up as an import-map key inside the sandbox document, so it is
 *  attacker-influenced input. The SQL sanitizer enforces the same shape server-side — neither
 *  side may be the only check. */
export function isValidPath(path: string): boolean {
  if (typeof path !== 'string') return false
  if (path.length === 0 || path.length > 120) return false
  if (!/^[A-Za-z0-9._/-]+$/.test(path)) return false
  if (path.startsWith('/') || path.endsWith('/')) return false
  // Rejects '..' and '.' as SEGMENTS (not as substrings — 'my.file.js' is fine) and any
  // empty segment from a '//' run.
  if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false
  if (path.split('/').length > 5) return false
  return ALLOWED_EXT.some((ext) => path.endsWith(ext))
}

/**
 * Canonical form: entry first, then every other file sorted by path.
 *
 * The order is part of the tree's IDENTITY (hashWidgetFiles and frameKey both serialise in
 * this order), so it must be deterministic on every device. That is why the comparison is a
 * bare `<` on the raw string and NOT localeCompare — localeCompare is locale-dependent, so a
 * Turkish or Swedish locale would order the same tree differently and silently produce a
 * different hash for identical code.
 *
 * Duplicate paths collapse LAST-WINS (a later write overrides an earlier one), and invalid
 * paths are dropped rather than throwing: this runs on read as well as write, and a single
 * bad path in an installed artifact must cost that file, not the whole widget.
 */
export function normalizeFiles(files: readonly WidgetFile[]): WidgetFile[] {
  const byPath = new Map<string, string>()
  for (const f of files) {
    if (!f || !isValidPath(f.path)) continue
    byPath.set(f.path, typeof f.code === 'string' ? f.code : '')
  }
  const entry = byPath.has(ENTRY_PATH) ? [{ path: ENTRY_PATH, code: byPath.get(ENTRY_PATH)! }] : []
  const rest = [...byPath.entries()]
    .filter(([p]) => p !== ENTRY_PATH)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([path, code]) => ({ path, code }))
  return [...entry, ...rest]
}

/** Total source characters in a tree. */
export function treeSize(files: readonly WidgetFile[]): number {
  let n = 0
  for (const f of files) n += f.code.length
  return n
}

/**
 * The one shape a stored version can be in that this module hides from everyone else.
 *
 * `code` is the LEGACY field: every version written before repos has it, and so does every
 * artifact already published to the marketplace. There is no migration that can reach all of
 * those — they live in user_docs, in screen_collab_docs, in exported backup bundles, in
 * starter/*​/template.json and in marketplace_assets rows, none of which an IndexedDB
 * upgrade() callback can touch. So the migration is this read adapter, and it is total: a
 * legacy version ALWAYS reads as exactly one file at ENTRY_PATH, which is also what keeps its
 * content hash unchanged (see hashWidgetFiles).
 */
export interface VersionLike {
  code?: string
  files?: WidgetFile[]
}

/** THE read adapter. Every reader goes through this and sees only files. */
export function versionFiles(v: VersionLike | null | undefined): WidgetFile[] {
  if (!v) return [{ path: ENTRY_PATH, code: '' }]
  if (v.files?.length) {
    const files = normalizeFiles(v.files)
    // normalizeFiles DROPS invalid paths, so a version whose `files` are all unusable
    // (a tampered backup, a payload from before the SQL sanitizer knew this key) would
    // otherwise read back as an EMPTY tree: entryCode and scannableCode return '', the
    // dedupe key collapses, and the runtime is handed nothing to link. The legacy
    // single-file shape is the honest answer there — `code` is always the entry.
    if (files.length) return files
  }
  return [{ path: ENTRY_PATH, code: v.code ?? '' }]
}

/**
 * The ENTRY module's source alone.
 *
 * For the narrow set of callers that need byte-exact round-tripping rather than "the widget's
 * code" — readEmbedWidget compares `embedWidgetCode(input) === code` to decide whether a
 * website-embed widget is still editable, and a joined tree would never match. Use
 * scannableCode() for anything that INSPECTS code; using this one there would silently stop
 * seeing everything outside index.js.
 */
export function entryCode(v: VersionLike | null | undefined): string {
  const files = versionFiles(v)
  return files.find((f) => f.path === ENTRY_PATH)?.code ?? files[0]?.code ?? ''
}

/**
 * EVERY file's source, joined — what the static scanners must read.
 *
 * This is a privacy boundary, not a convenience. scanWidgetCode surfaces the venues a widget
 * names and whether it fetches its own data; lintWidgetCode flags raw network calls and
 * unproxied remote assets. A `fetch(` hidden in lib/net.js has to trip all of that exactly as
 * one in index.js does — a scanner that only ever saw the entry file would under-report what
 * a widget does, which is worse than not reporting at all.
 *
 * Joined with newlines so a file that ends inside a line comment cannot swallow the first
 * line of the next one. Only `.js` files carry code; data files would produce false positives.
 */
export function scannableCode(v: VersionLike | null | undefined): string {
  // Frontend files only: the backend half never reaches the sandbox, so a `fetch(` in
  // backend/net.js is not a sandbox violation and a venue it names is not a connection the
  // VIEWER needs (the deployer's connections serve it). ~/widgets/apps/tree.ts has the
  // backend-side readers.
  return versionFiles(v)
    .filter((f) => f.path.endsWith('.js') && isFrontendPath(f.path))
    .map((f) => f.code)
    .join('\n')
}

/** Why this tree cannot be stored, or null when it can. Message is user-facing. */
export function validateFiles(files: readonly WidgetFile[]): string | null {
  if (!files.length) return 'A widget needs at least one file.'
  for (const f of files) {
    if (!isValidPath(f.path)) {
      return `'${f.path}' is not a usable path — use a relative path like chart.js or lib/format.js, ending in ${ALLOWED_EXT.join(', ')}.`
    }
    if (f.code.length > MAX_FILE_CHARS) {
      return `${f.path} is too large (${f.code.length} characters, limit ${MAX_FILE_CHARS}). Split it into smaller modules.`
    }
  }
  if (!files.some((f) => f.path === ENTRY_PATH)) {
    return `A widget needs an ${ENTRY_PATH} entry file — that is the module the app imports.`
  }
  if (files.length > MAX_FILES) {
    return `Too many files (${files.length}, limit ${MAX_FILES}).`
  }
  const size = treeSize(files)
  if (size > MAX_TREE_CHARS) {
    return `This widget is too large to save (${size} characters, limit ${MAX_TREE_CHARS}).`
  }
  return null
}

/**
 * Is this tree just the one entry file? The common case by far, and several paths are
 * deliberately byte-for-byte identical to their pre-repo behaviour when it holds: the linker
 * injects no import map, the frame key hashes the bare source, and the content hash matches
 * what hashWidgetCode produced before repos existed.
 */
export function isSingleFile(files: readonly WidgetFile[]): boolean {
  return files.length === 1 && files[0]!.path === ENTRY_PATH
}

/**
 * The canonical serialisation of a tree — the input to both the content hash and the sandbox
 * frame key, and the ONLY place that mapping is defined.
 *
 * A single entry file serialises to its bare source. That identity is not cosmetic: FNV
 * hashes computed by hashWidgetCode are already baked into published marketplace_assets rows,
 * into every starter/widgets/*​/template.json, and into widget_templates.code_hash. If a
 * one-file repo hashed differently, published commits would stop deduping against local
 * versions (doubling every installed widget's version rail), the starter seed would republish
 * all ten examples, and every pre-repo version would read as tampered.
 *
 * The multi-file form separates path from code, and file from file, with a NUL — a byte
 * isValidPath rejects outright and which cannot occur in JavaScript source. That is what
 * makes the mapping injective: no arrangement of one tree's contents can serialise to
 * another's. Written as an escape, never as a literal NUL, so the file stays plain text.
 */
export function canonicalTree(files: readonly WidgetFile[]): string {
  if (isSingleFile(files)) return files[0]!.code
  return files.map((f) => `${f.path}\u0000${f.code}`).join('\u0000')
}

/**
 * The pair a commit actually stores, from whatever the caller had.
 *
 * `files` is written ONLY when the widget has more than one file. That is deliberate: a
 * single-file widget then stores byte-for-byte what it stored before repos existed — no new
 * key in the doc, no change to its content hash, and nothing for the publish sanitizers or
 * an older client to trip over. The tree only starts costing anything once it earns it.
 *
 * `code` is always the ENTRY module, so every legacy reader keeps working and a client on an
 * older deploy that receives a multi-file version runs index.js and fails on its first
 * unresolved import — a legible error rather than a blank tile.
 */
export function commitFields(input: { code?: string; files?: readonly WidgetFile[] }): { code: string; files?: WidgetFile[] } {
  const tree = input.files?.length
    ? normalizeFiles(input.files)
    : [{ path: ENTRY_PATH, code: input.code ?? '' }]
  const code = tree.find((f) => f.path === ENTRY_PATH)?.code ?? tree[0]?.code ?? ''
  return isSingleFile(tree) ? { code } : { code, files: tree }
}
