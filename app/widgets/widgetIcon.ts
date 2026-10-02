// A widget's own icon — the picture its owner chose for it, the way an app has one.
//
// CONTRACT, shared with the mobile app (nexow-mobile
// lib/src/features/widgets/icon/widget_icon_spec.dart): an optional `icon` object on the
// widget HEAD (`user_docs`, collection `widget`) and, once archived, on its LibraryEntry:
//
//   icon: {
//     kind: 'image' | 'emoji' | 'glyph',
//     url: 'https://…/storage/v1/object/public/profile-posts/<uid>/widget-icons/<widgetId>-<ms>.jpg',
//     emoji?: '📈',              // kind 'emoji'
//     glyph?: 'trending-up',     // kind 'glyph' — a Lucide name (`i-lucide-<name>`)
//     background?: '#0D9488',    // kind 'emoji' / 'glyph'
//     updatedAt?: 1759400000000
//   }
//
// `url` is ALWAYS present: whatever was chosen — a photo, an emoji or a glyph on a colour —
// is rendered once into a square picture and uploaded to the public `profile-posts` bucket
// under the owner's folder (owner-foldered writes, public reads: 0012). So every reader —
// the library rows here, the phone's grid, a private share (0158 snapshots it onto
// `widget_direct_shares.icon`), a marketplace card — needs only the URL and shows the same
// pixels. The other fields record the choice so the editor can reopen on it.
//
// The square is stored whole; whoever shows it rounds the corners. No field, or one that
// does not parse, means the default: the widget's captured preview (the `thumbnail`
// collection), then its placeholder.
//
// Pure — no I/O, no Nuxt — so both storage backends and node tests import it.

export type WidgetIconKind = 'image' | 'emoji' | 'glyph'

export interface WidgetIconSpec {
  kind: WidgetIconKind
  /** The rendered square, https. */
  url: string
  emoji?: string
  glyph?: string
  /** `#RRGGBB`. */
  background?: string
  updatedAt?: number
}

const KINDS: readonly WidgetIconKind[] = ['image', 'emoji', 'glyph']
const HEX = /^#[0-9a-f]{6}$/i
/** Long enough for any storage URL, short enough that a head stays small. */
const MAX_URL = 1000

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > MAX_URL) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname ? value : null
  } catch {
    return null
  }
}

function shortText(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() && value.length <= max ? value : undefined
}

/**
 * The icon a head or entry carries, or null for the default one.
 *
 * Tolerant like every reader of replicated data: a newer client's extra kind is still a
 * picture (it has a URL), and anything without an https URL is ignored rather than
 * rendered — a `javascript:` or `data:` value must never reach an `<img src>` from here.
 */
export function parseWidgetIcon(raw: unknown): WidgetIconSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const url = httpsUrl(r.url)
  if (!url) return null
  const kind: WidgetIconKind = KINDS.includes(r.kind as WidgetIconKind) ? (r.kind as WidgetIconKind) : 'image'
  const icon: WidgetIconSpec = { kind, url }
  if (kind === 'emoji') {
    const emoji = shortText(r.emoji, 32)
    if (emoji) icon.emoji = emoji
  }
  if (kind === 'glyph') {
    const glyph = shortText(r.glyph, 64)
    if (glyph && /^[a-z0-9-]+$/.test(glyph)) icon.glyph = glyph
  }
  if (kind !== 'image' && typeof r.background === 'string' && HEX.test(r.background)) {
    icon.background = r.background.toUpperCase()
  }
  if (typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt)) icon.updatedAt = r.updatedAt
  return icon
}

/** Just the picture, or null. */
export function widgetIconUrl(raw: unknown): string | null {
  return parseWidgetIcon(raw)?.url ?? null
}

/**
 * Which of two icons to keep when a widget's history is folded into an existing library
 * entry: the more recent choice. An icon is the owner's explicit pick, so — unlike the
 * additive fields beside it — the latest one wins; one with no timestamp never beats one
 * that has.
 */
export function newerWidgetIcon(
  current: WidgetIconSpec | undefined,
  incoming: WidgetIconSpec | undefined
): WidgetIconSpec | undefined {
  const next = parseWidgetIcon(incoming) ?? undefined
  if (!next) return current
  const have = parseWidgetIcon(current) ?? undefined
  if (!have) return next
  if (next.url === have.url) return current
  return (next.updatedAt ?? 0) > (have.updatedAt ?? 0) ? next : current
}

/** Every widget/entry id with a chosen icon, mapped to its picture — for the library rows. */
export function collectWidgetIcons(
  rows: Iterable<{ id: string; icon?: unknown }>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const url = widgetIconUrl(row.icon)
    if (row.id && url) out[row.id] = url
  }
  return out
}
