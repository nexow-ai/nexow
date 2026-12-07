// The read surface of the Google pack Fast Connectors (Docs, Slides, Tasks, Contacts,
// YouTube Studio, Analytics, Search Console), behind ctx.data.venueGet.
//
// A widget names a service and a Google REST path; this module is the boundary that
// decides whether that path is a READ the service's consent covers, and on which host.
// Nothing else reaches Google: every route below is anchored, the host comes from the
// table (never from the caller), and the OAuth scopes granted are read-only anyway.
//
// Two Google "reads" are POSTs by API design — Analytics reports and Search Console
// search analytics / URL inspection take a JSON request body. Only those listed routes
// accept one; the widget passes it as the JSON string `params.body`.

import { createError } from 'h3'
import type { GoogleService } from './googleOAuth'

export type GoogleRestService = Exclude<GoogleService, 'calendar' | 'gmail'>

export const GOOGLE_REST_SERVICES: readonly GoogleRestService[] = [
  'docs',
  'slides',
  'tasks',
  'contacts',
  'youtube',
  'analytics',
  'search_console'
]

interface Route {
  method: 'GET' | 'POST'
  host: string
  path: RegExp
}

/** One opaque Google id (document, list, task, page…). */
const ID = '[A-Za-z0-9_\\-]+'
/** A Search Console property: URL-encoded `https://…/` or `sc-domain:example.com`. */
const SITE = '[A-Za-z0-9_\\-.~%:]+'
const PROPERTY = 'properties/\\d+'
/** A task list id, or `@default` (Google's alias for the user's default list). */
const TASK_LIST = `(?:@default|${ID})`

const r = (method: Route['method'], host: string, path: string): Route => ({
  method,
  host,
  path: new RegExp(`^${path}$`)
})

const DOCS = 'https://docs.googleapis.com'
const SLIDES = 'https://slides.googleapis.com'
const TASKS = 'https://tasks.googleapis.com'
const PEOPLE = 'https://people.googleapis.com'
const GOOGLEAPIS = 'https://www.googleapis.com'
const YT_ANALYTICS = 'https://youtubeanalytics.googleapis.com'
const GA_ADMIN = 'https://analyticsadmin.googleapis.com'
const GA_DATA = 'https://analyticsdata.googleapis.com'
const SEARCH_CONSOLE = 'https://searchconsole.googleapis.com'

export const GOOGLE_ROUTES: Record<GoogleRestService, Route[]> = {
  docs: [r('GET', DOCS, `/v1/documents/${ID}`)],
  slides: [
    r('GET', SLIDES, `/v1/presentations/${ID}`),
    r('GET', SLIDES, `/v1/presentations/${ID}/pages/${ID}`),
    r('GET', SLIDES, `/v1/presentations/${ID}/pages/${ID}/thumbnail`)
  ],
  tasks: [
    r('GET', TASKS, '/tasks/v1/users/@me/lists'),
    r('GET', TASKS, `/tasks/v1/users/@me/lists/${TASK_LIST}`),
    r('GET', TASKS, `/tasks/v1/lists/${TASK_LIST}/tasks`),
    r('GET', TASKS, `/tasks/v1/lists/${TASK_LIST}/tasks/${ID}`)
  ],
  contacts: [
    r('GET', PEOPLE, '/v1/people/me'),
    r('GET', PEOPLE, '/v1/people/me/connections'),
    r('GET', PEOPLE, `/v1/people/${ID}`),
    r('GET', PEOPLE, '/v1/people:searchContacts'),
    r('GET', PEOPLE, '/v1/people:batchGet'),
    r('GET', PEOPLE, '/v1/contactGroups'),
    r('GET', PEOPLE, `/v1/contactGroups/${ID}`)
  ],
  youtube: [
    r(
      'GET',
      GOOGLEAPIS,
      '/youtube/v3/(?:channels|videos|playlists|playlistItems|search|commentThreads|comments|subscriptions|activities|videoCategories|captions|i18nRegions|i18nLanguages)'
    ),
    r('GET', YT_ANALYTICS, '/v2/reports'),
    r('GET', YT_ANALYTICS, '/v2/groups'),
    r('GET', YT_ANALYTICS, '/v2/groupItems')
  ],
  analytics: [
    r('GET', GA_ADMIN, '/v1beta/accountSummaries'),
    r('GET', GA_ADMIN, `/v1beta/${PROPERTY}`),
    r('GET', GA_ADMIN, `/v1beta/${PROPERTY}/dataStreams`),
    r('GET', GA_DATA, `/v1beta/${PROPERTY}/metadata`),
    r('POST', GA_DATA, `/v1beta/${PROPERTY}:(?:runReport|runRealtimeReport|runPivotReport|batchRunReports|checkCompatibility)`)
  ],
  search_console: [
    r('GET', GOOGLEAPIS, '/webmasters/v3/sites'),
    r('GET', GOOGLEAPIS, `/webmasters/v3/sites/${SITE}`),
    r('GET', GOOGLEAPIS, `/webmasters/v3/sites/${SITE}/sitemaps`),
    r('POST', GOOGLEAPIS, `/webmasters/v3/sites/${SITE}/searchAnalytics/query`),
    r('POST', SEARCH_CONSOLE, '/v1/urlInspection/index:inspect')
  ]
}

export function parseGoogleRestService(value: unknown): GoogleRestService | null {
  return typeof value === 'string' && (GOOGLE_REST_SERVICES as readonly string[]).includes(value)
    ? (value as GoogleRestService)
    : null
}

const MAX_PARAMS = 40
const MAX_VALUE = 2000
const MAX_BODY = 32_000
const PARAM_KEY = /^[A-Za-z][A-Za-z0-9_.\-[\]]{0,63}$/
/** Credentials must come from the server's own grant, never from the caller. */
const RESERVED_PARAMS = new Set(['access_token', 'oauth_token', 'key', 'bearer_token'])

export interface GoogleRead {
  url: string
  method: 'GET' | 'POST'
  query: Record<string, string>
  body?: Record<string, unknown>
}

function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message })
}

/** Resolve a widget's (service, path, params) to one allow-listed Google read, or 400. */
export function resolveGoogleRead(service: GoogleRestService, rawPath: unknown, rawParams: unknown): GoogleRead {
  if (typeof rawPath !== 'string' || rawPath.length > 512) bad('Invalid path')
  const path = rawPath.trim()
  if (
    !path.startsWith('/')
    || path.includes('//')
    || path.includes('..')
    || /%2e/i.test(path)
    || /[?#\\\s]/.test(path)
    || [...path].some((c) => c < ' ' || c === '\x7F')
  ) {
    bad('Invalid path')
  }
  const route = GOOGLE_ROUTES[service].find((rt) => rt.path.test(path))
  if (!route) bad(`'${path}' is not a read this connection allows`)

  if (rawParams != null && (typeof rawParams !== 'object' || Array.isArray(rawParams))) bad('Invalid params')
  const entries = Object.entries((rawParams ?? {}) as Record<string, unknown>)
  if (entries.length > MAX_PARAMS) bad('Too many params')

  const query: Record<string, string> = {}
  let body: Record<string, unknown> | undefined
  for (const [k, v] of entries) {
    if (k === 'body') {
      if (route.method !== 'POST') bad('This read takes no request body')
      if (typeof v !== 'string' || v.length > MAX_BODY) bad('body must be a JSON string')
      let parsed: unknown
      try {
        parsed = JSON.parse(v)
      } catch {
        bad('body is not valid JSON')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) bad('body must be a JSON object')
      body = parsed as Record<string, unknown>
      continue
    }
    if (!PARAM_KEY.test(k) || RESERVED_PARAMS.has(k.toLowerCase())) bad(`Invalid param '${k}'`)
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') bad(`Invalid value for '${k}'`)
    const s = String(v)
    if (s.length > MAX_VALUE) bad(`Value for '${k}' is too long`)
    query[k] = s
  }
  if (route.method === 'POST' && !body) bad('This read needs params.body (a JSON string)')

  return { url: `${route.host}${path}`, method: route.method, query, ...(body ? { body } : {}) }
}
