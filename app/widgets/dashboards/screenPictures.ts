// A PICTURE OF EACH SCREEN — the pure half (keys, what counts as a change, encoding).
//
// The Screens tab of the widgets panel shows every screen as a picture card. The picture
// is a live shot of the screen (~/composables/widgets/useWidgetCapture renderDashboardShot:
// the canvas DOM plus every widget's own sandbox capture over its rect), retaken in the
// background after the screen changes (~/composables/library/useScreenPictures).
//
// Pictures ride the widget-preview store (~/widgets/db thumbnails) under their own key
// prefixes, so they get the same IndexedDB / cloud / privacy-mode routing and reach the
// account's other devices. Neither prefix can collide with a widget or library-entry id
// (those are bare uuids).
//
// WHAT COUNTS AS A CHANGE is the signature below: everything the shot would show — box
// geometry and chrome, groups, whiteboard elements, zoom, each widget's own preview (a
// rebuilt widget is re-photographed by the preview pipeline, and that is how "the widget
// changed" reaches the screen), the theme and the canvas size. NOT the screen's name:
// that is printed on the card, it is not in the picture.

import { shallowRef } from 'vue'
import type { Dashboard } from './types'

export const SCREEN_PICTURE_PREFIX = 'screen:'
/** A phone's own shot of a screen: its stacked flow layout, portrait. Kept apart from the
 *  desktop shot so the two never overwrite each other. */
export const PHONE_SCREEN_PICTURE_PREFIX = 'screen-m:'
export const SAVED_SCREEN_PICTURE_PREFIX = 'screen-lib:'
/** A saved workspace's picture: its screens' pictures as one mosaic. */
export const WORKSPACE_PICTURE_PREFIX = 'workspace-lib:'

/** Store key of a live screen's picture. */
export function screenPictureKey(dashboardId: string): string {
  return `${SCREEN_PICTURE_PREFIX}${dashboardId}`
}

/** Store key of a saved screen's (library entry's) picture. */
export function savedScreenPictureKey(entryId: string): string {
  return `${SAVED_SCREEN_PICTURE_PREFIX}${entryId}`
}

/** Store key of a phone's shot of a live screen. */
export function phoneScreenPictureKey(dashboardId: string): string {
  return `${PHONE_SCREEN_PICTURE_PREFIX}${dashboardId}`
}

/** Store key of a saved workspace's (library entry's) picture. */
export function workspacePictureKey(entryId: string): string {
  return `${WORKSPACE_PICTURE_PREFIX}${entryId}`
}

const PICTURE_PREFIXES = [
  SCREEN_PICTURE_PREFIX,
  PHONE_SCREEN_PICTURE_PREFIX,
  SAVED_SCREEN_PICTURE_PREFIX,
  WORKSPACE_PICTURE_PREFIX
]

/** A key of any screen or workspace picture (never a widget's or a library entry's). */
export function isScreenPictureKey(key: string): boolean {
  return PICTURE_PREFIXES.some((prefix) => key.startsWith(prefix))
}

/** Longer edge of a stored screen picture, in pixels: a card is at most ~360 CSS px wide. */
export const SCREEN_PICTURE_MAX_EDGE = 720

/** Each widget's raster inside the shot. Same ceiling as a widget preview's. */
export const SCREEN_PICTURE_WIDGET_PIXEL_RATIO = 0.5

/** Same cap as the publish boundary: a saved screen's picture can open its publish dialog. */
export const SCREEN_PICTURE_MAX_CHARS = 200_000

/** Nothing to photograph: no widget and no whiteboard element. */
export function isScreenEmpty(dashboard: Pick<Dashboard, 'widgets' | 'boardElements'>): boolean {
  return !dashboard.widgets.some((w) => !w.hidden) && !(dashboard.boardElements?.length)
}

/** A screen someone else shares with this account: theirs to picture, and never persisted here. */
export function isGuestScreen(dashboard: Pick<Dashboard, 'collabId' | 'collabOwned'>): boolean {
  return !!dashboard.collabId && !dashboard.collabOwned
}

/** Should this screen be photographed at all? */
export function shouldPictureScreen(dashboard: Dashboard): boolean {
  return !isGuestScreen(dashboard) && !isScreenEmpty(dashboard)
}

/** A cheap identity for a stored preview: a re-capture changes its length or its tail. */
export function previewFingerprint(dataUrl: string | null | undefined): string {
  if (!dataUrl) return '-'
  return `${dataUrl.length}.${dataUrl.slice(-12)}`
}

/** Fractions to 4 places: enough to see a 1px move on any screen, stable against float noise. */
function n(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '-'
}

function b(value: boolean | undefined): string {
  return value ? '1' : '0'
}

export interface ScreenSignatureContext {
  /** The widget's stored preview (what the preview pipeline last captured). */
  previewOf: (widgetId: string) => string | null | undefined
  /** Anything that identifies the active look (theme prefs + colour mode). */
  appearance: string
  /** The canvas viewport, in CSS px. */
  canvas: { w: number; h: number }
  /**
   * The phone's stacked flow layout is what gets shot: its order and heights come from the
   * mobile-only fields. Left out of a desktop signature, so rearranging on a phone never
   * reshoots the desktop picture.
   */
  flow?: boolean
}

/** Everything a shot of `dashboard` would show, as one comparable string. */
export function screenSignature(dashboard: Dashboard, ctx: ScreenSignatureContext): string {
  const widgets = dashboard.widgets.map((w) => [
    w.id, n(w.fx), n(w.fy), n(w.fw), n(w.fh), b(w.hidden), b(w.headerHidden), w.title,
    w.groupId ?? '', b(w.tiled), b(w.floating), w.floatZ ?? '', n(w.contentZoom),
    previewFingerprint(ctx.previewOf(w.id)),
    ctx.flow ? n(w.mobileFh) : ''
  ].join(','))
  const groups = (dashboard.groups ?? []).map((g) => [
    g.id, n(g.fx), n(g.fy), n(g.fw), n(g.fh), g.layout, g.memberIds.join('+'),
    g.activeWidgetId ?? '', g.title, b(g.headerHidden),
    ctx.flow ? n(g.mobileFh) : ''
  ].join(','))
  const board = (dashboard.boardElements ?? []).map((e) => [
    e.id, e.kind, n(e.fx), n(e.fy), n(e.fw), n(e.fh), b(e.above), e.content ?? '', e.src ?? '',
    e.color ?? '', e.fontSize ?? '', e.thickness ?? '', b(e.filled), e.dir ?? ''
  ].join(','))
  return [
    `z${n(dashboard.zoom ?? 1)}`,
    `c${Math.round(ctx.canvas.w)}x${Math.round(ctx.canvas.h)}`,
    `a${ctx.appearance}`,
    `w${widgets.join(';')}`,
    `g${groups.join(';')}`,
    `b${board.join(';')}`,
    ctx.flow ? `m${(dashboard.mobileOrder ?? []).join(',')}` : ''
  ].join('|')
}

/**
 * The stored pictures nothing points at any more: a screen in no workspace (desktop or
 * phone shot), a saved screen or saved workspace no longer in its library.
 */
export function orphanScreenPictureKeys(
  keys: Iterable<string>,
  liveScreenIds: ReadonlySet<string>,
  savedEntryIds: ReadonlySet<string>,
  savedWorkspaceIds: ReadonlySet<string> = new Set()
): string[] {
  const owners: [string, ReadonlySet<string>][] = [
    [SCREEN_PICTURE_PREFIX, liveScreenIds],
    [PHONE_SCREEN_PICTURE_PREFIX, liveScreenIds],
    [SAVED_SCREEN_PICTURE_PREFIX, savedEntryIds],
    [WORKSPACE_PICTURE_PREFIX, savedWorkspaceIds]
  ]
  const orphans: string[] = []
  for (const key of keys) {
    const owner = owners.find(([prefix]) => key.startsWith(prefix))
    if (owner && !owner[1].has(key.slice(owner[0].length))) orphans.push(key)
  }
  return orphans
}

/** The shot as a JPEG data URL that fits the cap, or null when no quality does. */
export function encodeScreenPicture(
  canvas: Pick<HTMLCanvasElement, 'toDataURL'>,
  maxChars = SCREEN_PICTURE_MAX_CHARS
): string | null {
  for (const quality of [0.8, 0.7, 0.6]) {
    const url = canvas.toDataURL('image/jpeg', quality)
    if (url.startsWith('data:image/') && url.length <= maxChars) return url
  }
  return null
}

// ---- What was photographed, on this device ------------------------------------------
//
// The signature of each stored picture, so a screen that has not changed since its last
// shot is not shot again on every visit. Device-local on purpose (a cache of "is the
// picture current", not content): another device reshoots once on its first visit.
// Best-effort — storage may be missing or full, and then a visit simply reshoots.
//
// Kept as a HASH, and read from storage once: the engine asks on every change of the
// active screen — every frame of a drag — and a signature is kilobytes (titles, previews'
// fingerprints), so parsing two hundred of them out of localStorage per frame would be
// the most expensive thing the picture feature does.

const SIGNATURES_KEY = 'nexow-screen-picture-sigs'
/** Rows kept. More screens than anyone has; the oldest are dropped first. */
const MAX_SIGNATURES = 200

type SignatureRows = Record<string, { sig: string; at: number }>

let rows: SignatureRows | null = null
/**
 * Bumped on every write, and read by isShotCurrent, so a card that asked "is my picture
 * current?" asks again when the answer changes. The engine stores the picture first and
 * the signature after it: without this, a card rendered in between would say "outdated"
 * until something else re-rendered it.
 */
const revision = shallowRef(0)

/** Two independent 32-bit string hashes: a collision would need both to collide. */
export function signatureHash(sig: string): string {
  let a = 5381
  let b = 52711
  for (let i = 0; i < sig.length; i++) {
    const c = sig.charCodeAt(i)
    a = ((a << 5) + a + c) | 0
    b = Math.imul(b ^ c, 16777619)
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}

function readRows(): SignatureRows {
  if (rows) return rows
  try {
    const raw = globalThis.localStorage?.getItem(SIGNATURES_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    rows = parsed && typeof parsed === 'object' ? (parsed as SignatureRows) : {}
  } catch {
    rows = {}
  }
  return rows
}

function writeRows(next: SignatureRows): void {
  rows = next
  revision.value++
  try {
    globalThis.localStorage?.setItem(SIGNATURES_KEY, JSON.stringify(next))
  } catch {
    // No storage: this session still remembers; the next one reshoots.
  }
}

/** The stored picture of `key` was taken at exactly `sig` (on this device). */
export function isShotCurrent(key: string, sig: string): boolean {
  void revision.value
  return readRows()[key]?.sig === signatureHash(sig)
}

/** This device remembers what it shot `key` at (whatever that was). */
export function hasShotSignature(key: string): boolean {
  void revision.value
  return !!readRows()[key]
}

/** Remember the signature a picture of `key` was just taken at. */
export function rememberShotSignature(key: string, sig: string): void {
  const next = { ...readRows(), [key]: { sig: signatureHash(sig), at: Date.now() } }
  const keys = Object.keys(next)
  if (keys.length > MAX_SIGNATURES) {
    keys.sort((x, y) => next[x]!.at - next[y]!.at)
    for (const old of keys.slice(0, keys.length - MAX_SIGNATURES)) delete next[old]
  }
  writeRows(next)
}

/** Forget the signatures of pictures that were removed. */
export function forgetShotSignatures(keys: readonly string[]): void {
  if (!keys.length) return
  const next = { ...readRows() }
  for (const key of keys) delete next[key]
  writeRows(next)
}

/** Drop the in-memory copy (between test cases; storage is the truth). */
export function resetShotSignatures(): void {
  rows = null
  revision.value++
}
