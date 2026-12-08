// Flat widget file paths → the nested shape Nuxt UI's `UTree` renders.
//
// Pure and DOM-free so the nesting, ordering and badge rules are unit-testable without
// mounting anything — which matters more than usual here, because UTree goes through
// reka-ui's TreeRoot/TreeItem with provide/inject and roving focus, and asserting tree
// STRUCTURE through a mounted component tests the library rather than this logic.
//
// Lives under widgets/ rather than codegen/: a widget's file tree is a property of the
// widget, and the Code tab renders it whether or not any AI is involved.

import { ENTRY_PATH, type WidgetFile } from '~/widgets/files'
import { ASSET_TYPES, assetDisplayPath, fileExtension, isAssetPointerPath, type AssetKind } from '~/widgets/assets'

/** One row in the explorer. Directories are synthesised — nothing stores them. */
export interface FileTreeItem {
  /** Basename, which is what the row shows. */
  label: string
  /**
   * Full repo path for a file (`lib/format.js`), or the directory prefix WITH a trailing
   * slash for a folder (`lib/`).
   *
   * This doubles as UTree's key, and passing `:get-key` is MANDATORY: its default key is the
   * LABEL, so `index.js` and `src/index.js` would collide into one node and expansion state
   * would jump between them.
   */
  path: string
  kind: 'file' | 'dir'
  children?: FileTreeItem[]
  /**
   * Set on files only. UTree renders its folder/chevron affordance ONLY when `icon` is
   * absent and `children` is non-empty, so leaving this undefined is exactly how a
   * directory row is expressed — setting any icon on a folder would suppress the chevron.
   */
  icon?: string
  /** The entry module the host imports — badged, and never deletable. */
  isEntry?: boolean
  /** Has unsaved edits in the editor. */
  dirty?: boolean
  /** The agent is writing this file right now. */
  streaming?: boolean
}

/** Extension → icon. Kept here rather than in the component so the mapping is testable
 *  and so a tree built for any other surface looks the same. */
const ASSET_ICONS: Record<AssetKind, string> = {
  image: 'i-lucide-image',
  video: 'i-lucide-film',
  audio: 'i-lucide-music',
  pdf: 'i-lucide-file-text',
  word: 'i-lucide-file-type',
  excel: 'i-lucide-sheet',
  text: 'i-lucide-notepad-text',
  slides: 'i-lucide-presentation'
}

function iconFor(path: string): string {
  // An uploaded file's pointer (`assets/report.pdf.json`) reads as the file it names.
  if (isAssetPointerPath(path)) {
    const ext = fileExtension(assetDisplayPath(path))
    const kind = ext ? ASSET_TYPES[ext]?.kind : undefined
    return kind ? ASSET_ICONS[kind] : 'i-lucide-file'
  }
  if (path.endsWith('.json')) return 'i-lucide-braces'
  if (path.endsWith('.css')) return 'i-lucide-paintbrush'
  if (path.endsWith('.md')) return 'i-lucide-file-text'
  return 'i-lucide-file-code-2'
}

export interface BuildFileTreeOptions {
  /** Paths with unsaved editor edits. */
  dirty?: readonly string[]
  /** Path currently being written by the agent, if any. */
  streaming?: string | null
}

/**
 * Build the nested tree.
 *
 * Ordering rule: **directories first, then files, each alphabetically by raw code units** —
 * except that the entry module always sorts first among root files, because it is the one
 * the reader is looking for. Comparison is a bare `<` and never `localeCompare`, which is
 * locale-dependent and would order the same widget differently for a Turkish or Swedish
 * user.
 *
 * `files` is expected in the canonical order `normalizeFiles()` produces, but this does not
 * depend on that — it sorts what it is given, so a tree built from a jsonb round-trip that
 * reordered the array renders identically.
 */
export function buildFileTree(
  files: readonly WidgetFile[],
  opts: BuildFileTreeOptions = {}
): FileTreeItem[] {
  const dirty = new Set(opts.dirty ?? [])
  const roots: FileTreeItem[] = []
  // Directory path (with trailing slash) → the node holding its children.
  const dirs = new Map<string, FileTreeItem>()

  /** The array a file with these leading segments belongs in, creating directories as
   *  needed. With no segments the loop does not run and this is `roots`. */
  function containerFor(segments: string[]): FileTreeItem[] {
    let siblings = roots
    let sofar = ''
    for (const seg of segments) {
      sofar += `${seg}/`
      let node = dirs.get(sofar)
      if (!node) {
        // No `icon`: that absence is what makes UTree draw the folder + chevron.
        node = { label: seg, path: sofar, kind: 'dir', children: [] }
        dirs.set(sofar, node)
        siblings.push(node)
      }
      siblings = node.children!
    }
    return siblings
  }

  for (const f of files) {
    const segments = f.path.split('/')
    // A pointer is labelled with the file's name (`report.pdf`), not `report.pdf.json`.
    const base = segments.pop()!
    const name = isAssetPointerPath(f.path) ? base.slice(0, -'.json'.length) : base
    const siblings = containerFor(segments)
    siblings.push({
      label: name,
      path: f.path,
      kind: 'file',
      icon: iconFor(f.path),
      ...(f.path === ENTRY_PATH ? { isEntry: true } : {}),
      ...(dirty.has(f.path) ? { dirty: true } : {}),
      ...(opts.streaming === f.path ? { streaming: true } : {})
    })
  }

  sortLevel(roots)
  return roots
}

function sortLevel(items: FileTreeItem[]): void {
  items.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
    if (a.isEntry !== b.isEntry) return a.isEntry ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
  for (const it of items) if (it.children) sortLevel(it.children)
}

/**
 * Find a node by path.
 *
 * Needed because UTree's `v-model` holds the ITEM OBJECT, not its key (it forwards straight
 * to reka-ui's `TreeRoot`, whose `TreeItem :value="item"`). Binding a path string there
 * selects nothing, silently.
 */
export function findTreeItem(items: readonly FileTreeItem[], path: string | null): FileTreeItem | undefined {
  if (!path) return undefined
  for (const it of items) {
    if (it.path === path) return it
    const hit = it.children ? findTreeItem(it.children, path) : undefined
    if (hit) return hit
  }
  return undefined
}

/** Every directory key, for seeding `v-model:expanded` so a fresh tree opens fully. */
export function allDirPaths(items: readonly FileTreeItem[]): string[] {
  const out: string[] = []
  for (const it of items) {
    if (it.kind === 'dir') {
      out.push(it.path)
      if (it.children) out.push(...allDirPaths(it.children))
    }
  }
  return out
}
