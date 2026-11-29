// The shareable-asset model: what a published widget / screen / workspace / bot
// looks like on the wire, and the provenance stamp an installed copy carries.
//
// Four kinds share one lineage (see supabase/migrations/*_marketplace_assets.sql):
//
//   widget     one widget's active code            (the original marketplace unit)
//   screen     a complete dashboard configuration  — widgets, groups, links, layout
//   workspace  several screens under one name
//   bot        a cloud automation's declarative spec (processor + public source)
//
// A payload carries what is needed to RUN the thing — geometry and code — plus what
// is needed to TRACE it: the widget's lineage id and its public commit record (who
// committed, when, of what kind, of which code hash). Token spend, AI mode,
// attachment metadata and reasoning traces never leave the author's device; the
// server sanitizer enforces that independently, and this module never collects them.
//
// Prompts, the build conversation and older version bodies are the one part of that
// boundary the AUTHOR moves: a standalone widget may be published with its whole
// version rail and its thread, but only by ticking it (see `scope` on WidgetArtifact
// and docs/marketplace-payments.md § Publish scope). The default is unchanged and so
// is every payload published before the choice existed.
//
// The split is the point: identity and authorship are what make an installed widget
// accountable to the people who made it, and none of that requires the author's words.
// For bots that boundary also strips the private source (connection ids, wallet
// addresses) and the author's webhook/db sinks — see app/marketplace/botAssets.ts.
//
// `ref` fields are payload-local handles, not real ids: groups and links point at
// widgets by ref, and installing remaps every ref to a fresh local id (see install.ts).

import type { WidgetArtifact } from '~/types/profileFeed'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import { normalizeFiles, type WidgetFile } from '~/widgets/files'
import { BOARD_ELEMENT_KINDS, BOARD_ELEMENT_DIRS, BOARD_HEADS, BOARD_ROUTES, isBoardLinearKind, isBoardRotatableKind, normalizeRotation, parseEndpoint, parseNoteMedia, parseStrokePoints, type BoardElement, type BoardElementKind, type BoardElementDir, type BoardHead, type BoardRoute } from '~/utils/dashboard/boardElement'

export type AssetKind = 'widget' | 'screen' | 'workspace' | 'bot' | 'agent' | 'theme'

/** Every asset kind, for tab bars and filter chips (display order). */
export const ASSET_KINDS: readonly AssetKind[] = [
  'widget',
  'screen',
  'workspace',
  'bot',
  'agent',
  'theme'
] as const

/** The icon each kind wears everywhere it appears — catalogue tabs, share dialog,
 *  receipts, listings. One map so a screen is never a different glyph in two
 *  places. */
export const ASSET_ICONS: Record<AssetKind, string> = {
  widget: 'i-lucide-box',
  screen: 'i-lucide-layout-dashboard',
  workspace: 'i-lucide-layers',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  theme: 'i-lucide-swatch-book'
}

/** Kinds that have no canvas/library split: installing them puts one thing in one
 *  place (a theme in the list). Legacy bot/agent listings left this set when their
 *  install started going through the converters — they land as widgets now, with
 *  the same canvas/library choice a widget has. */
export const SINGLE_TARGET_KINDS: readonly AssetKind[] = ['theme'] as const

/** One widget inside a published screen. */
export interface AssetWidget {
  ref: string
  title: string
  fx: number
  fy: number
  fw: number
  fh: number
  /** The published (active) code — a render(ctx) module. The ENTRY module when the
   *  widget is a tree; see `files`. */
  code: string
  /** The widget's file tree, present only when it has more than the entry file. The
   *  same shape and rule as WidgetVersion.files — a screen that carried the entry alone
   *  installed widgets whose imports pointed at files that never travelled. */
  files?: WidgetFile[]
  /**
   * WHO this widget is, and everyone who has committed to it.
   *
   * A published screen carries one code blob per widget — the runnable head — so
   * without these an installed widget arrived with no past and no authors at all,
   * indistinguishable from something the installer had just built. `lineage` is the
   * widget's identity since inception; `history` is the commit record (metadata only:
   * author, time, content hash, fork markers — never prompts, spend or old bodies).
   *
   * Optional because payloads published before traceability existed do not have them.
   */
  lineage?: WidgetLineage
  history?: PublicCommit[]
  /** Set when this widget is a member of a group in the same payload. */
  groupRef?: string
  locked?: boolean
  headerHidden?: boolean
  hidden?: boolean
  contentZoom?: number
}

/** A group box inside a published screen (tabs / mosaic / frozen layout). */
export interface AssetGroup {
  ref: string
  title: string
  fx: number
  fy: number
  fw: number
  fh: number
  layout: 'tabs' | 'mosaic' | 'group'
  memberRefs: string[]
  activeMemberRef?: string
  locked?: boolean
  headerHidden?: boolean
}

/** An inter-widget link travelling with the screen that owns both endpoints. */
export interface AssetLink {
  sourceRef: string
  targetRef: string
  title: string
  code: string
  enabled: boolean
  bidirectional?: boolean
}

/** A complete screen: the unit both a screen asset and a workspace asset are made of. */
export interface ScreenPayload {
  title: string
  widgets: AssetWidget[]
  groups: AssetGroup[]
  links: AssetLink[]
  // Whiteboard annotations (text, notes, shapes, lines) captured with the
  // screen. Pure data — no code — so they ship as-is; installing remaps ids.
  boardElements?: BoardElement[]
  allowXScroll?: boolean
  allowYScroll?: boolean
}

export interface ScreenArtifact extends ScreenPayload {
  kind: 'screen'
  /** What it looks like: a JPEG data URL of the screen (migration 0213). Shown on its
   *  listing and post; never installed — parseScreenPayload drops it. */
  thumbnail?: string
}

export interface WorkspaceArtifact {
  kind: 'workspace'
  title: string
  icon?: string
  screens: ScreenPayload[]
  /** What it looks like: its screens' pictures as one mosaic (migration 0213). */
  thumbnail?: string
}

/** The public slice of a bot's data source. The private fields a live bot may
 *  hold (connectionId, account, wallet address) never appear here — the server
 *  sanitizer drops them and the capture side never collects them. */
export interface BotAssetSource {
  provider: string
  symbol?: string
  interval?: string
  limit?: number
  chain?: string
}

/** A published bot: the declarative spec plus its bot-level config. Untrusted —
 *  installing runs it through validateSpec before the recreated bot may run. */
export interface BotAssetArtifact {
  kind: 'bot'
  title: string
  processor: string
  source: BotAssetSource
  params: Record<string, unknown>
  signal: { topic: string; payload?: Record<string, unknown> }
  /** Heartbeat cadence ('5m' '15m' '1h' '4h' '1d'). */
  schedule: string
  /** Only 'notify' / 'bus' travel — webhook/db targets need the author's sinks. */
  delivery: string[]
}

/**
 * A published agent: the harness that DESCRIBES it, flattened. What identifies the
 * author's account never appears — the cloud connection ids behind the db/broker
 * tools, the unattended-trading consent, and the agent's accumulated memory (which
 * lives in its own docs, not in the spec). See app/marketplace/agentAssets.ts.
 */
export interface AgentAssetArtifact {
  kind: 'agent'
  title: string
  icon?: string
  accent?: string
  /** The system prompt — the substance of what the author built. */
  instructions: string
  model?: string
  /** Trigger cadence ('manual' | '15m' | '1h' | '4h' | '1d'). */
  cadence: string
  skills: string[]
  /** Enabled tool-family keys (ToolGrants). Nothing is granted on install without
   *  the installer's own connections behind it. */
  grants: string[]
  /** Which of the six harnesses the author had switched on. */
  harnesses: string[]
  /** Per-harness free-text notes ({ memory: '…', knowledge: '…' }). */
  notes?: Record<string, string>
}

/** Anything publishable. `ThemeAssetArtifact` lives in themeAssets.ts (it needs the
 *  appearance types) and is structurally compatible with this union. */
export type AssetPayload =
  | WidgetArtifact
  | ScreenArtifact
  | WorkspaceArtifact
  | BotAssetArtifact
  | AgentAssetArtifact
  | { kind: 'theme'; title: string; swatch: string[]; prefs?: unknown }

// ---------------------------------------------------------------------------------
// Previews — what the catalogue and feed render WITHOUT downloading any code.
// ---------------------------------------------------------------------------------

/** One box of a layout wireframe (a free widget, or a whole group). */
export interface AssetBox {
  title?: string | null
  fx: number
  fy: number
  fw: number
  fh: number
  group?: boolean
}

export interface ScreenPreview {
  title: string
  widgetCount: number
  groupCount: number
  linkCount: number
  boxes: AssetBox[]
}

/**
 * The wireframe of a screen payload: free widgets plus group boxes (a group's
 * MEMBERS are drawn by their group, not individually — their geometry is relative to
 * the group's content area, so painting them on the canvas frame would scatter them).
 * The same projection asset_preview() does server-side, for payloads already on the
 * device (saved screens, which never round-trip through the server).
 */
export function screenBoxes(payload: ScreenPayload): AssetBox[] {
  return [
    ...payload.widgets
      .filter((w) => !w.groupRef)
      .map((w) => ({ title: w.title, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
    ...payload.groups.map((g) => ({ title: g.title, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, group: true }))
  ]
}

/** Local (no round-trip) equivalent of a server preview, for saved entries. */
export function screenPreviewOf(payload: ScreenPayload): ScreenPreview {
  return {
    title: payload.title,
    widgetCount: payload.widgets.length,
    groupCount: payload.groups.length,
    linkCount: payload.links.length,
    boxes: screenBoxes(payload)
  }
}

/**
 * What a preview carries about the LISTING it came from, rather than about the
 * asset itself (migration 0104).
 *
 * These ride on the preview stored in a listing's backing `profile_posts` row, so a
 * community card can address the gated install RPC and can tell a paid listing from
 * a free one without a second query. None of them is authoritative: `assetId`
 * selects which listing to ask about — and that RPC re-checks entitlement — while
 * `priceUsdc` is a label, since the amount charged comes from the server's quote.
 */
export interface AssetListingStamps {
  /** Present on feed posts, where the card needs the asset to install from. */
  assetId?: string
  /** The lineage root, which is what an entitlement is held against. */
  rootId?: string
  /** The viewer has not bought this priced listing: what arrived is the pitch. */
  locked?: boolean
  /** The sticker price, for display. Absent on free listings. */
  priceUsdc?: number
}

export interface ScreenAssetPreview extends ScreenPreview, AssetListingStamps {
  kind: 'screen'
  /** The screen's picture, when its publisher shipped one (else the boxes are drawn). */
  thumbnail?: string
}

export interface WorkspaceAssetPreview extends AssetListingStamps {
  kind: 'workspace'
  title: string
  icon?: string
  screenCount: number
  screens: ScreenPreview[]
  /** The workspace's picture, when its publisher shipped one. */
  thumbnail?: string
}

/** A bot card's preview is its full payload — tiny and code-free by construction.
 *  Locked, its params and signal payload are blanked. */
export interface BotAssetPreview extends BotAssetArtifact, AssetListingStamps {}

/** Same for agents — except a LOCKED one arrives without its instructions, which
 *  are the part someone is paying for. */
export interface AgentAssetPreview extends AgentAssetArtifact, AssetListingStamps {}

/** A theme card's preview: the swatch always, the look only when it is unlocked. */
export interface ThemeAssetPreview extends AssetListingStamps {
  kind: 'theme'
  title: string
  swatch: string[]
  prefs?: unknown
}

export type AssetPreview =
  | WidgetArtifact
  | ScreenAssetPreview
  | WorkspaceAssetPreview
  | BotAssetPreview
  | AgentAssetPreview
  | ThemeAssetPreview

/** True when a preview came back paywalled (the server stripped the product from
 *  it). Every kind's locked preview carries the same flag. */
export function isLockedPreview(preview: unknown): boolean {
  return !!preview && typeof preview === 'object' && (preview as { locked?: unknown }).locked === true
}

// ---------------------------------------------------------------------------------
// Media — what a listing SHOWS
// ---------------------------------------------------------------------------------

/**
 * One item of a listing's gallery: a screenshot or a demo clip.
 *
 * URLs, not uploads. The payload boundary this whole module exists to keep ("code
 * only, never prompts") is narrow and well-defended precisely because nothing large
 * or opaque travels through it; letting authors push binaries into the same table
 * would be a second, much wider boundary. The server additionally refuses anything
 * that isn't https — these render straight into <img>/<video>.
 */
export interface AssetMedia {
  type: 'image' | 'video'
  url: string
  caption?: string
}

/** Most items an author may attach (mirrors the server sanitizer's cap). */
export const MAX_ASSET_MEDIA = 8

/** True for a URL a listing page may safely render. https only — the one input
 *  here that could otherwise become script. */
export function isMediaUrl(value: string): boolean {
  return /^https:\/\/[^\s<>"']{3,1000}$/.test((value ?? '').trim())
}

/** Guess an item's kind from its URL, so pasting a link is the whole interaction.
 *  Extension first, then the handful of hosts that serve video without one. */
export function mediaTypeOf(url: string): 'image' | 'video' {
  const clean = (url ?? '').trim().toLowerCase().split(/[?#]/)[0] ?? ''
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video'
  if (/(youtube\.com|youtu\.be|vimeo\.com|loom\.com)/.test(clean)) return 'video'
  return 'image'
}

/** Narrow a media array off the wire, dropping anything unusable rather than
 *  failing the whole page for one bad entry. */
export function parseAssetMedia(value: unknown): AssetMedia[] {
  if (!Array.isArray(value)) return []
  const out: AssetMedia[] = []
  for (const raw of value) {
    if (!isObject(raw)) continue
    const url = str(raw.url).trim()
    if (!isMediaUrl(url)) continue
    const caption = str(raw.caption).trim()
    out.push({
      type: raw.type === 'video' ? 'video' : 'image',
      url,
      ...(caption ? { caption } : {})
    })
    if (out.length >= MAX_ASSET_MEDIA) break
  }
  return out
}

/**
 * A watchable embed URL for the players that only work in an iframe. YouTube,
 * Vimeo and Loom links are what people actually have for a demo, and none of them
 * play in a <video> tag; everything else stays a direct file the tag can handle.
 */
export function videoEmbedUrl(url: string): string | null {
  const raw = (url ?? '').trim()
  const youtube = raw.match(/(?:youtube\.com\/(?:watch\?v=|embed\/)|youtu\.be\/)([\w-]{6,20})/)
  if (youtube?.[1]) return `https://www.youtube.com/embed/${youtube[1]}`
  const vimeo = raw.match(/vimeo\.com\/(?:video\/)?(\d{6,12})/)
  if (vimeo?.[1]) return `https://player.vimeo.com/video/${vimeo[1]}`
  const loom = raw.match(/loom\.com\/(?:share|embed)\/([\da-f]{16,40})/i)
  if (loom?.[1]) return `https://www.loom.com/embed/${loom[1]}`
  return null
}

// ---------------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------------

/**
 * The stamp an installed copy keeps: which exact published version it came from,
 * who published that, and who started the lineage. Re-publishing an entry that has
 * one passes `assetId` as the parent, which is what makes the marketplace history a
 * chain instead of a pile of unrelated uploads.
 *
 * A copy imported from a community FEED post (never marketplace-published) carries a
 * stamp too — `sourcePostId` + the author fields, with no asset/root/version since no
 * asset exists yet. Publishing such a copy passes the post id instead of a parent, and
 * the server credits the post's author as origin (see publish_marketplace_asset).
 */
export interface AssetOrigin {
  kind: AssetKind
  /** The exact version installed — the parent of anything published from this copy.
   *  Absent on a feed-post import (nothing was ever published). */
  assetId?: string
  /** The lineage root (the original). Absent on a feed-post import. */
  rootId?: string
  /** Absent on a feed-post import. */
  version?: number
  authorId?: string | null
  /** Publisher of the installed version (the most recent remaker). */
  authorUsername: string
  /** The creator the lineage started with. */
  originAuthorUsername: string
  /** The community post this copy was imported from, when it came from the feed
   *  rather than the marketplace. Passed on publish so the server can verify and
   *  credit the post's author. */
  sourcePostId?: string
  /** The author's latest community announcement for this copy — the post a header
   *  link should open. Distinct from `sourcePostId` (someone else's post this was
   *  imported from). Set when publishing to the feed or posting from SharePostModal. */
  postId?: string
  /** ISO publication time of the installed version. */
  publishedAt?: string
  /** When this device installed it. */
  installedAt: number
  /**
   * The version this copy came from was published COMPILED: one runnable version, no
   * source rail, no conversation, and not meant to be taken apart (see
   * WidgetPublishVisibility).
   *
   * Carried on the origin rather than as its own parameter because that is what it
   * actually is — a fact about the published version this copy descends from — and
   * because the origin already reaches every path that materialises a copy
   * (createWidgetRecord, saveToLibrary, placeCopy, deployWidgetArtifact) without any of
   * them growing another argument.
   */
  compiled?: boolean
  /**
   * Set when this copy was CONVERTED from a legacy automation rather than installed
   * as a widget: the first-boot migration of the account's own bots/agents (plan Part
   * M3), or a legacy bot/agent LISTING installed through the converters (M5). Such a
   * copy carries no `assetId`/`sourcePostId` on purpose — it publishes as a NEW
   * widget lineage (0124 keeps a marketplace chain single-kind), and the fields
   * below keep the credit instead.
   */
  source?: 'migration'
  legacyKind?: 'bot' | 'agent'
  /** The legacy row's id. The migration keeps widgetId == legacyId; an install mints
   *  a fresh widget id and records the listing's ids below. */
  legacyId?: string
  /** For a legacy listing installed through the converter: the published version +
   *  lineage root it came from. Credit only — never passed as a publish parent. */
  legacyAssetId?: string
  legacyRootAssetId?: string
}

/** The provenance stamp for a widget imported from a community feed post (no
 *  marketplace asset behind it — see AssetOrigin.sourcePostId). */
export function originFromFeedPost(
  post: { id: string; profile_id: string },
  authorUsername: string | null | undefined,
  installedAt: number
): AssetOrigin {
  const name = authorUsername ?? ''
  return {
    kind: 'widget',
    authorId: post.profile_id,
    authorUsername: name,
    originAuthorUsername: name,
    sourcePostId: post.id,
    installedAt
  }
}

/** Stamp after the author posts this copy to the community (no new marketplace
 *  asset). Keeps any existing listing fields so a later marketplace publish still
 *  chains, and records `postId` for the header link + reshare prompt. */
export function originFromOwnPost(
  postId: string,
  author: { id: string | null; username: string },
  previous?: AssetOrigin
): AssetOrigin {
  const name = author.username || previous?.authorUsername || ''
  return {
    kind: previous?.kind ?? 'widget',
    ...(previous?.assetId ? { assetId: previous.assetId } : {}),
    ...(previous?.rootId ? { rootId: previous.rootId } : {}),
    ...(previous?.version != null ? { version: previous.version } : {}),
    authorId: author.id,
    authorUsername: name,
    originAuthorUsername: previous?.originAuthorUsername || name,
    postId,
    ...(previous?.sourcePostId ? { sourcePostId: previous.sourcePostId } : {}),
    ...(previous?.publishedAt ? { publishedAt: previous.publishedAt } : {}),
    installedAt: Date.now(),
    ...(previous?.compiled ? { compiled: true } : {})
  }
}

/** What marketplace_asset_install() hands back. */
export interface AssetInstallResult {
  assetId: string
  kind: AssetKind
  rootId: string
  parentId: string | null
  version: number
  authorId: string | null
  authorUsername: string
  originAuthorUsername: string
  title: string
  description: string
  category: string
  tags: string[]
  connectors: string[]
  publishedAt: string
  payload: AssetPayload
}

/** One node of a lineage, as the history view renders it. */
export interface AssetHistoryNode {
  assetId: string
  parentId: string | null
  rootId: string
  kind: AssetKind
  version: number
  title: string
  authorId: string | null
  authorUsername: string | null
  authorDisplayName: string | null
  authorAvatarUrl: string | null
  installCount: number
  unlisted: boolean
  publishedAt: string
}

// ---------------------------------------------------------------------------------
// Parsing (server payloads are `Json` — narrow them before use)
// ---------------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function parseWidgets(value: unknown): AssetWidget[] {
  if (!Array.isArray(value)) return []
  const out: AssetWidget[] = []
  for (const raw of value) {
    if (!isObject(raw) || typeof raw.ref !== 'string' || !raw.ref) continue
    out.push({
      ref: raw.ref,
      title: str(raw.title),
      fx: num(raw.fx, 0),
      fy: num(raw.fy, 0),
      fw: num(raw.fw, 0.25),
      fh: num(raw.fh, 0.25),
      code: str(raw.code),
      ...parseWidgetFiles(raw.files),
      ...(typeof raw.groupRef === 'string' && raw.groupRef ? { groupRef: raw.groupRef } : {}),
      ...(raw.locked === true ? { locked: true } : {}),
      ...(raw.headerHidden === true ? { headerHidden: true } : {}),
      ...(raw.hidden === true ? { hidden: true } : {}),
      ...(typeof raw.contentZoom === 'number' ? { contentZoom: raw.contentZoom } : {})
    })
  }
  return out
}

/** A validated tree, or nothing. Reader-controlled input (a payload someone else
 *  published), so every path goes through isValidPath via normalizeFiles, and a tree
 *  that collapses to one file is dropped rather than kept as a pointless key. */
function parseWidgetFiles(value: unknown): { files?: WidgetFile[] } {
  if (!Array.isArray(value)) return {}
  const files = normalizeFiles(
    value
      .filter((f): f is { path: string; code: string } =>
        isObject(f) && typeof f.path === 'string' && typeof f.code === 'string')
      .map((f) => ({ path: f.path, code: f.code }))
  )
  return files.length > 1 ? { files } : {}
}

function parseGroups(value: unknown): AssetGroup[] {
  if (!Array.isArray(value)) return []
  const out: AssetGroup[] = []
  for (const raw of value) {
    if (!isObject(raw) || typeof raw.ref !== 'string' || !raw.ref) continue
    const layout = raw.layout === 'tabs' || raw.layout === 'mosaic' ? raw.layout : 'group'
    out.push({
      ref: raw.ref,
      title: str(raw.title),
      fx: num(raw.fx, 0),
      fy: num(raw.fy, 0),
      fw: num(raw.fw, 0.5),
      fh: num(raw.fh, 0.5),
      layout,
      memberRefs: strings(raw.memberRefs),
      ...(typeof raw.activeMemberRef === 'string' && raw.activeMemberRef
        ? { activeMemberRef: raw.activeMemberRef }
        : {}),
      ...(raw.locked === true ? { locked: true } : {}),
      ...(raw.headerHidden === true ? { headerHidden: true } : {})
    })
  }
  return out
}

function parseLinks(value: unknown): AssetLink[] {
  if (!Array.isArray(value)) return []
  const out: AssetLink[] = []
  for (const raw of value) {
    if (!isObject(raw)) continue
    const sourceRef = str(raw.sourceRef)
    const targetRef = str(raw.targetRef)
    if (!sourceRef || !targetRef) continue
    out.push({
      sourceRef,
      targetRef,
      title: str(raw.title),
      code: str(raw.code),
      enabled: raw.enabled !== false,
      ...(raw.bidirectional === true ? { bidirectional: true } : {})
    })
  }
  return out
}

/** Whiteboard annotations off the wire, field by field. Exported because the screen
 *  BUNDLE (app/screens) reads the same shape out of a file a stranger may have written,
 *  and a second copy of this list would be a second thing to forget to update. */
export function parseBoardElements(value: unknown): BoardElement[] {
  if (!Array.isArray(value)) return []
  const out: BoardElement[] = []
  for (const raw of value) {
    if (!isObject(raw) || typeof raw.id !== 'string' || !raw.id) continue
    if (!BOARD_ELEMENT_KINDS.includes(raw.kind as BoardElementKind)) continue
    out.push({
      id: raw.id,
      kind: raw.kind as BoardElementKind,
      fx: num(raw.fx, 0),
      fy: num(raw.fy, 0),
      fw: num(raw.fw, 0.2),
      fh: num(raw.fh, 0.15),
      ...(raw.above === true ? { above: true } : {}),
      ...(typeof raw.content === 'string' && raw.content ? { content: raw.content } : {}),
      ...(typeof raw.src === 'string' && raw.src ? { src: raw.src } : {}),
      ...(typeof raw.color === 'string' && raw.color ? { color: raw.color } : {}),
      ...(typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize) ? { fontSize: raw.fontSize } : {}),
      ...(typeof raw.thickness === 'number' && Number.isFinite(raw.thickness) ? { thickness: raw.thickness } : {}),
      ...(typeof raw.filled === 'boolean' ? { filled: raw.filled } : {}),
      ...(BOARD_ELEMENT_DIRS.includes(raw.dir as BoardElementDir) ? { dir: raw.dir as BoardElementDir } : {}),
      ...(raw.reverse === true ? { reverse: true } : {}),
      ...(raw.kind === 'note' && parseNoteMedia(raw.media) ? { media: parseNoteMedia(raw.media) } : {}),
      // A connector's ends travel as ids within the payload (elements) or refs (widgets,
      // groups); the installer rebinds them to the ids it mints.
      ...(isBoardLinearKind(raw.kind as string) && parseEndpoint(raw.from) && parseEndpoint(raw.to)
        ? { from: parseEndpoint(raw.from)!, to: parseEndpoint(raw.to)! }
        : {}),
      ...(BOARD_ROUTES.includes(raw.route as BoardRoute) ? { route: raw.route as BoardRoute } : {}),
      ...(BOARD_HEADS.includes(raw.head as BoardHead) ? { head: raw.head as BoardHead } : {}),
      ...(typeof raw.rotation === 'number' && isBoardRotatableKind(raw.kind as string) && normalizeRotation(raw.rotation) !== undefined ? { rotation: normalizeRotation(raw.rotation)! } : {}),
      ...(raw.kind === 'draw' && parseStrokePoints(raw.points) ? { points: parseStrokePoints(raw.points)! } : {})
    })
  }
  return out
}

export function parseScreenPayload(value: unknown): ScreenPayload | null {
  if (!isObject(value)) return null
  const widgets = parseWidgets(value.widgets)
  const groups = parseGroups(value.groups)
  const boardElements = parseBoardElements(value.boardElements)
  if (!widgets.length && !groups.length && !boardElements.length) return null
  return {
    title: str(value.title),
    widgets,
    groups,
    links: parseLinks(value.links),
    ...(boardElements.length ? { boardElements } : {}),
    ...(value.allowXScroll === true ? { allowXScroll: true } : {}),
    ...(value.allowYScroll === true ? { allowYScroll: true } : {})
  }
}

export function parseScreenArtifact(value: unknown): ScreenArtifact | null {
  if (!isObject(value) || value.kind !== 'screen') return null
  const payload = parseScreenPayload(value)
  return payload ? { kind: 'screen', ...payload } : null
}

export function parseWorkspaceArtifact(value: unknown): WorkspaceArtifact | null {
  if (!isObject(value) || value.kind !== 'workspace') return null
  const screens = Array.isArray(value.screens)
    ? value.screens.map(parseScreenPayload).filter((s): s is ScreenPayload => !!s)
    : []
  if (!screens.length) return null
  return {
    kind: 'workspace',
    title: str(value.title),
    ...(typeof value.icon === 'string' && value.icon ? { icon: value.icon } : {}),
    screens
  }
}

/** Narrow a published bot payload. Only the public source fields are read, so a
 *  malformed (or pre-sanitizer) payload can never smuggle a connection id or a
 *  wallet address into the installed copy. */
export function parseBotArtifact(value: unknown): BotAssetArtifact | null {
  if (!isObject(value) || value.kind !== 'bot') return null
  const processor = str(value.processor)
  if (!processor) return null
  const source = isObject(value.source) ? value.source : {}
  const provider = str(source.provider)
  if (!provider) return null
  const signal = isObject(value.signal) ? value.signal : {}
  const limit = source.limit
  return {
    kind: 'bot',
    title: str(value.title),
    processor,
    source: {
      provider,
      ...(str(source.symbol) ? { symbol: str(source.symbol) } : {}),
      ...(str(source.interval) ? { interval: str(source.interval) } : {}),
      ...(typeof limit === 'number' && Number.isFinite(limit) ? { limit } : {}),
      ...(str(source.chain) ? { chain: str(source.chain) } : {})
    },
    params: isObject(value.params) ? value.params : {},
    signal: {
      topic: str(signal.topic) || 'alert',
      ...(isObject(signal.payload) ? { payload: signal.payload } : {})
    },
    schedule: str(value.schedule) || '15m',
    delivery: strings(value.delivery)
  }
}

/** Narrow a published agent payload. Only the descriptive fields are read, so a
 *  hand-crafted payload can never plant a connection id — or an unattended-trading
 *  consent — into the installer's fleet. */
export function parseAgentArtifact(value: unknown): AgentAssetArtifact | null {
  if (!isObject(value) || value.kind !== 'agent') return null
  const notes = isObject(value.notes)
    ? Object.fromEntries(
        Object.entries(value.notes)
          .filter(([, v]) => typeof v === 'string' && v)
          .map(([k, v]) => [k, String(v).slice(0, 2000)])
      )
    : undefined
  return {
    kind: 'agent',
    title: str(value.title),
    ...(str(value.icon) ? { icon: str(value.icon) } : {}),
    ...(str(value.accent) ? { accent: str(value.accent) } : {}),
    instructions: str(value.instructions),
    ...(str(value.model) ? { model: str(value.model) } : {}),
    cadence: str(value.cadence) || 'manual',
    skills: strings(value.skills),
    grants: strings(value.grants),
    harnesses: strings(value.harnesses),
    ...(notes && Object.keys(notes).length ? { notes } : {})
  }
}

function parseScreenPreview(value: unknown): ScreenPreview | null {
  if (!isObject(value)) return null
  const boxes: AssetBox[] = Array.isArray(value.boxes)
    ? value.boxes.filter(isObject).map((b) => ({
        title: typeof b.title === 'string' ? b.title : null,
        fx: num(b.fx, 0),
        fy: num(b.fy, 0),
        fw: num(b.fw, 0.25),
        fh: num(b.fh, 0.25),
        ...(b.group === true ? { group: true } : {})
      }))
    : []
  return {
    title: str(value.title),
    widgetCount: num(value.widgetCount, 0),
    groupCount: num(value.groupCount, 0),
    linkCount: num(value.linkCount, 0),
    boxes
  }
}

/**
 * The marketplace stamps the publish RPC merges onto every preview it writes: which
 * asset and which lineage this came from, whether this is the paywalled preview, and
 * what it costs.
 *
 * These have to survive parsing on EVERY kind, not just the ones that happened to
 * need them first. A card that loses `locked` draws an Add button for something the
 * viewer has not bought — the install RPC still refuses, but the card has already
 * lied, and the person clicking it learns the price from a failure.
 */
function listingStamps(value: unknown): AssetListingStamps {
  if (!isObject(value)) return {}
  return {
    ...(typeof value.assetId === 'string' ? { assetId: value.assetId } : {}),
    ...(typeof value.rootId === 'string' ? { rootId: value.rootId } : {}),
    ...(isLockedPreview(value) ? { locked: true } : {}),
    ...(typeof value.priceUsdc === 'number' && value.priceUsdc > 0
      ? { priceUsdc: value.priceUsdc }
      : {})
  }
}

/** The longest listing picture any surface accepts: the publish boundary's own cap. */
const MAX_LISTING_PICTURE_CHARS = 200_000

/**
 * A screen or workspace listing's picture, if it is one: an image data URL within the cap.
 * Anything else — a URL, a script, an oversized string — is no picture at all.
 */
export function listingPicture(value: unknown): string | undefined {
  return typeof value === 'string'
    && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)
    && value.length <= MAX_LISTING_PICTURE_CHARS
    ? value
    : undefined
}

/** Narrow a browse/feed preview payload. Widget previews stay full artifacts (their
 *  card runs a live sandbox); screens and workspaces are wireframes + counts, plus the
 *  picture their publisher shipped (listingPicture). */
export function parseAssetPreview(kind: AssetKind, value: unknown): AssetPreview | null {
  if (kind === 'widget') {
    return isObject(value) && value.kind === 'widget' ? (value as unknown as WidgetArtifact) : null
  }
  if (kind === 'bot') {
    const bot = parseBotArtifact(value)
    return bot ? { ...bot, ...listingStamps(value) } : null
  }
  if (kind === 'agent') {
    const agent = parseAgentArtifact(value)
    return agent ? { ...agent, ...listingStamps(value) } : null
  }
  if (kind === 'theme') {
    if (!isObject(value)) return null
    return {
      kind: 'theme',
      title: str(value.title),
      swatch: strings(value.swatch).slice(0, 4),
      ...(isObject(value.prefs) ? { prefs: value.prefs } : {}),
      ...listingStamps(value)
    }
  }
  if (!isObject(value)) return null
  const thumbnail = listingPicture(value.thumbnail)
  if (kind === 'screen') {
    const preview = parseScreenPreview(value)
    return preview ? { kind: 'screen', ...preview, ...(thumbnail ? { thumbnail } : {}), ...listingStamps(value) } : null
  }
  const screens = Array.isArray(value.screens)
    ? value.screens.map(parseScreenPreview).filter((s): s is ScreenPreview => !!s)
    : []
  return {
    kind: 'workspace',
    title: str(value.title),
    ...(typeof value.icon === 'string' && value.icon ? { icon: value.icon } : {}),
    screenCount: num(value.screenCount, screens.length),
    screens,
    ...(thumbnail ? { thumbnail } : {}),
    ...listingStamps(value)
  }
}

/** What the install RPC answers when a priced asset hasn't been bought: the facts
 *  the checkout dialog needs, and no payload. */
export interface PaymentRequired {
  error: 'payment_required'
  assetId: string
  kind: AssetKind
  title: string
  priceUsdc: number
  sellerWallet: string
  authorUsername: string
}

/** Narrow the paywall answer, or null when this isn't one. */
export function parsePaymentRequired(value: unknown): PaymentRequired | null {
  if (!isObject(value) || value.error !== 'payment_required') return null
  return {
    error: 'payment_required',
    assetId: str(value.assetId),
    kind: (str(value.kind) || 'widget') as AssetKind,
    title: str(value.title),
    priceUsdc: num(value.priceUsdc, 0),
    sellerWallet: str(value.sellerWallet),
    authorUsername: str(value.authorUsername)
  }
}

/** Narrow the install RPC's response (the runnable payload + its stamps). */
export function parseInstallResult(value: unknown): AssetInstallResult | null {
  if (!isObject(value)) return null
  const kind = value.kind
  if (!(ASSET_KINDS as readonly string[]).includes(kind as string)) return null
  if (typeof value.assetId !== 'string') return null
  const payload = value.payload
  if (!isObject(payload)) return null
  return {
    assetId: value.assetId,
    kind: kind as AssetKind,
    rootId: str(value.rootId) || value.assetId,
    parentId: typeof value.parentId === 'string' ? value.parentId : null,
    version: num(value.version, 1),
    authorId: typeof value.authorId === 'string' ? value.authorId : null,
    authorUsername: str(value.authorUsername),
    originAuthorUsername: str(value.originAuthorUsername),
    title: str(value.title),
    description: str(value.description),
    category: str(value.category) || 'other',
    tags: strings(value.tags),
    connectors: strings(value.connectors),
    publishedAt: str(value.publishedAt),
    payload: payload as unknown as AssetPayload
  }
}

/** The provenance stamp to persist on the local copy an install produced. */
export function originFromInstall(result: AssetInstallResult, installedAt: number): AssetOrigin {
  // Read off the payload the server handed back, so "this copy may not be taken apart"
  // is decided by what was actually published rather than by anything the installing
  // client chose to believe.
  const scope = (result.payload as { scope?: { compiled?: unknown } } | undefined)?.scope
  return {
    kind: result.kind,
    assetId: result.assetId,
    rootId: result.rootId,
    version: result.version,
    authorId: result.authorId,
    authorUsername: result.authorUsername,
    originAuthorUsername: result.originAuthorUsername,
    publishedAt: result.publishedAt,
    installedAt,
    ...(scope?.compiled === true ? { compiled: true } : {})
  }
}
