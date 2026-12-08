// The Google pack — FAST connectors (one click, "Connect with Google", no keys) that READ
// the user's own Google data: Docs, Slides, Tasks, Contacts, YouTube Studio, Analytics
// and Search Console. They share the server-owned Google grant of Gmail / Calendar
// (server/utils/googleOAuth.ts): each one adds its own read-only scopes to it.
//
// A widget reads them with ctx.data.venueGet({ provider, path, params }) against the
// service's documented Google REST path. Everything routes through
// /api/connections/google, which holds the tokens and allows only the read routes in
// server/utils/googleRest.ts. The connection row carries no secret, only the marker.
//
// Not servable to others: a published widget/API cannot read these (venueRead refuses
// every Fast Connector), since the grant belongs to whoever is signed in.

import type { Candle, DataParams, VenueRestParams } from '~/connections/contract'
import type { MarketProvider, ProviderConnection, ValidateResult } from './lib/types'
import { fetchGoogleStatus, type GoogleFastService } from './lib/googleConnect'

type PackService = Exclude<GoogleFastService, 'calendar' | 'gmail'>
type Params = Record<string, string | number | boolean>

async function googleRead(service: PackService, path: string, params?: Params): Promise<unknown> {
  return await $fetch<unknown>('/api/connections/google', { method: 'POST', body: { service, path, params } })
}

/** The params the proxy accepts: scalars only, booleans as-is (the proxy stringifies). */
export function googleParams(raw: VenueRestParams['params']): Params {
  const out: Params = {}
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return out
}

interface PackOpts {
  id: string
  name: string
  service: PackService
  description: string
  /** A cheap read proving the API answers for this account (e.g. it is enabled in
   *  Nexow's Google project). Omitted where Google has no list endpoint to ping. */
  ping?: { path: string; params?: Params }
}

function notCandles(name: string): string {
  return `${name} has no candle data — read it with ctx.data.venueGet({ provider, path, params }), not history()/subscribe().`
}

export function googlePackProvider(o: PackOpts): MarketProvider {
  return {
    id: o.id,
    name: o.name,
    description: o.description,
    // The Google sign-in IS the credential (stored as a non-secret marker).
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    fastAuth: { kind: 'google', service: o.service },
    async validate(): Promise<ValidateResult> {
      const status = await fetchGoogleStatus()
      if (!status[o.service]) throw new Error(`${o.name} is not connected — sign in with Google first`)
      if (o.ping) await googleRead(o.service, o.ping.path, o.ping.params)
      return { accounts: status.email ? [{ id: status.email, label: status.email }] : [] }
    },
    fetchHistory: (_params: DataParams): Promise<Candle[]> => {
      throw new Error(notCandles(o.name))
    },
    subscribe: (_params, _conn, _cb, onError) => {
      onError?.(notCandles(o.name))
      return () => {}
    },
    async restGet(params: VenueRestParams, conn: ProviderConnection | null): Promise<unknown> {
      if (!conn) throw new Error(`Connect ${o.name} first`)
      const path = (params.path || '').trim()
      // A fast, readable failure; the authoritative allow-list lives in the proxy.
      if (!path.startsWith('/') || path.includes('..')) {
        throw new Error(`Invalid ${o.name} path '${path}' — pass an absolute Google REST path`)
      }
      return googleRead(o.service, path, googleParams(params.params))
    }
  }
}

export const googleDocs = googlePackProvider({
  id: 'google_docs',
  name: 'Google Docs',
  service: 'docs',
  description:
    "Read the user's Google Docs (signed in with Google, read-only). ctx.data.venueGet({ provider: 'google_docs', path: '/v1/documents/<documentId>' }) returns the Docs API Document (body.content paragraphs → textRun.content). The id is the part of the doc URL after /d/. Listing files is not possible (Drive access is not granted): the user supplies the doc URL or id."
})

export const googleSlides = googlePackProvider({
  id: 'google_slides',
  name: 'Google Slides',
  service: 'slides',
  description:
    "Read the user's Google Slides decks (signed in with Google, read-only). Paths: /v1/presentations/<id>, /v1/presentations/<id>/pages/<pageObjectId>, and .../thumbnail (a PNG contentUrl). The id is the part of the deck URL after /d/; there is no file listing."
})

export const googleTasks = googlePackProvider({
  id: 'google_tasks',
  name: 'Google Tasks',
  service: 'tasks',
  description:
    "Read the user's Google Tasks (signed in with Google, read-only). Paths: /tasks/v1/users/@me/lists (task lists), /tasks/v1/lists/<listId>/tasks (params: showCompleted, showHidden, dueMin, dueMax, maxResults ≤100, pageToken), /tasks/v1/lists/<listId>/tasks/<taskId>. The default list id is '@default'.",
  ping: { path: '/tasks/v1/users/@me/lists', params: { maxResults: 1 } }
})

export const googleContacts = googlePackProvider({
  id: 'google_contacts',
  name: 'Google Contacts',
  service: 'contacts',
  description:
    "Read the user's Google Contacts via the People API (signed in with Google, read-only). Paths: /v1/people/me/connections (params: personFields REQUIRED e.g. 'names,emailAddresses,phoneNumbers', pageSize ≤1000, pageToken), /v1/people:searchContacts (query, readMask), /v1/people/<id>, /v1/contactGroups. Personal data: keep it inside the user's own widget.",
  // Not /v1/people/me: that needs the `profile` scope, which the grant does not carry.
  ping: { path: '/v1/people/me/connections', params: { personFields: 'names', pageSize: 1 } }
})

export const youtubeStudio = googlePackProvider({
  id: 'youtube_studio',
  name: 'YouTube Studio',
  service: 'youtube',
  description:
    "The signed-in user's OWN YouTube channel (signed in with Google, read-only): Data API v3 under /youtube/v3/<resource> (channels?part=snippet,statistics&mine=true, playlistItems, videos?part=statistics&id=…, commentThreads, subscriptions?mine=true…) and YouTube Analytics at /v2/reports (ids='channel==MINE', startDate, endDate YYYY-MM-DD, metrics e.g. 'views,estimatedMinutesWatched,subscribersGained', dimensions e.g. 'day'). For public channels without signing in, use the 'youtube' connector instead.",
  ping: { path: '/youtube/v3/channels', params: { part: 'id', mine: true } }
})

export const googleAnalytics = googlePackProvider({
  id: 'google_analytics',
  name: 'Google Analytics',
  service: 'analytics',
  description:
    "The user's Google Analytics 4 properties (signed in with Google, read-only). List them with /v1beta/accountSummaries (propertySummaries[].property = 'properties/<id>'). Reports: path '/v1beta/properties/<id>:runReport' (or :runRealtimeReport) with params.body = JSON.stringify({ dateRanges: [{ startDate: '28daysAgo', endDate: 'today' }], dimensions: [{ name: 'date' }], metrics: [{ name: 'activeUsers' }] }). Field names: /v1beta/properties/<id>/metadata.",
  ping: { path: '/v1beta/accountSummaries', params: { pageSize: 1 } }
})

export const googleSearchConsole = googlePackProvider({
  id: 'google_search_console',
  name: 'Google Search Console',
  service: 'search_console',
  description:
    "The user's verified Search Console sites (signed in with Google, read-only). List with /webmasters/v3/sites. Search performance: path '/webmasters/v3/sites/<encodeURIComponent(siteUrl)>/searchAnalytics/query' with params.body = JSON.stringify({ startDate, endDate, dimensions: ['query'], rowLimit: 100 }). siteUrl is 'https://example.com/' or 'sc-domain:example.com'. Sitemaps: .../sitemaps. URL inspection: '/v1/urlInspection/index:inspect' with body { inspectionUrl, siteUrl }.",
  ping: { path: '/webmasters/v3/sites' }
})

export const GOOGLE_PACK = [
  googleDocs,
  googleSlides,
  googleTasks,
  googleContacts,
  youtubeStudio,
  googleAnalytics,
  googleSearchConsole
] as const
