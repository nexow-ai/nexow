// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { runInNewContext } from 'node:vm'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), read: vi.fn(), identity: vi.fn(), service: vi.fn(), db: {} }))
vi.mock('#supabase/server', () => ({ serverSupabaseClient: async () => ({ ...mocks.db, auth: { getUser: mocks.getUser } }) }))
vi.mock('~~/server/utils/widgetEmbed', async (original) => ({
  ...await original<typeof import('~~/server/utils/widgetEmbed')>(), readWidgetEmbed: mocks.read, readWidgetAppIdentity: mocks.identity,
}))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: mocks.service }))
import { readWidgetApp, widgetAppManifestUrl } from '~~/server/utils/widgetApp'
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
})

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
