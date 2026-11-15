// Creating, renaming and deleting a widget's text files BY HAND — the Code tab's file
// actions. Pure: takes the tree and a change, returns the tree to commit or the reason it
// cannot be. The commit lives in useWidgetVersions (`editFiles`), beside saveDocs/addFiles.
//
// Rules, each one a guard against committing a widget that silently stops working:
//  - the entry module and the README are structural: never renamed or deleted;
//  - uploaded-file pointers (`assets/*.json`) are NOT text — they have their own remove;
//  - a `.js` other modules import is not renamed or deleted from under them;
//  - markdown other than the README lives under `docs/` (see ~/widgets/docs), so a new
//    `notes.md` is filed there rather than dropped where nothing renders it.

import { ENTRY_PATH, isValidPath, validateFiles, type WidgetFile } from '~/widgets/files'
import { README_PATH, isStrayDocPath, docHomeFor } from '~/widgets/docs'
import { isAssetPointerPath } from '~/widgets/assets'
import { importsOf, resolvePath } from '~/widgets/moduleGraph'

export interface FileOpsChange {
  /** Unsaved text edits to apply in the same commit, path → full text. */
  edits?: Record<string, string>
  /** New empty files. */
  create?: readonly string[]
  rename?: ReadonlyArray<{ from: string; to: string }>
  remove?: readonly string[]
}

export interface FileOpsPlan {
  files: WidgetFile[] | null
  error: string | null
  /** Every path the commit touches, for its label. */
  changed: string[]
  /** Where a created/renamed file ended up (a `.md` may be re-filed), by requested path. */
  landed: Record<string, string>
}

/** The path a hand-typed name becomes: trimmed, POSIX separators, markdown re-filed. */
export function normalizeNewPath(raw: string): string {
  const path = raw.trim().replace(/\\/g, '/').replace(/^\.?\//, '')
  return isStrayDocPath(path) ? docHomeFor(path) : path
}

/** Modules (other than `path` itself) that import `path` relatively. */
function importersOf(tree: ReadonlyMap<string, string>, path: string): string[] {
  const out: string[] = []
  for (const [from, code] of tree) {
    if (from === path || !from.endsWith('.js')) continue
    if (importsOf(code).some((r) => r.specifier.startsWith('.') && resolvePath(from, r.specifier) === path)) out.push(from)
  }
  return out
}

function starterText(path: string): string {
  return path.endsWith('.json') ? '{}\n' : ''
}

export function planFileOps(tree: readonly WidgetFile[], change: FileOpsChange): FileOpsPlan {
  const refuse = (error: string): FileOpsPlan => ({ files: null, error, changed: [], landed: {} })
  const next = new Map(tree.map((f) => [f.path, f.code]))
  for (const [path, text] of Object.entries(change.edits ?? {})) {
    if (next.has(path)) next.set(path, text)
  }
  const changed = new Set(Object.keys(change.edits ?? {}))
  const landed: Record<string, string> = {}

  for (const raw of change.remove ?? []) {
    if (raw === ENTRY_PATH) return refuse(`${ENTRY_PATH} is the module the app runs — it cannot be deleted.`)
    if (raw === README_PATH) return refuse(`${README_PATH} cannot be deleted — empty it instead.`)
    if (isAssetPointerPath(raw)) return refuse(`'${raw}' is an uploaded file — remove it from the file viewer.`)
    if (!next.has(raw)) return refuse(`There is no file '${raw}'.`)
    const users = importersOf(next, raw)
    if (users.length) return refuse(`${users[0]} imports '${raw}' — change that import first.`)
    next.delete(raw)
    changed.add(raw)
  }

  for (const { from, to: rawTo } of change.rename ?? []) {
    const to = normalizeNewPath(rawTo)
    if (from === to) continue
    if (from === ENTRY_PATH) return refuse(`${ENTRY_PATH} is the module the app runs — it cannot be renamed.`)
    if (from === README_PATH) return refuse(`${README_PATH} stays where it is — it is the page everyone reads first.`)
    if (isAssetPointerPath(from) || isAssetPointerPath(to)) return refuse('Uploaded files cannot be renamed here.')
    if (!next.has(from)) return refuse(`There is no file '${from}'.`)
    if (!isValidPath(to)) return refuse(`'${to}' is not a usable path — use a relative path like lib/format.js, ending in .js, .json, .css or .md.`)
    if (next.has(to)) return refuse(`A file '${to}' already exists.`)
    const users = importersOf(next, from)
    if (users.length) return refuse(`${users[0]} imports '${from}' — change that import first.`)
    next.set(to, next.get(from)!)
    next.delete(from)
    landed[rawTo] = to
    changed.add(from)
    changed.add(to)
  }

  for (const raw of change.create ?? []) {
    const path = normalizeNewPath(raw)
    if (!isValidPath(path)) return refuse(`'${raw.trim()}' is not a usable path — use a relative path like lib/format.js, ending in .js, .json, .css or .md.`)
    if (isAssetPointerPath(path)) return refuse('Uploaded files are added with the upload button.')
    if (next.has(path)) return refuse(`A file '${path}' already exists.`)
    next.set(path, starterText(path))
    landed[raw] = path
    changed.add(path)
  }

  const files = [...next].map(([path, code]) => ({ path, code }))
  const invalid = validateFiles(files)
  if (invalid) return refuse(invalid)
  return { files, error: null, changed: [...changed], landed }
}

/** The commit's label on the rail. */
export function fileOpsLabel(change: FileOpsChange, landed: Record<string, string>): string {
  const c = change.create?.[0]
  const r = change.rename?.[0]
  const d = change.remove?.[0]
  if (c && !r && !d) return `(created ${landed[c] ?? c})`
  if (r && !c && !d) return `(renamed ${r.from} → ${landed[r.to] ?? r.to})`
  if (d && !c && !r) return `(deleted ${d})`
  return '(edited files)'
}
