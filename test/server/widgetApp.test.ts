// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { runInNewContext } from 'node:vm'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), read: vi.fn(), db: {} }))
vi.mock('#supabase/server', () => ({ serverSupabaseClient: async () => ({ ...mocks.db, auth: { getUser: mocks.getUser } }) }))
vi.mock('~~/server/utils/widgetEmbed', async (original) => ({
  ...await original<typeof import('~~/server/utils/widgetEmbed')>(), readWidgetEmbed: mocks.read,
}))
import { readWidgetApp } from '~~/server/utils/widgetApp'
import manifestHandler from '~~/server/routes/widget-app/[id]/manifest.webmanifest.get'
import workerHandler from '~~/server/routes/widget-app/[id]/sw.js.get'

function event() {
  const req = new IncomingMessage(new Socket())
  req.url = '/widget-app/widget-123/manifest.webmanifest'
  const ev = createEvent(req, new ServerResponse(req))
  ev.context.params = { id: 'widget-123' }
  return ev
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'owner-123' } }, error: null })
  mocks.read.mockResolvedValue({ id: 'widget-123', title: 'My chart', code: 'privateCode()', state: { private: true } })
})
describe('widget app authorization and private manifests', () => {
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
  it('keeps private metadata out of public caches and returns no runtime data', async () => {
    const ev = event()
    const manifest = await manifestHandler(ev)
    expect(ev.node.res.getHeader('content-type')).toBe('application/manifest+json')
    expect(ev.node.res.getHeader('cache-control')).toBe('private, no-store')
    expect(ev.node.res.getHeader('vary')).toBe('Cookie')
    expect(manifest).toMatchObject({ name: 'My chart', id: '/widget-app/widget-123/' })
    expect(JSON.stringify(manifest)).not.toMatch(/privateCode|"state"|access_token|refresh_token/)
  })
})
describe('widget app worker', () => {
  it('handles only navigations in its own scope and gives a generic offline page', async () => {
    const ev = event()
    const script = await workerHandler(ev)
    expect(ev.node.res.getHeader('service-worker-allowed')).toBe('/widget-app/widget-123/')
    const listeners: Record<string, (event: unknown) => void> = {}
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    runInNewContext(script, { self: { addEventListener: (key: string, listener: (event: unknown) => void) => { listeners[key] = listener } }, URL, Response, fetch })
    const respondWith = vi.fn()
    listeners.fetch!({ request: { mode: 'cors', url: 'https://x.nexow.ai/api/mobile/widgets/widget-123/store' }, respondWith })
    listeners.fetch!({ request: { mode: 'navigate', url: 'https://x.nexow.ai/widget-app/widget-456/' }, respondWith })
    expect(respondWith).not.toHaveBeenCalled()
    listeners.fetch!({ request: { mode: 'navigate', url: 'https://x.nexow.ai/widget-app/widget-123/' }, respondWith })
    const response = await respondWith.mock.calls[0]![0] as Response
    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toContain('offline')
    expect(script).not.toContain('caches.')
  })
})
