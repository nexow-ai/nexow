// The screen bundle: a whole canvas as a folder of files.
//
// A screen already has two ways out of the app, and neither of them is a copy. Publishing
// (app/marketplace/capture.ts) deliberately sheds most of what a screen IS — prompts, the
// build conversation, every version but the running one, the zoom, the scroll axes, who
// wrote what — because a published asset is a thing a stranger installs, not the author's
// working state. Collaboration projects a screen live, and ends when the session does.
//
// This is the third thing: a backup and a handover. Everything the canvas knows about a
// screen, written to disk in a form a person can open, read, edit and send — so the same
// screen can be rebuilt on another device or under another account and be the SAME screen,
// down to the header a widget has hidden and the conversation that produced its code.
//
// ---------------------------------------------------------------------------------
// The layout
// ---------------------------------------------------------------------------------
//
//   <screen>/
//     README.md                          what this is (informational)
//     config.json                        THE SCREEN: canvas settings, layout, groups,
//                                        board elements, and the index of everything below
//     widgets/01-btc-chart/
//       widget.json                      this widget: record head, version index, chat,
//                                        runtime state, ctx.store items, attachments
//       chat.md                          the conversation, readable (informational)
//       src/index.js                     the ACTIVE version's tree
//       src/lib/format.js
//       versions/003-9f2a1c/index.js     every other version, oldest first
//     links/01-price-to-chart/
//       link.json
//       src/link.js                      the active wire's code
//       versions/001-3b7e/link.js
//
// Two rules make that layout work as an interchange format rather than a pretty dump:
//
//   1. EVERY BYTE OF SOURCE LIVES IN EXACTLY ONE FILE. The JSON carries a `dir` per
//      version and never the code itself, so there is no second copy to disagree with the
//      first — edit `src/index.js`, re-zip, import, and the edit is what runs. `chat.md`
//      and `README.md` are the only derived files, and neither is ever read back.
//   2. IDS NEVER TRAVEL. Folder names are the refs: a group points at `01-btc-chart`,
//      not at a UUID that means nothing on the importing device. Importing mints fresh
//      ids for everything (see ./install.ts), so a screen can be imported twice, or
//      imported onto the device it was exported from, without colliding with itself.
//
// Pure: paths in, paths out. Reading the records is ./capture.ts and writing them back is
// ./install.ts.

import type { WidgetChatMessage, WidgetVersion, WidgetMeta } from '~/widgets/db'
import { validateApiSpec, type WidgetApiSpec } from '~/widgets/apiSpec'
import type { AttachmentKind } from '~/widgets/db/attachmentDb'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import { parseBoardElements, type AssetOrigin } from '~/marketplace/assetTypes'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import { ENTRY_PATH, isValidPath, normalizeFiles, type WidgetFile } from '~/widgets/files'
import { clampCanvasZoom } from '~/utils/dashboard/zoom'
import type { ZipEntry } from '~/widgets/zip'
import { zipSlug } from '~/widgets/zip'

/** Stamped into config.json so a file that is not one of ours fails by name. */
export const SCREEN_BUNDLE_FORMAT = 'nexow-screen'
/** Bumped when the layout changes in a way an older reader would misread. */
export const SCREEN_BUNDLE_VERSION = 1

export const CONFIG_PATH = 'config.json'
export const README_NAME = 'README.md'
export const WIDGETS_DIR = 'widgets'
export const LINKS_DIR = 'links'
/** The folder inside a widget/link folder holding the ACTIVE version's files. */
export const ACTIVE_DIR = 'src'
export const HISTORY_DIR = 'versions'
export const WIDGET_MANIFEST = 'widget.json'
export const LINK_MANIFEST = 'link.json'
export const CHAT_TRANSCRIPT = 'chat.md'
/** The single file a link version's code is written to (links are never trees). */
export const LINK_CODE_PATH = 'link.js'

// ---------------------------------------------------------------------------------
// What a bundle holds
// ---------------------------------------------------------------------------------

/** A version with its code held as FILES (the archive's copy) rather than inline. */
export interface BundleVersion extends Omit<WidgetVersion, 'code' | 'files'> {
  /** Folder inside the widget folder where this version's tree is written. */
  dir: string
  /** The tree. Serialized OUT of widget.json into real files, and read back from them. */
  files: WidgetFile[]
}

/** A widget's box on the canvas — geometry plus every per-widget display choice. */
export interface BundleBox {
  fx: number
  fy: number
  fw: number
  fh: number
  mobileFh?: number
  locked?: boolean
  headerHidden?: boolean
  hidden?: boolean
  contentZoom?: number
  tiled?: boolean
  tileRestore?: { fw: number; fh: number }
  /** The group this widget belongs to, by group ref. */
  groupRef?: string
}

/** One ctx.store item (a widget's own durable key/value data). */
export interface BundleStoreItem {
  key: string
  value: unknown
  updatedAt: number
}

/** A declared wiring to a Connection / Bot / Agent (see attachmentDb). */
export interface BundleAttachment {
  kind: AttachmentKind
  targetId: string
  label: string
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface BundleWidget {
  /** Folder name under `widgets/`, and the ref groups and links point at. */
  ref: string
  title: string
  box: BundleBox
  /** Which version runs, by version id (ids are bundle-local, re-minted on import). */
  activeVersionId: string | null
  versions: BundleVersion[]
  /** The whole build conversation. This is the part publishing never carries. */
  chat?: WidgetChatMessage[]
  /** Unsent composer text — a half-typed prompt is work too. */
  draft?: string
  meta?: WidgetMeta
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
  origin?: AssetOrigin
  venues?: string[]
  api?: WidgetApiSpec
  /** ctx.setState's blob — where a clock's chosen timezone or a list's filter lives. */
  state?: Record<string, unknown>
  store?: BundleStoreItem[]
  attachments?: BundleAttachment[]
  /** The rendered preview (a data URL), so the copy has its image before it first runs. */
  thumbnail?: string
}

export interface BundleGroup {
  ref: string
  title: string
  fx: number
  fy: number
  fw: number
  fh: number
  mobileFh?: number
  layout: 'tabs' | 'mosaic' | 'group'
  memberRefs: string[]
  activeMemberRef?: string
  locked?: boolean
  headerHidden?: boolean
}

/** One version of a wire's glue code. Single-file by nature, unlike a widget's. */
export interface BundleLinkVersion {
  id: string
  prompt: string
  createdAt: number
  parentId?: string
  dir: string
  code: string
}

export interface BundleLink {
  ref: string
  sourceRef: string
  targetRef: string
  title: string
  enabled: boolean
  bidirectional: boolean
  createdAt: number
  updatedAt: number
  activeVersionId: string | null
  versions: BundleLinkVersion[]
}

/** The canvas itself — everything on a Dashboard that is not a box. */
export interface BundleScreen {
  name: string
  icon?: string
  locked?: boolean
  allowXScroll?: boolean
  allowYScroll?: boolean
  zoom?: number
  handArranged?: boolean
  /** Phone stack order, as REFS (widget refs and group refs), not device ids. */
  mobileOrder?: string[]
  boardElements?: BoardElement[]
}

export interface ScreenBundle {
  format: typeof SCREEN_BUNDLE_FORMAT
  bundleVersion: number
  exportedAt: number
  /** The app build that wrote it — for reading a bundle that predates a change. */
  appVersion?: string
  screen: BundleScreen
  widgets: BundleWidget[]
  groups: BundleGroup[]
  links: BundleLink[]
}

// ---------------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------------

/** `03` — folder names sort in canvas order in every file browser, which a raw id
 *  never would. Three digits past 99 so a 100-widget screen still sorts. */
function ordinal(i: number): string {
  return String(i + 1).padStart(2, '0')
}

/** `01-btc-chart` — ordered, readable, and unique even when two widgets share a title. */
export function folderRef(index: number, title: string, fallback: string): string {
  return `${ordinal(index)}-${zipSlug(title, fallback)}`
}

/** `versions/003-9f2a1c` — ordered by position in the history, tagged with enough of the
 *  version id to tell two same-second commits apart when reading the folder. */
export function versionDir(index: number, versionId: string): string {
  return `${HISTORY_DIR}/${String(index + 1).padStart(3, '0')}-${versionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'v'}`
}

// ---------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------

/** A version as it appears in widget.json: everything except the code, plus where the
 *  code is. `paths` is written for the reader's benefit — a person opening the JSON can
 *  see what the version contains without walking the folder. */
interface SerializedVersion extends Omit<BundleVersion, 'files'> {
  paths: string[]
}

function serializeVersion(v: BundleVersion): SerializedVersion {
  const { files, ...rest } = v
  return { ...rest, paths: files.map((f) => f.path) }
}

function serializeLinkVersion(v: BundleLinkVersion): Omit<BundleLinkVersion, 'code'> {
  const { code: _code, ...rest } = v
  return rest
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

/** Timestamps read as dates in the transcript; everything else is left alone. */
function stamp(at?: number): string {
  return at ? new Date(at).toISOString().replace('T', ' ').slice(0, 16) : ''
}

/**
 * The conversation as markdown.
 *
 * INFORMATIONAL — never read back. It exists because a bundle is meant to be opened by a
 * person, and a JSON array of turns with `thinking` traces and token counts in it is not
 * a conversation anyone can read. The authoritative copy is `chat` in widget.json.
 */
export function chatTranscript(widget: BundleWidget): string {
  const lines: string[] = [`# ${widget.title}`, '']
  lines.push('_Transcript of the build conversation. Informational: the copy that travels', 'is `chat` in widget.json — editing this file changes nothing._', '')
  for (const message of widget.chat ?? []) {
    const who = message.role === 'user' ? (message.author?.username ?? 'User') : 'Nexow'
    const when = stamp(message.at)
    lines.push(`### ${who}${when ? ` · ${when}` : ''}`, '')
    lines.push(message.content.trim() || '_(no text)_', '')
    if (message.builtVersion) lines.push('> Built a new version.', '')
    if (message.issues?.length) lines.push(...message.issues.map((i) => `> ⚠ ${i}`), '')
  }
  if (!widget.chat?.length) lines.push('_No conversation — this widget was never chatted with._', '')
  return `${lines.join('\n')}\n`
}

/** The bundle's own README, so a folder someone was sent explains itself. */
export function bundleReadme(bundle: ScreenBundle): string {
  const widgets = bundle.widgets.length
  const versions = bundle.widgets.reduce((n, w) => n + w.versions.length, 0)
  return [
    `# ${bundle.screen.name}`,
    '',
    'A Nexow screen, exported whole: the canvas settings, every widget on it with its',
    'full source history and build conversation, the wires between them, and everything',
    'each widget had configured.',
    '',
    `- ${widgets} widget${widgets === 1 ? '' : 's'}, ${versions} version${versions === 1 ? '' : 's'} of source in total`,
    `- ${bundle.groups.length} group${bundle.groups.length === 1 ? '' : 's'}, ${bundle.links.length} wire${bundle.links.length === 1 ? '' : 's'}`,
    `- Exported ${new Date(bundle.exportedAt).toISOString().slice(0, 10)}`,
    '',
    '## Putting it back',
    '',
    'Right-click any Nexow canvas → **Import screen…** and pick this .zip. It is added as',
    'a NEW screen, so importing it twice gives you two independent copies and importing it',
    'onto the device it came from changes nothing that is already there.',
    '',
    '## Editing it first',
    '',
    'Every widget\'s running source is in `widgets/<name>/src/` — ordinary JavaScript files.',
    'Edit them, zip the folder back up, and the import runs what you changed. `config.json`',
    'and each `widget.json` hold the settings; `chat.md` is a readable copy of the',
    'conversation and is never read back.',
    '',
    '## What is NOT in here',
    '',
    'Nothing that is yours rather than the screen\'s: no API keys, no connection',
    'credentials, no account tokens. A widget that reads from a broker arrives wired to',
    'that venue and unconnected to it — the device that imports it uses its own',
    'connections, or none.',
    ''
  ].join('\n')
}

/**
 * Lay a bundle out as archive entries.
 *
 * The inverse of `readBundleFiles`. Source is lifted out of the JSON into real files here
 * and nowhere else, so the two never disagree about what a version contains.
 */
export function writeBundleFiles(bundle: ScreenBundle): ZipEntry[] {
  const entries: ZipEntry[] = [
    { path: README_NAME, text: bundleReadme(bundle) },
    {
      path: CONFIG_PATH,
      text: json({
        format: bundle.format,
        bundleVersion: bundle.bundleVersion,
        exportedAt: bundle.exportedAt,
        ...(bundle.appVersion ? { appVersion: bundle.appVersion } : {}),
        screen: bundle.screen,
        widgets: bundle.widgets.map((w) => ({ ref: w.ref, title: w.title, box: w.box })),
        groups: bundle.groups,
        links: bundle.links.map((l) => ({ ref: l.ref, sourceRef: l.sourceRef, targetRef: l.targetRef, title: l.title }))
      })
    }
  ]

  for (const widget of bundle.widgets) {
    const base = `${WIDGETS_DIR}/${widget.ref}`
    const { ref: _ref, box: _box, versions, ...head } = widget
    entries.push({
      path: `${base}/${WIDGET_MANIFEST}`,
      text: json({ ...head, versions: versions.map(serializeVersion) })
    })
    entries.push({ path: `${base}/${CHAT_TRANSCRIPT}`, text: chatTranscript(widget) })
    for (const version of versions) {
      for (const file of version.files) {
        entries.push({ path: `${base}/${version.dir}/${file.path}`, text: file.code })
      }
    }
  }

  for (const link of bundle.links) {
    const base = `${LINKS_DIR}/${link.ref}`
    entries.push({
      path: `${base}/${LINK_MANIFEST}`,
      text: json({ ...link, versions: link.versions.map(serializeLinkVersion) })
    })
    for (const version of link.versions) {
      entries.push({ path: `${base}/${version.dir}/${LINK_CODE_PATH}`, text: version.code })
    }
  }

  return entries
}

// ---------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------

export class BundleReadError extends Error {}

/** A record-shaped value, or null — every parse step below starts here. */
function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function parseJson(entries: Map<string, string>, path: string): Record<string, unknown> | null {
  const text = entries.get(path)
  if (text === undefined) return null
  try {
    return asObject(JSON.parse(text))
  } catch {
    return null
  }
}

/** An inline image, the only kind of preview that may travel in a file. */
function isImageDataUrl(value: unknown): boolean {
  return typeof value === 'string' && /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,/.test(value)
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * The files of one version's tree, read out of the archive.
 *
 * `paths` in the manifest is a HINT, not the index: a person who added `lib/extra.js` to
 * `src/` and re-zipped did not also edit the JSON, and the whole promise of shipping a
 * folder is that the folder wins. So everything under the version's directory travels,
 * with the manifest's paths only deciding which file is the entry when there is no
 * index.js — and paths the widget format cannot hold are dropped rather than imported
 * into something that will not load.
 */
function readVersionTree(entries: Map<string, string>, base: string, dir: string, hinted: string[]): WidgetFile[] {
  const prefix = `${base}/${dir}/`
  const files: WidgetFile[] = []
  for (const [path, text] of entries) {
    if (!path.startsWith(prefix)) continue
    const rel = path.slice(prefix.length)
    if (!rel || !isValidPath(rel)) continue
    files.push({ path: rel, code: text })
  }
  if (!files.length) return []
  // normalizeFiles sorts entry-first; when the tree has no index.js, promote the file the
  // manifest called first so an imported version keeps ITS entry rather than an alphabetical one.
  if (!files.some((f) => f.path === ENTRY_PATH)) {
    const entry = hinted.find((p) => files.some((f) => f.path === p)) ?? files[0]!.path
    const promoted = files.find((f) => f.path === entry)!
    return normalizeFiles([{ path: ENTRY_PATH, code: promoted.code }, ...files.filter((f) => f.path !== entry)])
  }
  return normalizeFiles(files)
}

function readVersions(entries: Map<string, string>, base: string, raw: unknown): BundleVersion[] {
  if (!Array.isArray(raw)) return []
  const out: BundleVersion[] = []
  for (const item of raw) {
    const v = asObject(item)
    if (!v) continue
    const id = str(v.id)
    const dir = str(v.dir)
    if (!id || !dir) continue
    const files = readVersionTree(entries, base, dir, Array.isArray(v.paths) ? v.paths.filter((p): p is string => typeof p === 'string') : [])
    // A version whose folder is gone has no code and can never run; dropping it keeps
    // the rest of the history rather than failing the whole widget.
    if (!files.length) continue
    out.push({
      id,
      dir,
      files,
      prompt: str(v.prompt),
      createdAt: num(v.createdAt, Date.now()),
      ...(typeof v.parentId === 'string' ? { parentId: v.parentId } : {}),
      ...(asObject(v.usage) ? { usage: v.usage as BundleVersion['usage'] } : {}),
      ...(asObject(v.provenance) ? { provenance: v.provenance as BundleVersion['provenance'] } : {})
    })
  }
  return out
}

/**
 * The thread off the wire.
 *
 * Kept structurally, not field by field: a turn carries a dozen optional markers (usage,
 * issues, actions, the summary card) and dropping the ones a reader here did not think to
 * list would quietly lose history. What IS checked is the shape every consumer assumes —
 * a role and a string body — because `chatTranscript` calls `.trim()` on it and a crafted
 * file must not be able to crash the next EXPORT of the screen it was imported into.
 */
function readChat(value: unknown): WidgetChatMessage[] {
  if (!Array.isArray(value)) return []
  return value.filter((m): m is WidgetChatMessage => {
    const o = asObject(m)
    return !!o && typeof o.content === 'string' && (o.role === 'user' || o.role === 'assistant')
  })
}

function readWidget(entries: Map<string, string>, ref: string, title: string, box: unknown): BundleWidget | null {
  const base = `${WIDGETS_DIR}/${ref}`
  const manifest = parseJson(entries, `${base}/${WIDGET_MANIFEST}`)
  if (!manifest) return null
  const versions = readVersions(entries, base, manifest.versions)
  if (!versions.length) return null
  const b = asObject(box) ?? {}
  const chat = readChat(manifest.chat)
  const activeVersionId = typeof manifest.activeVersionId === 'string' ? manifest.activeVersionId : null
  return {
    ref,
    // config.json is the index and wins; widget.json repeats the title only so a
    // widget folder read on its own still says what it is.
    title: title || str(manifest.title, 'Widget'),
    box: {
      fx: num(b.fx, 0),
      fy: num(b.fy, 0),
      fw: num(b.fw, 0.5),
      fh: num(b.fh, 0.5),
      ...(typeof b.mobileFh === 'number' ? { mobileFh: b.mobileFh } : {}),
      ...(b.locked ? { locked: true } : {}),
      ...(b.headerHidden ? { headerHidden: true } : {}),
      ...(b.hidden ? { hidden: true } : {}),
      ...(typeof b.contentZoom === 'number' ? { contentZoom: b.contentZoom } : {}),
      ...(b.tiled ? { tiled: true } : {}),
      ...(asObject(b.tileRestore) ? { tileRestore: b.tileRestore as { fw: number; fh: number } } : {}),
      ...(typeof b.groupRef === 'string' ? { groupRef: b.groupRef } : {})
    },
    // An active id naming a version that did not survive falls back to the newest, the
    // same rule activeWidgetVersion applies to a live record.
    activeVersionId: versions.some((v) => v.id === activeVersionId) ? activeVersionId : versions[versions.length - 1]!.id,
    versions,
    ...(chat.length ? { chat } : {}),
    ...(typeof manifest.draft === 'string' ? { draft: manifest.draft } : {}),
    ...(asObject(manifest.meta) ? { meta: manifest.meta as WidgetMeta } : {}),
    ...(asObject(manifest.lineage) ? { lineage: manifest.lineage as WidgetLineage } : {}),
    ...(Array.isArray(manifest.ancestry) ? { ancestry: manifest.ancestry as PublicCommit[] } : {}),
    ...(asObject(manifest.origin) ? { origin: manifest.origin as AssetOrigin } : {}),
    ...(Array.isArray(manifest.venues) ? { venues: manifest.venues.filter((v): v is string => typeof v === 'string') } : {}),
    // The API draft is re-validated rather than trusted: it describes endpoints a
    // stranger's file is asking this account to be able to publish.
    ...(validateApiSpec(manifest.api).ok ? { api: manifest.api as WidgetApiSpec } : {}),
    ...(asObject(manifest.state) ? { state: manifest.state as Record<string, unknown> } : {}),
    ...(Array.isArray(manifest.store) ? { store: manifest.store as BundleStoreItem[] } : {}),
    ...(Array.isArray(manifest.attachments) ? { attachments: manifest.attachments as BundleAttachment[] } : {}),
    // A preview is an inline image or it is not a preview — a remote URL here would be a
    // tracking pixel that fires on every device the screen reaches.
    ...(isImageDataUrl(manifest.thumbnail) ? { thumbnail: manifest.thumbnail as string } : {})
  }
}

function readGroups(raw: unknown): BundleGroup[] {
  if (!Array.isArray(raw)) return []
  const out: BundleGroup[] = []
  for (const item of raw) {
    const g = asObject(item)
    if (!g) continue
    const ref = str(g.ref)
    const memberRefs = Array.isArray(g.memberRefs) ? g.memberRefs.filter((m): m is string => typeof m === 'string') : []
    if (!ref || !memberRefs.length) continue
    const layout = g.layout === 'tabs' || g.layout === 'mosaic' || g.layout === 'group' ? g.layout : 'group'
    out.push({
      ref,
      title: str(g.title, 'Group'),
      fx: num(g.fx, 0),
      fy: num(g.fy, 0),
      fw: num(g.fw, 0.5),
      fh: num(g.fh, 0.5),
      ...(typeof g.mobileFh === 'number' ? { mobileFh: g.mobileFh } : {}),
      layout,
      memberRefs,
      ...(typeof g.activeMemberRef === 'string' ? { activeMemberRef: g.activeMemberRef } : {}),
      ...(g.locked ? { locked: true } : {}),
      ...(g.headerHidden ? { headerHidden: true } : {})
    })
  }
  return out
}

function readLink(entries: Map<string, string>, ref: string): BundleLink | null {
  const base = `${LINKS_DIR}/${ref}`
  const manifest = parseJson(entries, `${base}/${LINK_MANIFEST}`)
  if (!manifest) return null
  const sourceRef = str(manifest.sourceRef)
  const targetRef = str(manifest.targetRef)
  if (!sourceRef || !targetRef) return null

  const versions: BundleLinkVersion[] = []
  for (const item of Array.isArray(manifest.versions) ? manifest.versions : []) {
    const v = asObject(item)
    if (!v) continue
    const id = str(v.id)
    const dir = str(v.dir)
    const code = entries.get(`${base}/${dir}/${LINK_CODE_PATH}`)
    if (!id || !dir || !code?.trim()) continue
    versions.push({
      id,
      dir,
      code,
      prompt: str(v.prompt),
      createdAt: num(v.createdAt, Date.now()),
      ...(typeof v.parentId === 'string' ? { parentId: v.parentId } : {})
    })
  }
  if (!versions.length) return null

  const activeVersionId = typeof manifest.activeVersionId === 'string' ? manifest.activeVersionId : null
  const now = Date.now()
  return {
    ref,
    sourceRef,
    targetRef,
    title: str(manifest.title, 'Wire'),
    enabled: manifest.enabled !== false,
    bidirectional: !!manifest.bidirectional,
    createdAt: num(manifest.createdAt, now),
    updatedAt: num(manifest.updatedAt, now),
    activeVersionId: versions.some((v) => v.id === activeVersionId) ? activeVersionId : versions[versions.length - 1]!.id,
    versions
  }
}

function readScreen(raw: unknown): BundleScreen {
  const s = asObject(raw) ?? {}
  const boardElements = parseBoardElements(s.boardElements)
  return {
    name: str(s.name, 'Screen'),
    ...(typeof s.icon === 'string' ? { icon: s.icon } : {}),
    ...(s.locked ? { locked: true } : {}),
    ...(s.allowXScroll ? { allowXScroll: true } : {}),
    ...(s.allowYScroll ? { allowYScroll: true } : {}),
    // Clamped, not trusted: zoom has a documented range and a file could name any
    // number. Box GEOMETRY is deliberately left alone — a scrollable screen legitimately
    // places boxes past 1, so a clamp there would damage real layouts.
    ...(typeof s.zoom === 'number' ? { zoom: clampCanvasZoom(s.zoom) } : {}),
    ...(s.handArranged ? { handArranged: true } : {}),
    ...(Array.isArray(s.mobileOrder) ? { mobileOrder: s.mobileOrder.filter((m): m is string => typeof m === 'string') } : {}),
    ...(boardElements.length ? { boardElements } : {})
  }
}

/**
 * Read a bundle back out of archive entries.
 *
 * Tolerant by design, and loud only about the things that mean "this is not a bundle".
 * A missing widget folder, an unparseable widget.json, a version whose files were deleted
 * — each costs that one thing and the rest imports, because the alternative is telling
 * someone their whole screen is unreadable over one file they removed by hand.
 */
export function readBundleFiles(files: readonly ZipEntry[]): ScreenBundle {
  const entries = new Map(files.map((f) => [f.path, f.text]))
  const config = parseJson(entries, CONFIG_PATH)
  if (!config) throw new BundleReadError('No config.json — this is not a Nexow screen archive.')
  if (config.format !== SCREEN_BUNDLE_FORMAT) {
    throw new BundleReadError('That archive is not a Nexow screen.')
  }
  const bundleVersion = num(config.bundleVersion, 0)
  if (bundleVersion > SCREEN_BUNDLE_VERSION) {
    throw new BundleReadError('That screen was exported by a newer version of Nexow.')
  }

  const screen = readScreen(config.screen)
  const widgets: BundleWidget[] = []
  for (const item of Array.isArray(config.widgets) ? config.widgets : []) {
    const w = asObject(item)
    const ref = str(w?.ref)
    if (!ref) continue
    const widget = readWidget(entries, ref, str(w?.title), w?.box)
    if (widget) widgets.push(widget)
  }

  const links: BundleLink[] = []
  for (const item of Array.isArray(config.links) ? config.links : []) {
    const ref = str(asObject(item)?.ref)
    if (!ref) continue
    const link = readLink(entries, ref)
    if (link) links.push(link)
  }

  if (!widgets.length && !screen.boardElements?.length) {
    throw new BundleReadError('That archive has no widgets in it.')
  }

  return {
    format: SCREEN_BUNDLE_FORMAT,
    bundleVersion,
    exportedAt: num(config.exportedAt, Date.now()),
    ...(typeof config.appVersion === 'string' ? { appVersion: config.appVersion } : {}),
    screen,
    widgets,
    groups: readGroups(config.groups),
    links
  }
}
