// How an installed widget presents itself to the operating system.
//
// An optional `pwa` object on the widget HEAD (`user_docs`, collection `widget`), written
// when the owner installs it. Its presence is also what says "this widget has an app", so
// closing it on the canvas keeps the record alive (see archiveWidget, recoverOrphans).
//
// It is separate from `icon` (~/widgets/widgetIcon), which is the picture the widget shows
// everywhere and which the phone also writes. These are renditions of that picture in the
// shapes each OS wants. `source` records which `icon.url` they were drawn from, so a browser
// that sees a newer icon knows to redraw them.
//
// Pure — no I/O, no Nuxt — so the storage backends, the server and node tests all import it.

export interface WidgetPwaIcons {
  /** Rounded corners on transparency: what a desktop shows as it is. */
  any192: string
  any512: string
  /** Full bleed, content inside the safe zone: Android applies its own mask. */
  maskable512: string
  /** Opaque, because iOS paints transparency black. */
  apple180: string
}

export interface WidgetPwaIdentity {
  name: string
  shortName: string
  /** `#RRGGBB`: the OS launch splash and the title bar. */
  accent: string
  icons: WidgetPwaIcons
  /** The `icon.url` these renditions were drawn from. */
  source?: string
  installedAt: number
  updatedAt: number
}

export const WIDGET_PWA_DEFAULT_ACCENT = '#18181B'
const MAX_NAME = 45
const SHORT_NAME = 12
const MAX_URL = 1000
const HEX = /^#[0-9a-f]{6}$/i

function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > MAX_URL) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname ? value : null
  } catch {
    return null
  }
}

/** What launchers can fit under an icon: the name when it is short, else its first word
 *  when that is, else the name cut. */
export function shortAppName(name: string): string {
  const clean = name.trim()
  if (clean.length <= SHORT_NAME) return clean
  const first = clean.split(/\s+/)[0] ?? ''
  return first.length >= 3 && first.length <= SHORT_NAME ? first : clean.slice(0, SHORT_NAME).trim()
}

export function cleanAppName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim()
}

/**
 * The identity a head carries, or null if it has none.
 *
 * Tolerant like every reader of replicated data, but all-or-nothing about the icons: a
 * manifest with some of them would pass as installable on one platform and show a blank
 * tile on another, so a partial set is treated as no identity and gets redrawn.
 */
export function parseWidgetPwa(raw: unknown): WidgetPwaIdentity | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const name = typeof r.name === 'string' ? cleanAppName(r.name) : ''
  if (!name) return null
  const rawIcons = r.icons && typeof r.icons === 'object' ? r.icons as Record<string, unknown> : {}
  const any192 = httpsUrl(rawIcons.any192)
  const any512 = httpsUrl(rawIcons.any512)
  const maskable512 = httpsUrl(rawIcons.maskable512)
  const apple180 = httpsUrl(rawIcons.apple180)
  if (!any192 || !any512 || !maskable512 || !apple180) return null
  const short = typeof r.shortName === 'string' ? r.shortName.trim().slice(0, SHORT_NAME).trim() : ''
  const source = httpsUrl(r.source)
  return {
    name,
    shortName: short || shortAppName(name),
    accent: typeof r.accent === 'string' && HEX.test(r.accent) ? r.accent.toUpperCase() : WIDGET_PWA_DEFAULT_ACCENT,
    icons: { any192, any512, maskable512, apple180 },
    ...(source ? { source } : {}),
    installedAt: typeof r.installedAt === 'number' && Number.isFinite(r.installedAt) ? r.installedAt : 0,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0
  }
}

/** True when the widget's chosen picture has changed since these icons were drawn. */
export function widgetPwaIconsStale(pwa: WidgetPwaIdentity | null, iconUrl: string | null | undefined): boolean {
  if (!pwa) return true
  return !!iconUrl && pwa.source !== iconUrl
}
