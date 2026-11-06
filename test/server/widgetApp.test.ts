// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { runInNewContext } from 'node:vm'

const mocks = vi.hoisted(() => ({ getUser: vi.fn(), read: vi.fn(), thumb: vi.fn(), db: {} as Record<string, unknown> }))
vi.mock('#supabase/server', () => ({ serverSupabaseClient: async () => ({ ...mocks.db, auth: { getUser: mocks.getUser } }) }))
vi.mock('~~/server/utils/widgetEmbed', async (original) => ({
  ...await original<typeof import('~~/server/utils/widgetEmbed')>(), readWidgetEmbed: mocks.read,
}))
import { decodeWidgetThumbnail, readWidgetApp } from '~~/server/utils/widgetApp'
import iconHandler from '~~/server/routes/widget-app/[id]/icon.get'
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
  mocks.thumb.mockResolvedValue({ data: null, error: null })
  const query: Record<string, unknown> = {}
  for (const k of ['select', 'eq']) query[k] = vi.fn(() => query)
  query.maybeSingle = mocks.thumb
  mocks.db.from = vi.fn(() => query)
})
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ'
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
describe('widget app Home Screen icon', () => {
  it('redirects to the icon the owner chose without reading the thumbnail', async () => {
    mocks.read.mockResolvedValue({ id: 'widget-123', title: 'My chart', icon: { kind: 'image', url: 'https://cdn.example/icon.png' } })
    const ev = event()
    await iconHandler(ev)
    expect(ev.node.res.statusCode).toBe(302)
    expect(ev.node.res.getHeader('location')).toBe('https://cdn.example/icon.png')
    expect(mocks.thumb).not.toHaveBeenCalled()
  })
  it('serves the last rendered still when no icon was chosen, privately', async () => {
    mocks.thumb.mockResolvedValue({ data: { data: { dataUrl: JPEG }, deleted: false }, error: null })
    const ev = event()
    const body = await iconHandler(ev) as Uint8Array
    expect(ev.node.res.getHeader('content-type')).toBe('image/jpeg')
    expect(ev.node.res.getHeader('cache-control')).toBe('private, no-store')
    expect([...body.slice(0, 3)]).toEqual([0xFF, 0xD8, 0xFF])
    expect(await manifestHandler(event())).toMatchObject({ icons: [{ src: '/widget-app/widget-123/icon', type: 'image/jpeg' }] })
  })
  it('falls back to the Nexow icon without a still, or with a deleted one', async () => {
    for (const row of [null, { data: { dataUrl: JPEG }, deleted: true }]) {
      mocks.thumb.mockResolvedValue({ data: row, error: null })
      const ev = event()
      await iconHandler(ev)
      expect(ev.node.res.getHeader('location')).toBe('/apple-touch-icon.png')
    }
    expect((await manifestHandler(event())).icons.map(i => i.src)).toEqual(['/pwa-192x192.png', '/pwa-512x512.png'])
  })
  it('refuses anything that is not a plausible image data URL', () => {
    for (const bad of [null, 42, 'https://evil.example/x.png', 'data:text/html;base64,PGgxPg==', 'data:image/svg+xml;base64,PHN2Zz4=', `data:image/jpeg;base64,${'A'.repeat(1_500_000)}`]) {
      expect(decodeWidgetThumbnail(bad)).toBeNull()
    }
  })
  it('asks for a session before serving any picture', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Expired') })
    await expect(iconHandler(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(mocks.thumb).not.toHaveBeenCalled()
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
