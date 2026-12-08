// A widget's BINARY files — images, video, audio, PDF, Word, Excel — as POINTERS in its tree.
//
// Pure and dependency-free beyond ./files, for the same reason ./files is: the IndexedDB
// driver, the cloud driver, the Nitro build routes, the repo drafts and the components all
// need the same answers, and none of them may import each other.
//
// ───────────────────────────── WHY A POINTER FILE ─────────────────────────────
// The version tree is TEXT, capped at 300k characters, and copied whole into every version
// (see MAX_TREE_CHARS in ./files). A 5 MB PDF can't live in it, and a base64 image in it
// would re-upload with every edit for ever. So the bytes live in storage, once, named by
// their sha256 (`widget-files/<owner>/<sha256>.<ext>`, see ./assetStore), and the tree
// holds a small JSON file that names them:
//
//   assets/q3-report.pdf.json   →   {"$asset":1,"name":"Q3 report.pdf","sha256":"…",…}
//
// That file is an ordinary `.json` text file, which is the whole point. It already passes
// every gate a tree goes through — isValidPath, validateFiles, FIELD_CAPS, the SQL
// sanitize_widget_files, the repo registry's body cap — and so it rides every hop a tree
// rides (versions, forks, publish/install, previousFiles to the model) with NO new key. The
// multi-file work found FIVE separate hops that each silently dropped a new `files` key;
// this design gives none of them anything new to drop.
//
// Content-addressed bytes make history free: an edit is a new sha, so every older version
// keeps pointing at the bytes it was saved with, and the version rail IS the document's
// edit history.
//
// ───────────────────────────── WHERE POINTERS ARE NOT ─────────────────────────────
// A pointer is not code. It is kept out of every code path by path alone (cheap,
// deterministic, never parses): the linker / frame key (moduleGraph.linkableFiles), the
// scanners (files.scannableCode — already .js-only), the demo-data key (codeTree below).
// The model may not create, edit, delete or move one (codegen/repoDraft); a build result
// keeps the HEAD's pointers, never its own (withHeadAssets), so a file uploaded while a
// build ran survives the build's commit.

import { ENTRY_PATH, MAX_FILES, canonicalTree, isValidPath, normalizeFiles, validateFiles, type WidgetFile } from '~/widgets/files'

/** The folder pointers live in. */
export const ASSETS_DIR = 'assets'
/** What makes a pointer's path a valid widget path: `.json` is in ALLOWED_EXT. */
const POINTER_SUFFIX = '.json'

/** The device copy of widget files (privacy mode) — ./assetStore owns it; named here, in the
 *  leaf module, so a device wipe (~/backup) can delete it without importing the store. */
export const WIDGET_FILES_DB_NAME = 'nexow-widget-files'

/** One file's ceiling. Matches the `widget-files` bucket's file_size_limit (0196). */
export const MAX_ASSET_BYTES = 50 * 1024 * 1024
/** Files per widget. Counted inside MAX_FILES, leaving room for the code. */
export const MAX_ASSETS = 24

export type AssetKind = 'image' | 'video' | 'audio' | 'pdf' | 'word' | 'excel' | 'text' | 'slides'

interface AssetType {
  kind: AssetKind
  /** The content type the bytes are STORED with — chosen by extension, never by the
   *  browser's File.type, which is empty for half the formats on some platforms and
   *  `application/vnd.ms-excel` for a .csv on Windows. The bucket's allowed_mime_types
   *  (0196) is exactly this column. */
  mime: string
}

/** Every format a widget may hold, by stored extension. The ONE definition: the bucket's
 *  MIME allow-list, the pickers' accept filters and the viewers' dispatch all derive from
 *  it. */
export const ASSET_TYPES: Readonly<Record<string, AssetType>> = {
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  gif: { kind: 'image', mime: 'image/gif' },
  webp: { kind: 'image', mime: 'image/webp' },
  avif: { kind: 'image', mime: 'image/avif' },
  bmp: { kind: 'image', mime: 'image/bmp' },
  svg: { kind: 'image', mime: 'image/svg+xml' },
  mp4: { kind: 'video', mime: 'video/mp4' },
  m4v: { kind: 'video', mime: 'video/mp4' },
  webm: { kind: 'video', mime: 'video/webm' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  ogv: { kind: 'video', mime: 'video/ogg' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  aac: { kind: 'audio', mime: 'audio/aac' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  flac: { kind: 'audio', mime: 'audio/flac' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
  doc: { kind: 'word', mime: 'application/msword' },
  docx: { kind: 'word', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xls: { kind: 'excel', mime: 'application/vnd.ms-excel' },
  xlsx: { kind: 'excel', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { kind: 'excel', mime: 'text/csv' },
  pptx: { kind: 'slides', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  md: { kind: 'text', mime: 'text/markdown' },
  txt: { kind: 'text', mime: 'text/plain' },
  json: { kind: 'text', mime: 'application/json' }
}

/** File-picker filter covering every asset format (extensions plus their MIME types). */
export const ASSET_ACCEPT = [
  ...Object.keys(ASSET_TYPES).map((ext) => `.${ext}`),
  ...new Set(Object.values(ASSET_TYPES).map((t) => t.mime))
].join(',')

/** Extensions of one kind, for a narrower picker. */
export function assetExtensions(kinds?: readonly AssetKind[]): string[] {
  return Object.entries(ASSET_TYPES)
    .filter(([, t]) => !kinds || kinds.includes(t.kind))
    .map(([ext]) => ext)
}

/** What the tree stores for one binary file. Field order is fixed (see serializePointer). */
export interface AssetPointer {
  $asset: 1
  /** The name the user gave it — display only, never a path. */
  name: string
  kind: AssetKind
  mime: string
  /** Bytes. */
  size: number
  /** Lowercase hex SHA-256 of the bytes — the storage name. */
  sha256: string
  /** Stored extension, lowercase, a key of ASSET_TYPES. */
  ext: string
  /** The account whose `widget-files` folder holds the bytes. '' when the bytes only
   *  ever lived on this device (privacy mode without an account). */
  owner: string
  /** A video's poster frame: sha256 of a JPEG stored beside it. */
  poster?: string
  /** Editor-specific extras that are not bytes (reserved; kept small). */
  meta?: Record<string, unknown>
}

const SHA256_RE = /^[0-9a-f]{64}$/
const OWNER_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i
/** `assets/…/<base>.<ext>.json` — the extension in front of `.json` names the format. */
const POINTER_PATH_RE = /^assets\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.([a-z0-9]+)\.json$/

/** The lowercase extension of a file name, or null. */
export function fileExtension(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return null
  const ext = base.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : null
}

/** The kind of an uploaded file, or null when a widget cannot hold it. Extension first
 *  (it is what the user sees); the browser's MIME type only rescues an extension-less
 *  name. */
export function assetKindOf(file: { name: string; type?: string }): AssetKind | null {
  const ext = fileExtension(file.name)
  if (ext && ASSET_TYPES[ext]) return ASSET_TYPES[ext]!.kind
  const type = (file.type || '').toLowerCase()
  if (!type) return null
  return Object.values(ASSET_TYPES).find((t) => t.mime === type)?.kind ?? null
}

/** The extension a file is STORED under: its own when known, else the canonical one for
 *  its MIME type. `jpeg` stays `jpeg` — the name is the user's. */
export function assetExtOf(file: { name: string; type?: string }): string | null {
  const ext = fileExtension(file.name)
  if (ext && ASSET_TYPES[ext]) return ext
  const type = (file.type || '').toLowerCase()
  const hit = Object.entries(ASSET_TYPES).find(([, t]) => t.mime === type)
  return hit ? hit[0] : null
}

/** Is this path a pointer? By PATH only — every exclusion must be cheap and must agree. */
export function isAssetPointerPath(path: string): boolean {
  const m = POINTER_PATH_RE.exec(path)
  return !!m && !!ASSET_TYPES[m[1]!]
}

/** `assets/report.pdf.json` → `assets/report.pdf`: what the explorer and zip show. */
export function assetDisplayPath(path: string): string {
  return isAssetPointerPath(path) ? path.slice(0, -POINTER_SUFFIX.length) : path
}

/** `assets/report.pdf` (or the pointer path itself) → `assets/report.pdf.json`. */
export function assetPointerPath(displayOrPointer: string): string {
  return displayOrPointer.endsWith(POINTER_SUFFIX) ? displayOrPointer : `${displayOrPointer}${POINTER_SUFFIX}`
}

/**
 * A path-safe slug for an uploaded name, keeping its extension.
 *
 * isValidPath accepts `[A-Za-z0-9._-]` and 120 characters, so `Q3 Report (final).pdf`
 * becomes `Q3-Report-final.pdf`, a name made only of non-ASCII letters (`報告.pdf`) becomes
 * `file-<sha8>.pdf`, and a long one is cut to 60 characters — all with room for
 * `assets/` + `.json` and a folder or two.
 */
export function assetSlug(name: string, ext: string, sha256: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '')
  const cleaned = base
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60)
    .replace(/[-.]+$/g, '')
  return `${cleaned || `file-${sha256.slice(0, 8)}`}.${ext}`
}

/** The pointer path a NEW upload lands at. */
export function assetPathFor(name: string, ext: string, sha256: string): string {
  return `${ASSETS_DIR}/${assetSlug(name, ext, sha256)}${POINTER_SUFFIX}`
}

/** Build a pointer. Throws on a format the widget can't hold or a malformed hash. */
export function makeAssetPointer(input: {
  name: string
  ext: string
  size: number
  sha256: string
  owner: string
  poster?: string
  meta?: Record<string, unknown>
}): AssetPointer {
  const ext = input.ext.toLowerCase()
  const type = ASSET_TYPES[ext]
  if (!type) throw new Error(`A widget can't hold .${ext} files.`)
  if (!SHA256_RE.test(input.sha256)) throw new Error('Invalid file hash.')
  return {
    $asset: 1,
    name: (input.name || `file.${ext}`).slice(0, 200),
    kind: type.kind,
    mime: type.mime,
    size: Math.max(0, Math.floor(input.size)),
    sha256: input.sha256,
    ext,
    owner: OWNER_RE.test(input.owner) ? input.owner.toLowerCase() : '',
    ...(input.poster && SHA256_RE.test(input.poster) ? { poster: input.poster } : {}),
    ...(input.meta && Object.keys(input.meta).length ? { meta: input.meta } : {})
  }
}

/** Fixed key order, so the same pointer always serialises to the same text — the tree's
 *  hash, and with it dedupe and the repo commit id, depend on it. */
export function serializePointer(p: AssetPointer): string {
  const ordered: AssetPointer = {
    $asset: 1,
    name: p.name,
    kind: p.kind,
    mime: p.mime,
    size: p.size,
    sha256: p.sha256,
    ext: p.ext,
    owner: p.owner,
    ...(p.poster ? { poster: p.poster } : {}),
    ...(p.meta ? { meta: p.meta } : {})
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

/**
 * Read a pointer back, or null when the text isn't one.
 *
 * Untrusted input — it arrives in installed marketplace artifacts and model-touched
 * trees — so every field is checked, and the kind/MIME are re-derived from the
 * extension rather than believed.
 */
export function parseAssetPointer(text: string): AssetPointer | null {
  if (typeof text !== 'string' || text.length > 4000) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o.$asset !== 1) return null
  if (typeof o.ext !== 'string' || !ASSET_TYPES[o.ext]) return null
  if (typeof o.sha256 !== 'string' || !SHA256_RE.test(o.sha256)) return null
  if (typeof o.size !== 'number' || !Number.isFinite(o.size) || o.size < 0 || o.size > MAX_ASSET_BYTES) return null
  if (typeof o.owner !== 'string' || !OWNER_RE.test(o.owner)) return null
  const type = ASSET_TYPES[o.ext]!
  return {
    $asset: 1,
    name: typeof o.name === 'string' && o.name ? o.name.slice(0, 200) : `file.${o.ext}`,
    kind: type.kind,
    mime: type.mime,
    size: Math.floor(o.size),
    sha256: o.sha256,
    ext: o.ext,
    owner: o.owner.toLowerCase(),
    ...(typeof o.poster === 'string' && SHA256_RE.test(o.poster) ? { poster: o.poster } : {}),
    ...(o.meta && typeof o.meta === 'object' && !Array.isArray(o.meta) ? { meta: o.meta as Record<string, unknown> } : {})
  }
}

/** One asset in a tree: where its pointer sits and what it says. */
export interface WidgetAsset {
  /** The pointer's path (`assets/report.pdf.json`). */
  path: string
  /** What the user sees (`assets/report.pdf`). */
  displayPath: string
  pointer: AssetPointer
}

/** Every readable asset in a tree, in tree order. A pointer path whose text doesn't parse
 *  is skipped — it still counts as a pointer for the exclusions (path-based), so it can't
 *  reach the linker either. */
export function assetFiles(files: readonly WidgetFile[]): WidgetAsset[] {
  const out: WidgetAsset[] = []
  for (const f of files) {
    if (!isAssetPointerPath(f.path)) continue
    const pointer = parseAssetPointer(f.code)
    if (pointer) out.push({ path: f.path, displayPath: assetDisplayPath(f.path), pointer })
  }
  return out
}

/** One asset by pointer path OR display path. */
export function findAsset(files: readonly WidgetFile[], path: string): WidgetAsset | null {
  const pointerPath = assetPointerPath(path)
  return assetFiles(files).find((a) => a.path === pointerPath) ?? null
}

/** The tree without its pointers — what the code-keyed caches (demo data) hash, so that
 *  editing a document does not orphan a recording of the program that shows it. */
export function codeTree(files: readonly WidgetFile[]): WidgetFile[] {
  return files.filter((f) => !isAssetPointerPath(f.path))
}

/** THE demo-data key: the recorder (useWidgetBridge) and the reader (community
 *  widgetArtifact) must both call this, or every published demo silently goes missing.
 *  Identical to `canonicalTree(files)` for any tree without pointers, so every key
 *  recorded before files existed still matches. */
export function demoTreeKey(files: readonly WidgetFile[]): string {
  return canonicalTree(codeTree(files))
}

/**
 * A build result, with the HEAD's pointers in place of its own.
 *
 * The model can't write pointers (repoDraft refuses), but a build's tree is a snapshot of
 * the version it started from — so without this, a file the user uploaded, edited or
 * removed WHILE the build ran would be reverted by the build's commit. Head wins, always:
 * that also discards a pointer a model (or an MCP client replacing the whole tree)
 * fabricated. A tree with no pointers on either side comes back untouched — byte-identical
 * — so nothing about an ordinary build's hash changes.
 */
export function withHeadAssets(
  result: readonly WidgetFile[],
  head: readonly WidgetFile[] | null | undefined
): WidgetFile[] {
  const headPointers = (head ?? []).filter((f) => isAssetPointerPath(f.path))
  const resultHasPointers = result.some((f) => isAssetPointerPath(f.path))
  if (!headPointers.length && !resultHasPointers) return [...result]
  return normalizeFiles([...result.filter((f) => !isAssetPointerPath(f.path)), ...headPointers])
}

/** What one asset change does to a tree. */
export interface AssetChange {
  /** Pointers to add or replace (path → pointer). */
  put?: ReadonlyArray<{ path: string; pointer: AssetPointer }>
  /** Pointer (or display) paths to remove. */
  remove?: readonly string[]
}

export interface AssetChangePlan {
  files: WidgetFile[] | null
  error: string | null
  added: string[]
  replaced: string[]
  removed: string[]
}

/**
 * Apply an asset change to a tree, validated as a whole (no partial application).
 *
 * `seedEntry` supplies an `index.js` when the tree has none worth running — a file dropped
 * on a brand-new widget, or attached on its first chat turn, must still commit a version
 * that boots (planUpload refuses an empty entry, and rightly). The caller decides what that
 * entry is (the File widget's one-line viewer), so this module stays pure.
 */
export function planAssetChange(
  tree: readonly WidgetFile[],
  change: AssetChange,
  seedEntry: (firstPath: string | null) => string
): AssetChangePlan {
  const empty: AssetChangePlan = { files: null, error: null, added: [], replaced: [], removed: [] }
  const next = new Map(tree.map((f) => [f.path, f.code]))
  const added: string[] = []
  const replaced: string[] = []
  const removed: string[] = []

  for (const r of change.remove ?? []) {
    const p = assetPointerPath(r)
    if (isAssetPointerPath(p) && next.delete(p)) removed.push(p)
  }
  for (const { path, pointer } of change.put ?? []) {
    const p = assetPointerPath(path)
    if (!isAssetPointerPath(p) || !isValidPath(p)) return { ...empty, error: `'${assetDisplayPath(p)}' is not a usable file name.` }
    const text = serializePointer(pointer)
    if (next.has(p)) {
      if (next.get(p) === text) continue
      replaced.push(p)
    } else {
      added.push(p)
    }
    next.set(p, text)
  }

  if (!added.length && !replaced.length && !removed.length) {
    return { ...empty, error: 'That file is already in this widget, byte for byte — nothing to save.' }
  }

  if (!next.get(ENTRY_PATH)?.trim()) {
    const first = [...next.keys()].find((p) => isAssetPointerPath(p)) ?? null
    next.set(ENTRY_PATH, seedEntry(first))
  }

  const files = normalizeFiles([...next].map(([path, code]) => ({ path, code })))
  const assetCount = files.filter((f) => isAssetPointerPath(f.path)).length
  if (assetCount > MAX_ASSETS) {
    return { ...empty, error: `A widget holds up to ${MAX_ASSETS} files (this would be ${assetCount}).` }
  }
  const invalid = validateFiles(files)
  if (invalid) {
    return {
      ...empty,
      error: files.length > MAX_FILES ? `That would give the widget ${files.length} files (limit ${MAX_FILES}).` : invalid
    }
  }
  return { files, error: null, added, replaced, removed }
}

/**
 * Every file pointer anywhere inside a value about to be made PUBLIC — a marketplace
 * payload, a community post's artifact, a batch of repo commits with their code. They
 * all carry widget trees as `{ path, code }` arrays somewhere inside, in shapes that differ
 * per surface, so this walks the value rather than knowing each shape. Bounded, deduped
 * by the bytes they name.
 */
export function collectAssetPointers(value: unknown, limit = 500): AssetPointer[] {
  const out = new Map<string, AssetPointer>()
  const seen = new Set<unknown>()
  let budget = 50_000
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object' || seen.has(v) || out.size >= limit || --budget <= 0) return
    seen.add(v)
    if (Array.isArray(v)) {
      for (const x of v) walk(x)
      return
    }
    const o = v as Record<string, unknown>
    if (typeof o.path === 'string' && typeof o.code === 'string' && isAssetPointerPath(o.path)) {
      const p = parseAssetPointer(o.code)
      if (p) out.set(`${p.owner}/${p.sha256}.${p.ext}`, p)
      return
    }
    for (const x of Object.values(o)) walk(x)
  }
  walk(value)
  return [...out.values()]
}

/** Where the bytes live in the private `widget-files` bucket. */
export function assetObjectPath(p: Pick<AssetPointer, 'owner' | 'sha256' | 'ext'>): string {
  return `${p.owner}/${p.sha256}.${p.ext}`
}

/** A video poster's object path (always a JPEG). */
export function posterObjectPath(p: Pick<AssetPointer, 'owner' | 'poster'>): string | null {
  return p.poster ? `${p.owner}/${p.poster}.jpg` : null
}

/** Where the PUBLIC copy lives in `profile-posts` once the widget's code is public. Derived,
 *  never stored — same pattern as per-version thumbnails (./versionThumbs). */
export function assetPublicObjectPath(p: Pick<AssetPointer, 'owner' | 'sha256' | 'ext'>): string {
  return `${p.owner}/widget-files/${p.sha256}.${p.ext}`
}

/** `report.pdf · 482 KB` style size label. */
export function formatAssetSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}
