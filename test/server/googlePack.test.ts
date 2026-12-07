// @vitest-environment node
//
// The Google pack Fast Connectors (Docs, Slides, Tasks, Contacts, YouTube Studio,
// Analytics, Search Console):
//   - server/utils/googleRest.ts — the read allow-list: right host per route, nothing
//     that writes, no caller-chosen host, no credential smuggled in the query;
//   - server/api/connections/google.post.ts — session-bound, refuses before Google;
//   - server/utils/venueRead.ts — a Fast Connector is never served to others;
//   - app/connections/providers/google-pack.ts — the client adapters.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

const googleFetch = vi.fn()
const requireGoogleUser = vi.fn(async () => 'user-1')

vi.mock('~~/server/utils/googleOAuth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/googleOAuth')>()),
  googleFetch: (...args: unknown[]) => googleFetch(...args),
  requireGoogleUser: () => requireGoogleUser()
}))

let bodyToReturn: unknown
const fetchMock = vi.fn()

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.setHeader = vi.fn()
  g.readBody = vi.fn(async () => bodyToReturn)
  g.$fetch = fetchMock
})

beforeEach(() => {
  googleFetch.mockReset()
  requireGoogleUser.mockClear()
  fetchMock.mockReset()
  bodyToReturn = undefined
})

async function rejection(run: () => unknown): Promise<Error & { statusCode?: number; statusMessage?: string }> {
  try {
    await run()
  } catch (err) {
    return err as Error & { statusCode?: number; statusMessage?: string }
  }
  throw new Error('expected a rejection')
}

// ---------------------------------------------------------------------------
describe('googleOAuth services', () => {
  it('knows every pack service, and nothing else', async () => {
    const { parseService } = await import('~~/server/utils/googleOAuth')
    for (const s of ['docs', 'slides', 'tasks', 'contacts', 'youtube', 'analytics', 'search_console']) {
      expect(parseService(s)).toBe(s)
    }
    for (const s of ['drive', 'fitness', 'toString', '__proto__', 'constructor', '']) expect(parseService(s)).toBeNull()
  })

  it('asks the pack only for read-only, non-restricted scopes', async () => {
    const { SERVICE_SCOPES } = await import('~~/server/utils/googleOAuth')
    const { GOOGLE_REST_SERVICES } = await import('~~/server/utils/googleRest')
    // Google's restricted families (CASA assessment): never requested by the pack.
    const restricted = /\/auth\/(drive(\.|$)|gmail|fitness|googlehealth|chat\.|dataportability)/
    for (const s of GOOGLE_REST_SERVICES) {
      for (const sc of SERVICE_SCOPES[s]) {
        expect(sc, s).toMatch(/\.readonly$/)
        expect(sc, s).not.toMatch(restricted)
      }
    }
  })
})

// ---------------------------------------------------------------------------
describe('resolveGoogleRead (the allow-list)', () => {
  it('maps each read to its own Google host', async () => {
    const { resolveGoogleRead } = await import('~~/server/utils/googleRest')
    const cases: [Parameters<typeof resolveGoogleRead>[0], string, string][] = [
      ['docs', '/v1/documents/1AbC_d-9', 'https://docs.googleapis.com/v1/documents/1AbC_d-9'],
      ['slides', '/v1/presentations/p1/pages/g2/thumbnail', 'https://slides.googleapis.com/v1/presentations/p1/pages/g2/thumbnail'],
      ['tasks', '/tasks/v1/lists/@default/tasks'.replace('@default', 'MTE'), 'https://tasks.googleapis.com/tasks/v1/lists/MTE/tasks'],
      ['tasks', '/tasks/v1/users/@me/lists', 'https://tasks.googleapis.com/tasks/v1/users/@me/lists'],
      ['contacts', '/v1/people:searchContacts', 'https://people.googleapis.com/v1/people:searchContacts'],
      ['youtube', '/youtube/v3/playlistItems', 'https://www.googleapis.com/youtube/v3/playlistItems'],
      ['youtube', '/v2/reports', 'https://youtubeanalytics.googleapis.com/v2/reports'],
      ['analytics', '/v1beta/accountSummaries', 'https://analyticsadmin.googleapis.com/v1beta/accountSummaries'],
      ['analytics', '/v1beta/properties/123/metadata', 'https://analyticsdata.googleapis.com/v1beta/properties/123/metadata'],
      ['search_console', '/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps', 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps']
    ]
    for (const [service, path, url] of cases) {
      const r = resolveGoogleRead(service, path, {})
      expect(r.url, path).toBe(url)
      expect(r.method).toBe('GET')
    }
  })

  it('accepts the @default task list', async () => {
    const { resolveGoogleRead } = await import('~~/server/utils/googleRest')
    // '@default' is Google's alias for the default list: an ID segment must take it.
    expect(() => resolveGoogleRead('tasks', '/tasks/v1/lists/@default/tasks', {})).not.toThrow()
  })

  it('passes scalar params as strings and keeps POST reads behind a JSON body', async () => {
    const { resolveGoogleRead } = await import('~~/server/utils/googleRest')
    expect(resolveGoogleRead('youtube', '/youtube/v3/channels', { part: 'id', mine: true, maxResults: 5 }).query).toEqual({
      part: 'id',
      mine: 'true',
      maxResults: '5'
    })
    const report = resolveGoogleRead('analytics', '/v1beta/properties/42:runReport', {
      body: JSON.stringify({ metrics: [{ name: 'activeUsers' }] })
    })
    expect(report).toMatchObject({
      method: 'POST',
      url: 'https://analyticsdata.googleapis.com/v1beta/properties/42:runReport',
      body: { metrics: [{ name: 'activeUsers' }] },
      query: {}
    })
    const sc = resolveGoogleRead('search_console', '/webmasters/v3/sites/https%3A%2F%2Fexample.com%2F/searchAnalytics/query', {
      body: '{"startDate":"2026-11-01","endDate":"2026-11-30"}'
    })
    expect(sc.method).toBe('POST')
  })

  it('refuses writes, other services\' paths and path tricks', async () => {
    const { resolveGoogleRead } = await import('~~/server/utils/googleRest')
    const refused: [Parameters<typeof resolveGoogleRead>[0], string][] = [
      ['docs', '/v1/documents/abc:batchUpdate'], // a write
      ['docs', '/v1/documents'], // create
      ['tasks', '/tasks/v1/lists/abc/clear'], // a write
      ['tasks', '/v1/documents/abc'], // another service's path
      ['contacts', '/v1/people:createContact'],
      ['contacts', '/v1/people/abc:updateContact'],
      ['youtube', '/youtube/v3/videos/rate'],
      ['youtube', '/upload/youtube/v3/videos'],
      ['analytics', '/v1beta/properties/1/conversionEvents'],
      ['analytics', '/v1alpha/properties/1:runReport'],
      ['search_console', '/webmasters/v3/sites/x/sitemaps/y'], // PUT/DELETE target
      ['docs', '/v1/documents/../../evil'],
      ['docs', '/v1/documents/%2e%2e'],
      ['docs', '//evil.com/v1/documents/a'],
      ['docs', 'https://evil.com/v1/documents/a'],
      ['docs', '/v1/documents/a?key=x'],
      ['docs', '/v1/documents/a#x'],
      ['docs', '/v1/documents/a\\b'],
      ['docs', '/v1/documents/a b'],
      ['docs', '/v1/documents/a\u0000']
    ]
    for (const [service, path] of refused) {
      const err = await rejection(() => resolveGoogleRead(service, path, {}))
      expect(err.statusCode, `${service} ${path}`).toBe(400)
    }
  })

  it('refuses smuggled credentials, odd params and misplaced bodies', async () => {
    const { resolveGoogleRead } = await import('~~/server/utils/googleRest')
    const tasks = '/tasks/v1/users/@me/lists'
    for (const params of [
      { access_token: 'other' },
      { Key: 'AIza' },
      { oauth_token: 'x' },
      { 'bad key': 1 },
      { nested: { a: 1 } },
      { list: [1, 2] },
      { long: 'x'.repeat(2001) },
      { body: '{}' }, // GET route takes no body
      Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`p${i}`, 1]))
    ]) {
      const err = await rejection(() => resolveGoogleRead('tasks', tasks, params))
      expect(err.statusCode, JSON.stringify(params).slice(0, 60)).toBe(400)
    }
    const report = '/v1beta/properties/1:runReport'
    for (const params of [{}, { body: 'not json' }, { body: '[1]' }, { body: 'null' }, { body: { a: 1 } }, { body: 'x'.repeat(32_001) }]) {
      const err = await rejection(() => resolveGoogleRead('analytics', report, params as never))
      expect(err.statusCode).toBe(400)
    }
    expect((await rejection(() => resolveGoogleRead('docs', '/v1/documents/a', 'q=1'))).statusCode).toBe(400)
  })
})

// ---------------------------------------------------------------------------
describe('POST /api/connections/google', () => {
  let handler: (event: unknown) => Promise<unknown>
  beforeAll(async () => {
    handler = (await import('~~/server/api/connections/google.post')).default as never
  })

  it('reads with the session owner\'s grant on the allow-listed host', async () => {
    bodyToReturn = { service: 'tasks', path: '/tasks/v1/users/@me/lists', params: { maxResults: 1 } }
    googleFetch.mockResolvedValueOnce({ items: [] })
    expect(await handler({})).toEqual({ items: [] })
    expect(requireGoogleUser).toHaveBeenCalledTimes(1)
    const [, userId, service, url, opts] = googleFetch.mock.calls[0]!
    expect(userId).toBe('user-1')
    expect(service).toBe('tasks') // the scope check runs against THIS service
    expect(url).toBe('https://tasks.googleapis.com/tasks/v1/users/@me/lists')
    expect(opts).toEqual({ method: 'GET', query: { maxResults: '1' } })
  })

  it('sends POST reads with their JSON body', async () => {
    bodyToReturn = { service: 'analytics', path: '/v1beta/properties/7:runReport', params: { body: '{"limit":"5"}' } }
    googleFetch.mockResolvedValueOnce({ rows: [] })
    await handler({})
    expect(googleFetch.mock.calls[0]![4]).toEqual({ method: 'POST', query: {}, body: { limit: '5' } })
  })

  it('refuses Gmail/Calendar, unknown services and bad paths before calling Google', async () => {
    for (const body of [
      { service: 'gmail', path: '/gmail/v1/users/me/messages' },
      { service: 'calendar', path: '/calendar/v3/calendars/primary/events' },
      { service: 'drive', path: '/drive/v3/files' },
      { service: 'docs', path: '/v1/documents/a:batchUpdate' },
      {}
    ]) {
      bodyToReturn = body
      expect((await rejection(() => handler({}))).statusCode).toBe(400)
    }
    expect(googleFetch).not.toHaveBeenCalled()
  })

  it('requires a signed-in user first', async () => {
    requireGoogleUser.mockRejectedValueOnce(createError({ statusCode: 401, statusMessage: 'Sign in' }))
    bodyToReturn = { service: 'docs', path: '/v1/documents/a' }
    expect((await rejection(() => handler({}))).statusCode).toBe(401)
    expect(googleFetch).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('callVenueRead never serves a Fast Connector', () => {
  it('refuses every Google pack venue (and Gmail/Calendar) without touching the network', async () => {
    const { callVenueRead } = await import('~~/server/utils/venueRead')
    const conn = { providerId: 'x', apiKey: 'google-oauth' }
    for (const venue of ['google_docs', 'google_tasks', 'youtube_studio', 'google_analytics', 'google_search_console', 'google_calendar', 'gmail']) {
      const err = await rejection(() => callVenueRead('venueGet', venue, { path: '/v1/documents/a' }, conn))
      expect(err.name, venue).toBe('VenueReadError')
      expect((err as { statusCode?: number }).statusCode, venue).toBe(403)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
describe('google pack client adapters', () => {
  const STATUS = {
    connected: true,
    email: 'me@example.com',
    calendar: false,
    gmail: false,
    docs: true,
    slides: false,
    tasks: true,
    contacts: false,
    youtube: false,
    analytics: false,
    search_console: false
  }

  it('registers seven read-only Google Fast Connectors', async () => {
    const { PROVIDERS } = await import('~/connections')
    for (const [id, service] of [
      ['google_docs', 'docs'],
      ['google_slides', 'slides'],
      ['google_tasks', 'tasks'],
      ['google_contacts', 'contacts'],
      ['youtube_studio', 'youtube'],
      ['google_analytics', 'analytics'],
      ['google_search_console', 'search_console']
    ] as const) {
      const p = PROVIDERS[id]!
      expect(p.fastAuth, id).toEqual({ kind: 'google', service })
      expect(p.restGet, id).toBeTypeOf('function')
      expect(p.fields, id).toEqual([])
      expect(p.placeOrder, id).toBeUndefined()
    }
  })

  it('validates from the Google status, then pings the API', async () => {
    const { googleTasks, googleDocs, youtubeStudio } = await import('~/connections/providers/google-pack')
    fetchMock.mockImplementation(async (url: string) => (url === '/api/google/status' ? STATUS : { items: [] }))
    expect(await googleTasks.validate!({ apiKey: '', meta: {} })).toEqual({ accounts: [{ id: 'me@example.com', label: 'me@example.com' }] })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/connections/google', {
      method: 'POST',
      body: { service: 'tasks', path: '/tasks/v1/users/@me/lists', params: { maxResults: 1 } }
    })
    fetchMock.mockClear()
    await googleDocs.validate!({ apiKey: '', meta: {} }) // no list endpoint: status only
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await expect(youtubeStudio.validate!({ apiKey: '', meta: {} })).rejects.toThrow(/not connected/)
  })

  it('restGet posts service + path + scalar params to the proxy', async () => {
    const { googleAnalytics } = await import('~/connections/providers/google-pack')
    fetchMock.mockResolvedValueOnce({ rows: [] })
    await googleAnalytics.restGet!(
      { path: ' /v1beta/properties/1:runReport ', params: { body: '{}', bad: { x: 1 } as never, n: 2 } },
      { providerId: 'google_analytics', apiKey: 'google-oauth' }
    )
    expect(fetchMock).toHaveBeenCalledWith('/api/connections/google', {
      method: 'POST',
      body: { service: 'analytics', path: '/v1beta/properties/1:runReport', params: { body: '{}', n: 2 } }
    })
    await expect(googleAnalytics.restGet!({ path: '/v1beta/accountSummaries' }, null)).rejects.toThrow(/Connect/)
    await expect(
      googleAnalytics.restGet!({ path: '../x' }, { providerId: 'google_analytics', apiKey: 'google-oauth' })
    ).rejects.toThrow(/Invalid/)
  })
})
