// Where a connection's artwork lives, and the one place that turns a stored icon
// string back into a logo.
//
// Two readers with opposite needs share it. The catalog enriches every venue with
// resolved logo + banner URLs, lazily, on first browse. The chrome — a screen tab,
// a workspace square — has to resolve its icon SYNCHRONOUSLY on the first frame or
// paint the wrong glyph and swap it, so the path -> URL map is a plain eager glob
// and this module imports nothing at runtime. Venue NAMES (what the picker's grid
// reads) are the other half, and they live in a 216KB JSON no boot path may parse,
// so they come through a separate async accessor.

/** Bundled by Vite: the glob hands back hashed URLs keyed by file path. We map
 *  relative path (and basename as a fallback) -> url so the JSON can reference a
 *  logo by filename or nested path; a missing logo resolves to null.
 *  `no-inline`: this module sits in the entry, and Vite would otherwise inline every
 *  logo under 4 KB (most of them) as a data URL into the first-visit JS. */
const logoUrls = import.meta.glob('../assets/connections/logos/**/*.{png,svg,jpg,jpeg,webp}', {
  eager: true,
  query: '?url&no-inline',
  import: 'default'
}) as Record<string, string>

const logoByPath: Record<string, string> = {}
const logoByFile: Record<string, string> = {}
for (const [path, url] of Object.entries(logoUrls)) {
  const rel = path.slice(path.indexOf('logos/') + 'logos/'.length)
  logoByPath[rel] = url
  const file = path.split('/').pop()
  if (file) logoByFile[file] = url
}

export function resolveLogoUrl(file: string | null | undefined): string | null {
  if (!file) return null
  return logoByPath[file] ?? logoByFile[file] ?? null
}

/** A connection logo worn as a tab / rail icon, stored as `logo:<path under
 *  logos/>`. The venue's own logo path, NOT the bundler's hashed URL: that URL
 *  changes with every build, and the icon outlives the build that set it. */
export const CONNECTION_ICON_PREFIX = 'logo:'

export function connectionIconToken(logo: string): string {
  return `${CONNECTION_ICON_PREFIX}${logo}`
}

export function isConnectionIcon(value: string | null | undefined): boolean {
  return !!value && value.startsWith(CONNECTION_ICON_PREFIX)
}

/** The bundled URL behind an icon string, or null when it is an ordinary icon (a
 *  typed letter, an emoji) or names a logo this build no longer ships — in which
 *  case the caller falls back to the letter, rather than printing the token. */
export function resolveConnectionIcon(value: string | null | undefined): string | null {
  if (!isConnectionIcon(value)) return null
  return resolveLogoUrl(value!.slice(CONNECTION_ICON_PREFIX.length))
}

/** One venue's logo, as the pickers list it. */
export interface ConnectionLogo {
  id: string
  name: string
  /** What a picker hands back for an icon surface — see CONNECTION_ICON_PREFIX. */
  token: string
  url: string
  fit: 'cover' | 'contain'
}

/** Only the fields the logo list needs, so this module never depends on the
 *  catalog (which drags the provider registry in behind it). */
interface VenueLogoRow {
  id: string
  name: string
  logo?: string | null
  logoFit?: 'cover' | 'contain'
}

let logos: Promise<ConnectionLogo[]> | null = null

/** Every venue that has a logo, alphabetical. Loaded on first ask and kept — the
 *  JSON is heavy enough that a picker must not pull it in just by being mounted. */
export function loadConnectionLogos(): Promise<ConnectionLogo[]> {
  logos ??= import('~/assets/connections/connections_venues.json')
    .then((mod) => {
      const rows = (mod.default as { venues: VenueLogoRow[] }).venues
      return rows
        .flatMap((v) => {
          const url = resolveLogoUrl(v.logo)
          if (!url) return []
          return [{
            id: v.id,
            name: v.name,
            token: connectionIconToken(v.logo!),
            url,
            fit: v.logoFit ?? 'contain'
          }]
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    })
  return logos
}
