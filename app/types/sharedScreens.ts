// Shared dashboards: the wire types around the public `shared_screens` table.
// A row is one screen the owner explicitly published to their profile; its
// `payload` is a marketplace ScreenPayload (sanitized at rest) and its
// `widget_meta` carries per-widget viewer hints — whether a widget runs LIVE in
// the visitor's sandbox or shows a frozen SNAPSHOT because it needs the
// owner's keys.

import type { Database } from '~/types/database.types'
import type { AssetBox } from '~/marketplace/assetTypes'

type PublicProfile = Database['public']['Tables']['profiles']['Row']

export type SharedScreenRow = Database['public']['Tables']['shared_screens']['Row']

export type WidgetShareMode = 'live' | 'snapshot' | 'static'

export interface SharedWidgetMeta {
  mode: WidgetShareMode
  /** Frozen preview for keyed widgets — a data:image/… URL captured owner-side. */
  thumb?: string
  /** ISO timestamp of the snapshot capture. */
  capturedAt?: string
  /** Venue ids the widget references (badge tooltips). */
  venues?: string[]
}

/** Per-widget meta keyed by the payload widget ref. */
export type SharedScreenWidgetMeta = Record<string, SharedWidgetMeta>

/** Card summary riding in the public profile snapshot — geometry + counts, no code. */
export interface PublicSharedScreenSummary {
  id: string
  slug: string
  title: string
  widgetCount: number
  groupCount: number
  updatedAt: string
  boxes: AssetBox[]
}

/** SSR payload of the /<username>/d/<slug> visitor page. `payload` and
 *  `widgetMeta` stay raw jsonb here (narrowed client-side, like post artifacts). */
export interface PublicSharedScreenSnapshot {
  profile: PublicProfile | null
  screen: {
    id: string
    slug: string
    title: string
    payload: unknown
    widgetMeta: unknown
    createdAt: string
    updatedAt: string
  } | null
}

const MODES = new Set<WidgetShareMode>(['live', 'snapshot', 'static'])
const THUMB_RE = /^data:image\/(?:png|jpe?g|webp);base64,/

/** Narrow a row's widget_meta jsonb. Invalid entries are dropped; thumbs must be
 *  inline data-image URLs (defense in depth on top of the at-rest trigger, so a
 *  pre-trigger or hand-crafted row can never reach an <img src> with anything else). */
export function parseSharedWidgetMeta(value: unknown): SharedScreenWidgetMeta {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: SharedScreenWidgetMeta = {}
  for (const [ref, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as Record<string, unknown>
    const mode = entry.mode
    if (typeof mode !== 'string' || !MODES.has(mode as WidgetShareMode)) continue
    out[ref] = {
      mode: mode as WidgetShareMode,
      ...(typeof entry.thumb === 'string' && THUMB_RE.test(entry.thumb) ? { thumb: entry.thumb } : {}),
      ...(typeof entry.capturedAt === 'string' ? { capturedAt: entry.capturedAt } : {}),
      ...(Array.isArray(entry.venues)
        ? { venues: entry.venues.filter((v): v is string => typeof v === 'string') }
        : {})
    }
  }
  return out
}
