// Adding files to a widget BY HAND — the Code tab's upload button.
//
// The build agent has six file tools; a person had none. Everything a widget is made of
// (a module, a JSON fixture, a stylesheet, a doc) is plain text the user may already have
// on disk, and until this existed the only way in was to paste it into the entry module.
//
// Pure: takes names and text, returns the tree to commit or the reason it cannot. The
// File/FileReader half belongs to the component, and the commit half to useWidgetVersions,
// so this stays unit-testable and usable from either.

import {
  ALLOWED_EXT,
  ENTRY_PATH,
  MAX_FILES,
  isValidPath,
  normalizeFiles,
  validateFiles,
  type WidgetFile
} from '~/widgets/files'
import { DOCS_DIR, README_PATH, isMarkdownPath } from '~/widgets/docs'

/** What the file picker offers. Aliased rather than restated: the picker must accept
 *  exactly what isValidPath accepts, and a second copy of the list would drift. */
export const UPLOAD_EXTENSIONS = ALLOWED_EXT

/** One file the user chose, already read as text. */
export interface UploadedFile {
  /** The name as the OS gave it — possibly with directories ('lib/format.js'). */
  name: string
  text: string
}

export interface UploadPlan {
  /** The tree to commit, or null when `error` is set. */
  files: WidgetFile[] | null
  /** Why the upload cannot be committed. User-facing. */
  error: string | null
  /** Paths that did not exist before. */
  added: string[]
  /** Paths that overwrote an existing file with different contents. */
  replaced: string[]
  /** Names that could never be widget files (wrong extension, unusable name). */
  rejected: string[]
}

/**
 * The widget path an uploaded file lands at.
 *
 * Two jobs. First, make an OS filename into something isValidPath accepts: POSIX
 * separators, no traversal, no characters outside the allowed set. Second, apply the
 * documentation layout — every markdown file except the README belongs under `docs/`
 * (see ~/widgets/docs), so an uploaded `guide.md` is filed there rather than dropped at
 * the root where nothing renders it.
 *
 * Returns null when the result could never be a widget file (wrong extension, or a name
 * that sanitises down to nothing).
 */
export function uploadPath(name: string): string | null {
  const cleaned = name
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    // Everything outside isValidPath's character class becomes a hyphen rather than being
    // dropped: a space-separated name stays legible ('my chart.js' -> 'my-chart.js').
    .map((seg) => seg.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean)
    // isValidPath caps depth at 5 segments. Keep the DEEPEST ones — the file and the
    // directories nearest it carry the meaning; a long absolute prefix does not.
    .slice(-5)
    .join('/')
  if (!cleaned) return null

  const path = isMarkdownPath(cleaned) && cleaned !== README_PATH && !cleaned.startsWith(`${DOCS_DIR}/`)
    ? `${DOCS_DIR}/${cleaned.split('/').pop()}`
    : cleaned
  return isValidPath(path) ? path : null
}

/**
 * Merge uploads into an existing tree.
 *
 * Uploads WIN over what is there: picking a file named like one the widget already has is
 * how you replace it, and that is the obvious reading of the gesture. The caller reports
 * `replaced` so the user finds out it happened.
 *
 * The result is validated as a whole (`validateFiles`) rather than per file, because the
 * limits that matter — MAX_FILES, MAX_TREE_CHARS — are properties of the tree. A rejected
 * upload changes nothing at all: there is no partial application.
 */
export function planUpload(tree: readonly WidgetFile[], uploads: readonly UploadedFile[]): UploadPlan {
  const empty: UploadPlan = { files: null, error: null, added: [], replaced: [], rejected: [] }
  if (!uploads.length) return { ...empty, error: 'No files were selected.' }

  const existing = new Map(tree.map((f) => [f.path, f.code]))
  const next = new Map(existing)
  const added: string[] = []
  const replaced: string[] = []
  const rejected: string[] = []

  for (const up of uploads) {
    const path = uploadPath(up.name)
    if (!path) {
      rejected.push(up.name)
      continue
    }
    // An upload whose text matches what is already stored is counted as neither: it
    // would commit a version identical to the one before it, and the user would be told
    // "1 replaced" about a change that does not exist.
    if (existing.has(path)) {
      if (existing.get(path) !== up.text && !replaced.includes(path)) replaced.push(path)
    } else if (!added.includes(path)) {
      added.push(path)
    }
    next.set(path, up.text)
  }

  if (!added.length && !replaced.length && rejected.length) {
    return {
      ...empty,
      rejected,
      error: `Nothing could be added. A widget holds ${UPLOAD_EXTENSIONS.join(', ')} files — `
        + `${rejected.slice(0, 4).join(', ')} cannot be one.`
    }
  }

  if (!added.length && !replaced.length) {
    return { ...empty, error: 'Those files are already in this widget, byte for byte — nothing to save.' }
  }

  const files = normalizeFiles([...next].map(([path, code]) => ({ path, code })))

  // A widget with no build yet has an EMPTY entry, and validateFiles is happy with that —
  // it checks that index.js EXISTS, not that it does anything. So dropping only helper
  // modules onto a brand-new widget would commit a version that cannot run and cannot say
  // why. Reachable in one gesture (new widget → Code tab → upload lib/), so it is worth
  // the check rather than the bug report.
  if (!files.find((f) => f.path === ENTRY_PATH)?.code.trim()) {
    return {
      ...empty,
      rejected,
      error: `This widget has no ${ENTRY_PATH} yet, and none of those files is one. `
        + `Include ${ENTRY_PATH} — it is the module the app runs.`
    }
  }

  const invalid = validateFiles(files)
  if (invalid) {
    // Name the cap that was hit in the terms the user is thinking in — they picked files,
    // so say how many the widget can hold, not what the tree validator calls it.
    return {
      ...empty,
      error: files.length > MAX_FILES
        ? `That would give the widget ${files.length} files (limit ${MAX_FILES}).`
        : invalid
    }
  }

  // `rejected` is deliberately not an error once something DID land: the upload takes
  // what it can, and the caller's summary says what that was.
  return { files, error: null, added, replaced, rejected }
}

/** A one-line summary of what an upload did, for the confirmation toast. */
export function describeUpload(plan: UploadPlan): string {
  const parts: string[] = []
  if (plan.added.length) parts.push(`${plan.added.length} added`)
  if (plan.replaced.length) parts.push(`${plan.replaced.length} replaced`)
  if (plan.rejected.length) parts.push(`${plan.rejected.length} skipped`)
  return parts.join(', ')
}
