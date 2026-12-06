// The `/<username>/…` URL namespace: who may own it, and what a path segment of
// it is allowed to look like.
//
// Two routes now serve public URLs under a person's profile — the widget data
// feed (server/routes/[username]/api/w/…) and the widget API
// (server/routes/[username]/api/widgets/…) — and both have to answer the same
// question before touching the database: is this first segment a username at
// all, or is it an app route wearing one's clothes?
//
// It lives here rather than in either route because a list that exists twice is
// a list that disagrees once. There is deliberately no reserved-name check at
// SIGNUP (0007_username_claim.sql enforces only the format), so nothing stops
// someone claiming `docs`; what these routes guarantee is that claiming it buys
// no reach into a path the app already owns.

/** Username shape, mirroring the `profiles_username_format` check in 0007. */
export const USERNAME_RE = /^[a-z0-9_]{3,24}$/

/**
 * First path segments the app itself serves, so a profile can never shadow one.
 *
 * Sourced from the real route table (app/pages/**) plus the Nuxt/Nitro prefixes:
 * `/`, `/community`, `/docs/*`, `/embed/{w,p}/[id]`, `/m/[id]`, `/oauth/[venue]`, `/p/[id]`,
 * `/r/[id]`, `/share`, `/ws/[id]`, `/copilot`, `/marketplace`, `/connectors`, `/settings`,
 * `/account`, `/widgets`, `/[username]`, `/[username]/d/[slug]`. Add to this when a
 * top-level page route is added — test/server/profileNamespace.test.ts checks the two stay in step.
 */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'api',
  'p',
  'm',
  'r',
  'docs',
  'share',
  'ws',
  'widget-app',
  'widget-install',
  'community',
  // The panels as pages of the app shell (PANEL_ACTIONS[].path).
  'copilot',
  // No page since 2026-12-06 (a Widgets tab now), but nuxt.config redirects
  // /marketplace to it, so a profile there could never be reached.
  'marketplace',
  'connectors',
  'settings',
  'account',
  'widgets',
  'embed',
  'oauth',
  'mcp',
  '_nuxt',
  '__nuxt',
  '_ipx',
  'sw.js',
  'manifest.webmanifest',
  '.well-known'
])

/** Is `raw` a username this server will resolve under `/<username>/…`? */
export function isServableUsername(raw: string): boolean {
  return USERNAME_RE.test(raw) && !RESERVED_USERNAMES.has(raw)
}

/**
 * Normalize the `username` router param: trim, strip a leading `@` (people paste
 * handles), lowercase — usernames are stored lowercase and matched
 * case-insensitively (0007's `lower(username)` unique index).
 *
 * Trim BEFORE the `@`: the original inline version in the feed route stripped
 * first, so a pasted `  @alice ` kept its `@`, failed the format check and 404ed
 * for a profile that exists. Only ONE `@` is removed — `@@alice` stays malformed
 * rather than being cleaned up into a name the caller did not type.
 */
export function normalizeUsername(raw: unknown): string {
  return String(raw ?? '').trim().replace(/^@/, '').trim().toLowerCase()
}

/**
 * Shape of a URL-addressable name a user coins: an API slug, a controller, an
 * endpoint. Lowercase kebab, no leading/trailing dash, 1–64 chars — the same
 * spelling `widget_data_endpoints_slug_shape` (0132) already uses, so the two
 * families of URL read alike.
 */
export const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/

export function isSlug(raw: unknown): raw is string {
  return typeof raw === 'string' && SLUG_RE.test(raw)
}
