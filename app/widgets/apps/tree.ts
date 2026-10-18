// Splitting an app widget's tree into its halves.
//
// One tree, one version, two runtimes: the sandbox iframe gets the frontend files, the
// deployed Worker gets `backend/*`, and `app.json` is read by the host. The predicates
// live in ~/widgets/files (so the import-free leaf owns the path rule); this module is the
// convenience layer every reader of a WHOLE tree should go through instead of filtering
// by path themselves.

import {
  BACKEND_ENTRY,
  MANIFEST_PATH,
  isBackendPath,
  isFrontendPath,
  type VersionLike,
  type WidgetFile,
  versionFiles
} from '~/widgets/files'
import { parseManifest, type ManifestValidation } from '~/widgets/apps/manifest'

export interface SplitTree {
  frontend: WidgetFile[]
  backend: WidgetFile[]
  manifest: WidgetFile | null
}

export function splitTree(files: readonly WidgetFile[]): SplitTree {
  const out: SplitTree = { frontend: [], backend: [], manifest: null }
  for (const f of files) {
    if (f.path === MANIFEST_PATH) out.manifest = f
    else if (isBackendPath(f.path)) out.backend.push(f)
    else if (isFrontendPath(f.path)) out.frontend.push(f)
  }
  return out
}

/** An app widget carries BOTH halves of the contract: the manifest and the backend entry.
 *  One without the other is an ordinary widget with a stray file (and the lint says so). */
export function isAppWidget(files: readonly WidgetFile[]): boolean {
  let manifest = false
  let entry = false
  for (const f of files) {
    if (f.path === MANIFEST_PATH) manifest = true
    else if (f.path === BACKEND_ENTRY) entry = true
  }
  return manifest && entry
}

/** The same question asked of a stored version. */
export function isAppVersion(v: VersionLike | null | undefined): boolean {
  return isAppWidget(versionFiles(v))
}

export function frontendFiles(files: readonly WidgetFile[]): WidgetFile[] {
  return files.filter((f) => isFrontendPath(f.path))
}

export function backendFiles(files: readonly WidgetFile[]): WidgetFile[] {
  return files.filter((f) => isBackendPath(f.path))
}

/** The parsed manifest of a tree — null when the tree has no `app.json` at all, a
 *  validation result otherwise (which may be `ok: false`). */
export function appManifestOf(files: readonly WidgetFile[]): ManifestValidation | null {
  const file = files.find((f) => f.path === MANIFEST_PATH)
  if (!file) return null
  return parseManifest(file.code)
}
