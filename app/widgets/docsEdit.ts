// Saving docs a person edited — pure, so the one decision (what tree gets committed, or why
// nothing is) is tested without a store.
//
// One save is ONE commit: the pages written, removed or renamed AND the pictures/videos added
// in the same edit go into a single version, built on the version being read (the rail's
// pick) — the same base saveCode / addFiles use. Two commits for one "Save" would put a
// half-done version (pictures without the page that shows them) on the rail.
//
// The layout rules are the builder's (~/widgets/docs): README.md at the root, everything else
// under docs/. A page may only be created or renamed INTO one of those homes; a stray page
// that already exists stays editable where it is (refusing an edit of a file the person can
// see is worse than its misplacement).

import { DOCS_DIR, README_PATH, isDocPath, isMarkdownPath } from '~/widgets/docs'
import { ENTRY_PATH, MAX_FILES, isValidPath, normalizeFiles, validateFiles, type WidgetFile } from '~/widgets/files'
import { MAX_ASSETS, assetPointerPath, isAssetPointerPath, serializePointer, type AssetPointer } from '~/widgets/assets'

export interface DocsChange {
  /** Pages to write, whole text each. */
  pages?: ReadonlyArray<{ path: string; text: string }>
  /** Pages to delete (README.md never). */
  remove?: readonly string[]
  /** Pages to move. Applied before `pages`, so an edit can rename and rewrite in one save. */
  rename?: ReadonlyArray<{ from: string; to: string }>
  /** Pictures / videos added by this edit (putAsset's pointers), at their display or pointer path. */
  put?: ReadonlyArray<{ path: string; pointer: AssetPointer }>
}

export interface DocsSavePlan {
  files: WidgetFile[] | null
  error: string | null
  /** Every path the commit touches, for its label. */
  changed: string[]
}

/** `docs/<slug>.md` for a page title the person typed (`Getting started` → `docs/getting-started.md`). */
export function docPagePath(title: string): string | null {
  const slug = title
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
  if (!slug) return null
  const path = `${DOCS_DIR}/${slug}.md`
  return isValidPath(path) ? path : null
}

/** The label a docs commit carries on the rail. */
export function docsCommitLabel(changed: readonly string[]): string {
  const pages = changed.filter(isMarkdownPath)
  if (pages.length === 1) return `(edited ${pages[0]})`
  return '(edited docs)'
}

export function planDocsSave(tree: readonly WidgetFile[], change: DocsChange): DocsSavePlan {
  const refuse = (error: string): DocsSavePlan => ({ files: null, error, changed: [] })
  const before = new Map(tree.map((f) => [f.path, f.code]))
  const next = new Map(before)

  if (!before.get(ENTRY_PATH)?.trim()) {
    return refuse('This widget has no build yet — docs describe a version, so build it first.')
  }

  for (const { from, to } of change.rename ?? []) {
    if (from === to) continue
    if (from === README_PATH) return refuse(`${README_PATH} stays where it is — it is the page everyone reads first.`)
    if (!next.has(from) || !isMarkdownPath(from)) return refuse(`There is no page '${from}' to rename.`)
    if (!isDocPath(to) || !isValidPath(to)) return refuse(`'${to}' is not a docs page — pages live under ${DOCS_DIR}/.`)
    if (next.has(to)) return refuse(`A page '${to}' already exists.`)
    next.set(to, next.get(from)!)
    next.delete(from)
  }

  for (const path of change.remove ?? []) {
    if (path === README_PATH) return refuse(`${README_PATH} cannot be deleted — empty it instead.`)
    if (!isMarkdownPath(path)) return refuse(`'${path}' is not a docs page.`)
    next.delete(path)
  }

  for (const { path, text } of change.pages ?? []) {
    // A new page must land in one of the two homes; an existing stray stays editable.
    if (!before.has(path) && !next.has(path) && !isDocPath(path)) {
      return refuse(`'${path}' is not a docs page — use ${README_PATH} or ${DOCS_DIR}/<name>.md.`)
    }
    if (!isMarkdownPath(path) || !isValidPath(path)) return refuse(`'${path}' is not a usable page name.`)
    next.set(path, text)
  }

  for (const { path, pointer } of change.put ?? []) {
    const p = assetPointerPath(path)
    if (!isAssetPointerPath(p) || !isValidPath(p)) return refuse(`'${path}' is not a usable file name.`)
    next.set(p, serializePointer(pointer))
  }

  const changed = [...new Set([...next.keys(), ...before.keys()])]
    .filter((p) => next.get(p) !== before.get(p))
    .sort()
  if (!changed.length) return refuse('Nothing changed — the docs are already saved.')

  const files = normalizeFiles([...next].map(([path, code]) => ({ path, code })))
  const assetCount = files.filter((f) => isAssetPointerPath(f.path)).length
  if (assetCount > MAX_ASSETS) return refuse(`A widget holds up to ${MAX_ASSETS} files (this would be ${assetCount}).`)
  const invalid = validateFiles(files)
  if (invalid) {
    return refuse(files.length > MAX_FILES ? `That would give the widget ${files.length} files (limit ${MAX_FILES}).` : invalid)
  }
  return { files, error: null, changed }
}
