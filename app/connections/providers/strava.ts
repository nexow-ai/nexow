// Strava — the athlete's own activity feed via the Strava API v3. Like the other
// social connectors this is kind=social: it serves a FEED of activities (mapped
// onto SocialPost), not candles, so it implements `fetchFeed` and a widget reads
// it with ctx.data.feed({ provider: 'strava' }).
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/strava. Strava auth is OAuth2 with a long-lived refresh token —
// the Client ID + Client Secret + Refresh Token are exchanged server-side for a
// short-lived bearer token on every read — so none of the secrets ever reach the
// browser-run widget (see DIRECT_BLOCKED_VENUES). The connection stores the
// Client ID as apiKey and the Client Secret / Refresh Token as meta.secret /
// meta.refreshToken (toRuntimeConn funnels every non-apiKey field into meta).
// The activity mapper below is pure and unit-tested.

import type { Candle, DataParams, SocialFeedParams, SocialPost } from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { clampFeedLimit, socialProxy } from './lib/social'
import { oauthRedirectUri, openOAuthPopup } from './lib/oauthPopup'

// ---------------------------------------------------------------------------
// Result mapping (pure, browser-safe). /athlete/activities returns an array of
// SummaryActivity; the raw shape below covers only the fields we read.
// ---------------------------------------------------------------------------

/** One Strava SummaryActivity: metric units (meters / seconds), UTC start. */
interface StravaActivity {
  id?: number | string
  name?: string
  /** Modern discriminator ('Run', 'GravelRide', …); `type` is its legacy twin. */
  sport_type?: string
  type?: string
  /** Meters. */
  distance?: number
  /** Seconds. */
  moving_time?: number
  /** Meters. */
  total_elevation_gain?: number
  /** ISO-8601 UTC, e.g. '2026-07-12T06:31:02Z'. */
  start_date?: string
  kudos_count?: number
  comment_count?: number
}

/** Parse a Strava `start_date` (ISO-8601 UTC) to unix seconds. 0 when absent or
 *  unparseable. No Date.now. */
export function stravaStartToEpoch(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0
  const ms = Date.parse(raw.trim())
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
}

/** Human stat line for an activity — '10.5 km · 52m 31s · ↑ 320 m', keeping only
 *  the parts the activity actually has (a plain workout may have none). */
export function formatStravaStats(a: StravaActivity): string {
  const parts: string[] = []
  if (typeof a.distance === 'number' && a.distance > 0) {
    parts.push(`${(a.distance / 1000).toFixed(1)} km`)
  }
  if (typeof a.moving_time === 'number' && a.moving_time > 0) {
    const total = Math.floor(a.moving_time)
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    parts.push(h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`)
  }
  if (typeof a.total_elevation_gain === 'number' && a.total_elevation_gain > 0) {
    parts.push(`↑ ${Math.round(a.total_elevation_gain)} m`)
  }
  return parts.join(' · ')
}

function mapActivity(a: StravaActivity): SocialPost | null {
  if (a?.id === undefined || a.id === null) return null
  const name = (a.name ?? '').trim()
  const statLine = formatStravaStats(a)
  const sport = a.sport_type || a.type || undefined
  const metrics: { likes?: number; replies?: number } = {}
  if (typeof a.kudos_count === 'number') metrics.likes = a.kudos_count
  if (typeof a.comment_count === 'number') metrics.replies = a.comment_count
  // The machine-readable twin of the stat line: meters/seconds, so widgets can
  // filter ("runs > 10 km") without parsing the text.
  const stats: Record<string, number> = {}
  if (typeof a.distance === 'number' && Number.isFinite(a.distance)) stats.distance = a.distance
  if (typeof a.moving_time === 'number' && Number.isFinite(a.moving_time)) stats.movingTime = a.moving_time
  if (typeof a.total_elevation_gain === 'number' && Number.isFinite(a.total_elevation_gain)) {
    stats.elevationGain = a.total_elevation_gain
  }
  return {
    id: String(a.id),
    provider: 'strava',
    channel: sport,
    text: statLine ? (name ? `${name} — ${statLine}` : statLine) : name,
    createdAt: stravaStartToEpoch(a.start_date),
    url: `https://www.strava.com/activities/${a.id}`,
    ...(Object.keys(metrics).length ? { metrics } : {}),
    ...(Object.keys(stats).length ? { stats } : {})
  }
}

/** Map a Strava activities array to SocialPosts, capped to `limit`. `query`
 *  filters locally by activity name or sport (Strava has no search endpoint).
 *  Tolerates a nullish/failed body ([]). Does not re-sort — Strava returns
 *  most-recent-first. */
export function mapStrava(
  raw: StravaActivity[] | null | undefined,
  opts: { limit?: number; query?: string } = {}
): SocialPost[] {
  const q = (opts.query ?? '').trim().toLowerCase()
  const posts: SocialPost[] = []
  for (const a of Array.isArray(raw) ? raw : []) {
    const post = mapActivity(a)
    if (!post) continue
    if (q) {
      const name = (a.name ?? '').toLowerCase()
      const sport = (a.sport_type || a.type || '').toLowerCase()
      if (!name.includes(q) && !sport.includes(q)) continue
    }
    posts.push(post)
  }
  return posts.slice(0, clampFeedLimit(opts.limit, 30, 100))
}

/** Strava's OAuth consent URL for the guided connect flow. `activity:read_all`
 *  is the scope the feed needs (private activities included); `read` rides along
 *  as Strava's baseline. Pure + exported for unit tests. */
export function stravaAuthorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const qs = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    approval_prompt: 'auto',
    scope: 'read,activity:read_all',
    state
  })
  return `https://www.strava.com/oauth/authorize?${qs}`
}

function stravaCall(conn: ProviderConnection, path: string, params: Record<string, unknown> = {}): Promise<unknown> {
  return socialProxy('strava', {
    clientId: conn.apiKey,
    clientSecret: conn.meta?.secret ?? '',
    refreshToken: conn.meta?.refreshToken ?? '',
    path,
    params
  })
}

export const strava: MarketProvider = {
  id: 'strava',
  name: 'Strava',
  description:
    'Athlete activity feed, read through the Strava API v3. A SOCIAL connector, not a market feed: read your recent runs, rides, and workouts with ctx.data.feed({ provider: "strava" }); query filters by activity name or sport. Each post carries stats { distance (meters), movingTime (seconds), elevationGain (meters) } — filter/sort on those, not on the text. Authenticated with a Client ID + Client Secret + Refresh Token from your Strava API application (read-only).',
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  // The guided connect flow: consent popup → one-time code lands on
  // /oauth/strava → the proxy exchanges it (authorization_code grant) → the
  // long-lived refresh token fills the form. This is how the Refresh Token is
  // MEANT to be obtained — the token shown on strava.com/settings/api only has
  // profile read scope and cannot list activities.
  async authorizeOAuth({ credentials }) {
    const clientId = (credentials.apiKey ?? '').trim()
    const secret = (credentials.secret ?? '').trim()
    if (!clientId || !secret) {
      throw new Error('Enter your Strava Client ID and Client Secret first — create them at strava.com/settings/api')
    }
    const state = crypto.randomUUID()
    const code = await openOAuthPopup({
      venue: 'strava',
      url: stravaAuthorizeUrl(clientId, oauthRedirectUri('strava'), state),
      state
    })
    const res = (await socialProxy('strava', { clientId, clientSecret: secret, code })) as {
      refreshToken?: string
    }
    if (!res?.refreshToken) throw new Error('Strava did not return a refresh token — try authorizing again')
    return { refreshToken: res.refreshToken }
  },
  async validate({ apiKey, meta }) {
    const secret = meta.secret ?? ''
    const refreshToken = meta.refreshToken ?? ''
    if (!apiKey || !secret || !refreshToken) {
      throw new Error('Strava needs a Client ID, a Client Secret, and a Refresh Token')
    }
    // Validate against the SAME endpoint the feed uses. /athlete would accept the
    // read-only-profile token shown on strava.com/settings/api, but that token
    // cannot list activities (401 Authorization Error on every feed read) — so a
    // wrong-scope token must fail HERE, at connect time, with guidance.
    let res: unknown
    try {
      res = await socialProxy('strava', {
        clientId: apiKey,
        clientSecret: secret,
        refreshToken,
        path: '/athlete/activities',
        params: { per_page: 1 }
      })
    } catch (err: unknown) {
      const e = err as { data?: { message?: string }; message?: string }
      const detail = e.data?.message || e.message || 'request failed'
      throw new Error(
        `Strava rejected the credentials (${detail}). Check the Client ID / Secret, and note the Refresh Token must be minted through the OAuth authorize flow with scope=activity:read — the token shown on strava.com/settings/api only has profile read scope and cannot list activities.`
      )
    }
    if (!Array.isArray(res)) {
      throw new Error('Strava returned an unexpected response — the Refresh Token may lack the activity:read scope')
    }
    return {}
  },
  async fetchFeed(params: SocialFeedParams, conn: ProviderConnection | null): Promise<SocialPost[]> {
    if (!conn) throw new Error('Connect Strava to read activities')
    const limit = clampFeedLimit(params.limit, 30, 100)
    // With a query we over-fetch (Strava's per_page max), then filter locally —
    // Strava has no search API.
    const perPage = params.query ? 200 : limit
    const raw = (await stravaCall(conn, '/athlete/activities', { per_page: perPage })) as StravaActivity[]
    return mapStrava(raw, { limit, query: params.query })
  },
  // Strava is not a candle source; the two market methods exist only to satisfy
  // the provider interface and point the caller at ctx.data.feed instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error(
      'Strava is a social connector — read activities with ctx.data.feed({ provider: "strava" }), not history()/subscribe().'
    )
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.(
      'Strava is a social connector — read activities with ctx.data.feed({ provider: "strava" }), not history()/subscribe().'
    )
    return () => {}
  }
}
