// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { runInNewContext } from 'node:vm'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), read: vi.fn(), identity: vi.fn(), service: vi.fn(), thumb: vi.fn(), db: {} as Record<string, unknown> }))
vi.mock('#supabase/server', () => ({ serverSupabaseClient: async () => ({ ...mocks.db, auth: { getUser: mocks.getUser } }) }))
vi.mock('~~/server/utils/widgetEmbed', async (original) => ({
  ...await original<typeof import('~~/server/utils/widgetEmbed')>(), readWidgetEmbed: mocks.read, readWidgetAppIdentity: mocks.identity,
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: mocks.service }))
import { decodeWidgetThumbnail, readWidgetApp, widgetAppManifestUrl } from '~~/server/utils/widgetApp'
import iconHandler from '~~/server/routes/widget-app/[id]/icon.get'
import manifestHandler from '~~/server/routes/widget-app/[id]/manifest.webmanifest.get'
import workerHandler from '~~/server/routes/widget-app/[id]/sw.js.get'

function event(url = '/widget-app/widget-123/manifest.webmanifest') {
  const req = new IncomingMessage(new Socket())
  req.url = url
  req.method = 'GET'
  const ev = createEvent(req, new ServerResponse(req))
  ev.context.params = { id: 'widget-123' }
  return ev
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NUXT_SECRETS_KEY', 'test-secret-material')
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'owner-123' } }, error: null })
  mocks.read.mockResolvedValue({ id: 'widget-123', title: 'My chart', code: 'privateCode()', state: { private: true } })
  mocks.identity.mockResolvedValue({ title: 'My chart', pwa: null, iconUrl: null })
  mocks.thumb.mockResolvedValue({ data: null, error: null })
  const query: Record<string, unknown> = {}
  for (const k of ['select', 'eq']) query[k] = vi.fn(() => query)
  query.maybeSingle = mocks.thumb
  mocks.db.from = vi.fn(() => query)
})
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ'

describe('widget app authorization', () => {
  it('rejects an invalid browser session before reading any documents', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Expired') })
    const ev = event()
    await expect(readWidgetApp(ev, 'widget-123')).rejects.toMatchObject({ statusCode: 401 })
    expect(mocks.read).not.toHaveBeenCalled()
    expect(ev.node.res.getHeader('cache-control')).toBe('private, no-store')
  })

  it('distinguishes an auth outage from an expired session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: { status: 503 } })
    await expect(readWidgetApp(event(), 'widget-123')).rejects.toMatchObject({ statusCode: 503 })
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('reads through the session client and uses only the verified account id', async () => {
    await readWidgetApp(event(), 'widget-123')
    expect(mocks.getUser).toHaveBeenCalledOnce()
    expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ auth: expect.anything() }), 'owner-123', 'widget-123')
  })

  it('does not turn inaccessible or deleted widgets into a public app', async () => {
    mocks.read.mockResolvedValue(null)
    await expect(readWidgetApp(event(), 'widget-123')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('hands back a manifest link for the verified account', async () => {
    const payload = await readWidgetApp(event(), 'widget-123')
    expect(payload.manifestUrl).toMatch(/^\/widget-app\/widget-123\/manifest\.webmanifest\?u=owner-123&sig=[\w-]+$/)
  })

  it('still runs the widget when signing is not configured, just without install', async () => {
    vi.stubEnv('NUXT_SECRETS_KEY', '')
    const payload = await readWidgetApp(event(), 'widget-123')
    expect(payload.manifestUrl).toBeNull()
    expect(payload.code).toBe('privateCode()')
  })
})

describe('signed manifest', () => {
  async function signedUrl(userId = 'owner-123', widgetId = 'widget-123') {
    return (await widgetAppManifestUrl(event(), userId, widgetId))!
  }

  it('needs no session: a valid signature is the whole authorization', async () => {
    const ev = event(await signedUrl())
    const manifest = await manifestHandler(ev)
    expect(mocks.getUser).not.toHaveBeenCalled()
    expect(mocks.identity).toHaveBeenCalledWith(undefined, 'owner-123', 'widget-123')
    expect(ev.node.res.getHeader('content-type')).toBe('application/manifest+json')
    expect(manifest).toMatchObject({ name: 'My chart', id: '/widget-app/widget-123/' })
  })

  it.each([
    ['no signature', '/widget-app/widget-123/manifest.webmanifest?u=owner-123'],
    ['a made-up signature', '/widget-app/widget-123/manifest.webmanifest?u=owner-123&sig=AAAA'],
  ])('refuses %s without reading anything', async (_label, url) => {
    await expect(manifestHandler(event(url))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.identity).not.toHaveBeenCalled()
  })

  it('binds the signature to the account and to the widget', async () => {
    const forOther = await signedUrl('someone-else')
    await expect(manifestHandler(event(forOther.replace('someone-else', 'owner-123')))).rejects.toMatchObject({ statusCode: 403 })
    const forOtherWidget = await signedUrl('owner-123', 'widget-999')
    await expect(manifestHandler(event(forOtherWidget))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.identity).not.toHaveBeenCalled()
  })

  it('cannot be replayed from another signing purpose', async () => {
    const { hmacWithSecretsKey } = await import('~~/server/utils/secretBox')
    const sig = await hmacWithSecretsKey('some-other-feature', 'owner-123|widget-123')
    await expect(manifestHandler(event(`/widget-app/widget-123/manifest.webmanifest?u=owner-123&sig=${sig}`))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('fails closed when signing is not configured', async () => {
    const url = await signedUrl()
    vi.stubEnv('NUXT_SECRETS_KEY', '')
    await expect(manifestHandler(event(url))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('answers 404 for a widget that is gone', async () => {
    mocks.identity.mockResolvedValue(null)
    await expect(manifestHandler(event(await signedUrl()))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('carries a launch ticket through to start_url', async () => {
    const launch = 'b'.repeat(43)
    const manifest = await manifestHandler(event(`${await signedUrl()}&launch=${launch}`))
    expect(manifest.start_url).toBe(`/widget-app/widget-123/?launch=${launch}`)
  })
})
describe('widget app Home Screen icon', () => {
  const signedIcon = async (userId = 'owner-123') => {
    const manifestUrl = (await widgetAppManifestUrl(event(), userId, 'widget-123'))!
    return `/widget-app/widget-123/icon${manifestUrl.slice(manifestUrl.indexOf('?'))}`
  }

  it('redirects to the icon the owner chose without reading the thumbnail', async () => {
    mocks.identity.mockResolvedValue({ title: 'My chart', pwa: null, iconUrl: 'https://cdn.example/icon.png' })
    const ev = event('/widget-app/widget-123/icon')
    await iconHandler(ev)
    expect(ev.node.res.statusCode).toBe(302)
    expect(ev.node.res.getHeader('location')).toBe('https://cdn.example/icon.png')
    expect(mocks.thumb).not.toHaveBeenCalled()
  })

  it('prefers the icons drawn for the app', async () => {
    const pwa = { name: 'My chart', shortName: 'My chart', accent: '#0D9488', installedAt: 1, updatedAt: 2, icons: { any192: 'https://cdn.example/a192.png', any512: 'https://cdn.example/a512.png', maskable512: 'https://cdn.example/m512.png', apple180: 'https://cdn.example/i180.png' } }
    mocks.identity.mockResolvedValue({ title: 'My chart', pwa, iconUrl: 'https://cdn.example/icon.png' })
    const ev = event('/widget-app/widget-123/icon')
    await iconHandler(ev)
    expect(ev.node.res.getHeader('location')).toBe('https://cdn.example/a512.png')
    expect(mocks.thumb).not.toHaveBeenCalled()
  })

  it('serves the last rendered still when no icon was chosen, privately, from a head-only read', async () => {
    mocks.thumb.mockResolvedValue({ data: { data: { dataUrl: JPEG }, deleted: false }, error: null })
    const ev = event('/widget-app/widget-123/icon')
    const body = await iconHandler(ev) as Uint8Array
    expect(ev.node.res.getHeader('content-type')).toBe('image/jpeg')
    expect(ev.node.res.getHeader('cache-control')).toBe('private, no-store')
    expect(ev.node.res.getHeader('x-content-type-options')).toBe('nosniff')
    expect([...body.slice(0, 3)]).toEqual([0xFF, 0xD8, 0xFF])
    expect(mocks.read).not.toHaveBeenCalled()
  })

  it('falls back to the Nexow icon without a still, or with a deleted one', async () => {
    for (const row of [null, { data: { dataUrl: JPEG }, deleted: true }]) {
      mocks.thumb.mockResolvedValue({ data: row, error: null })
      const ev = event('/widget-app/widget-123/icon')
      await iconHandler(ev)
      expect(ev.node.res.getHeader('location')).toBe('/apple-touch-icon.png')
    }
  })

  it('refuses anything that is not a plausible image data URL', () => {
    for (const bad of [null, 42, 'https://evil.example/x.png', 'data:text/html;base64,PGgxPg==', 'data:image/svg+xml;base64,PHN2Zz4=', `data:image/jpeg;base64,${'A'.repeat(1_500_000)}`]) {
      expect(decodeWidgetThumbnail(bad)).toBeNull()
    }
  })

  it('asks for a session before serving any picture', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Expired') })
    await expect(iconHandler(event('/widget-app/widget-123/icon'))).rejects.toMatchObject({ statusCode: 401 })
    expect(mocks.identity).not.toHaveBeenCalled()
    expect(mocks.thumb).not.toHaveBeenCalled()
  })

  it('serves the manifest its icon on the manifest signature, with no session', async () => {
    mocks.service.mockReturnValue(mocks.db)
    mocks.thumb.mockResolvedValue({ data: { data: { dataUrl: JPEG }, deleted: false }, error: null })
    const ev = event(await signedIcon())
    const body = await iconHandler(ev) as Uint8Array
    expect(mocks.getUser).not.toHaveBeenCalled()
    expect(mocks.identity).toHaveBeenCalledWith(mocks.db, 'owner-123', 'widget-123')
    expect([...body.slice(0, 3)]).toEqual([0xFF, 0xD8, 0xFF])
  })

  it('refuses a signature made for another account, and reads nothing', async () => {
    const url = (await signedIcon('someone-else')).replace('someone-else', 'owner-123')
    await expect(iconHandler(event(url))).rejects.toMatchObject({ statusCode: 403 })
    await expect(iconHandler(event('/widget-app/widget-123/icon?u=owner-123&sig=AAAA'))).rejects.toMatchObject({ statusCode: 403 })
    expect(mocks.identity).not.toHaveBeenCalled()
  })

  it('links the manifest to that icon until icons are drawn, and to the phone icon when there is one', async () => {
    const manifestUrl = (await widgetAppManifestUrl(event(), 'owner-123', 'widget-123'))!
    const manifest = await manifestHandler(event(manifestUrl))
    expect(manifest.icons.map(i => i.src)).toEqual([await signedIcon(), '/pwa-192x192.png', '/pwa-512x512.png'])
    mocks.identity.mockResolvedValue({ title: 'My chart', pwa: null, iconUrl: 'https://cdn.example/icon.png' })
    expect((await manifestHandler(event(manifestUrl))).icons[0]!.src).toBe('https://cdn.example/icon.png')
    expect(mocks.thumb).not.toHaveBeenCalled()
  })
})
describe('widget app worker', () => {
  /** The worker script, run in a sandbox with fake caches and network. */
  async function worker(network: (input: unknown, init?: unknown) => Promise<Response>) {
    const script = await workerHandler(event())
    const listeners: Record<string, (event: unknown) => void> = {}
    const store = new Map<string, Response>()
    const keyOf = (input: unknown) => (typeof input === 'string' ? input : (input as { url: string }).url)
    const cache = {
      match: async (input: unknown) => store.get(keyOf(input))?.clone(),
      put: async (input: unknown, response: Response) => { store.set(keyOf(input), response) },
      keys: async () => [...store.keys()].map((url) => ({ url: url.startsWith('http') ? url : `https://apps.nexow.ai${url}` })),
      delete: async (input: unknown) => store.delete(keyOf(input))
    }
    const fetch = vi.fn(network)
    runInNewContext(script, {
      self: { addEventListener: (key: string, listener: (event: unknown) => void) => { listeners[key] = listener }, location: { origin: 'https://apps.nexow.ai' }, skipWaiting: vi.fn(), clients: { claim: vi.fn() } },
      caches: { open: async () => cache },
      URL, Response, fetch, Math
    })
    const dispatch = async (request: { mode?: string; url: string; method?: string }) => {
      const respondWith = vi.fn()
      const waits: Promise<unknown>[] = []
      listeners.fetch!({ request: { method: 'GET', mode: 'cors', ...request }, respondWith, waitUntil: (p: Promise<unknown>) => waits.push(p) })
      const response = respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined
      const settled = response ? await response : undefined
      await Promise.all(waits)
      return { handled: !!respondWith.mock.calls.length, response: settled }
    }
    return { dispatch, store, fetch, listeners }
  }
  const html = (body = '<html>shell</html>') => new Response(body, { headers: { 'content-type': 'text/html' } })

  it('allows the scope it registers for', async () => {
    const ev = event()
    await workerHandler(ev)
    expect(ev.node.res.getHeader('service-worker-allowed')).toBe('/widget-app/widget-123/')
  })

  it('never touches API requests, so no widget data or token reaches a cache', async () => {
    const { dispatch, store } = await worker(async () => new Response('{}'))
    const result = await dispatch({ url: 'https://apps.nexow.ai/api/widget-app/widget-123' })
    expect(result.handled).toBe(false)
    expect(store.size).toBe(0)
  })

  it('ignores navigations to another app on the same host', async () => {
    const { dispatch } = await worker(async () => html())
    expect((await dispatch({ mode: 'navigate', url: 'https://apps.nexow.ai/widget-app/widget-456/' })).handled).toBe(false)
  })

  it('opens from the cached shell, then refreshes it in the background', async () => {
    const { dispatch, store, fetch } = await worker(async () => html('<html>new</html>'))
    store.set('/widget-app/__shell', html('<html>old</html>'))
    const { response } = await dispatch({ mode: 'navigate', url: 'https://apps.nexow.ai/widget-app/widget-123/' })
    expect(await response!.text()).toBe('<html>old</html>')
    expect(fetch).toHaveBeenCalledOnce()
    expect(await store.get('/widget-app/__shell')!.clone().text()).toBe('<html>new</html>')
  })

  it('opens offline from the cached shell', async () => {
    const { dispatch, store } = await worker(async () => { throw new Error('offline') })
    store.set('/widget-app/__shell', html('<html>old</html>'))
    const { response } = await dispatch({ mode: 'navigate', url: 'https://apps.nexow.ai/widget-app/widget-123/' })
    expect(response!.status).toBe(200)
  })

  it('gives an honest page when offline before anything was cached', async () => {
    const { dispatch } = await worker(async () => { throw new Error('offline') })
    const { response } = await dispatch({ mode: 'navigate', url: 'https://apps.nexow.ai/widget-app/widget-123/' })
    expect(response!.status).toBe(503)
    expect(response!.headers.get('cache-control')).toBe('no-store')
  })

  it('never caches a redirect or an error page as the shell', async () => {
    const { dispatch, store } = await worker(async () => new Response('nope', { status: 500, headers: { 'content-type': 'text/html' } }))
    await dispatch({ mode: 'navigate', url: 'https://apps.nexow.ai/widget-app/widget-123/' })
    expect(store.has('/widget-app/__shell')).toBe(false)
  })

  it('serves build files from cache, because they are content-hashed', async () => {
    const { dispatch, fetch } = await worker(async () => new Response('js'))
    const url = 'https://apps.nexow.ai/_nuxt/entry.abc.js'
    await dispatch({ url })
    await dispatch({ url })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('does not cache the file that says which build is current', async () => {
    const { dispatch, store } = await worker(async () => new Response('{}'))
    expect((await dispatch({ url: 'https://apps.nexow.ai/_nuxt/builds/latest.json' })).handled).toBe(false)
    expect(store.size).toBe(0)
  })

  it('stays out of the way of other origins and of writes', async () => {
    const { dispatch } = await worker(async () => new Response('x'))
    expect((await dispatch({ url: 'https://cdn.example/_nuxt/a.js' })).handled).toBe(false)
    expect((await dispatch({ url: 'https://apps.nexow.ai/_nuxt/a.js', method: 'POST' })).handled).toBe(false)
  })
})

describe('foreground version check', () => {
  it('reports the live version without reading any code', async () => {
    const { readWidgetAppVersion } = await import('~~/server/utils/widgetApp')
    const select = vi.fn(() => chain)
    const chain = {
      select,
      eq: () => chain,
      maybeSingle: async () => ({ data: { data: { activeVersionId: 'v7', code: 'privateCode()' }, deleted: false }, error: null })
    }
    Object.assign(mocks.db, { from: () => chain })
    const answer = await readWidgetAppVersion(event(), 'widget-123')
    expect(answer).toEqual({ versionId: 'v7' })
    Object.assign(mocks.db, { from: undefined })
  })
})
