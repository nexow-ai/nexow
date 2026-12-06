// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, createEvent, defineEventHandler } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'

const mock = vi.hoisted(() => ({ body: {} as Record<string, unknown>, client: { scope: 'bearer-rls' }, verify: vi.fn(), requestClient: vi.fn(), commit: vi.fn(), store: vi.fn(), embed: vi.fn() }))
vi.mock('h3', async original => ({ ...await original<typeof import('h3')>(), readBody: async () => mock.body }))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestClient: mock.requestClient, requestUserId: async () => 'verified-owner' }))
vi.mock('~~/server/utils/widgetEmbed', async original => ({ ...await original<typeof import('~~/server/utils/widgetEmbed')>(), userIdFromBearerToken: mock.verify, readWidgetEmbed: mock.embed }))
vi.mock('~~/server/utils/mobileWidgetPersistence', async original => ({ ...await original<typeof import('~~/server/utils/mobileWidgetPersistence')>(), commitMobileWidgetState: mock.commit, runMobileWidgetStoreMethod: mock.store }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => { throw new Error('Personal mobile endpoints must retain RLS') } }))

type Handler = (event: ReturnType<typeof createEvent>) => Promise<unknown>
let stateRoute: Handler, storeRoute: Handler, embedRoute: Handler
beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  stateRoute = (await import('~~/server/api/mobile/widgets/[id]/state.put')).default as Handler
  storeRoute = (await import('~~/server/api/mobile/widgets/[id]/store.post')).default as Handler
  embedRoute = (await import('~~/server/api/mobile/widgets/[id]/embed.get')).default as Handler
})
beforeEach(() => {
  vi.clearAllMocks()
  mock.body = {}
  mock.verify.mockResolvedValue('verified-owner')
  mock.requestClient.mockResolvedValue(mock.client)
  mock.commit.mockResolvedValue({ ok: true, revision: 'revision', operationId: 'operation-one', state: {} })
  mock.store.mockResolvedValue({ result: true, revision: 'revision', operationId: 'operation-one' })
  mock.embed.mockResolvedValue({ id: 'widget-123', code: 'render()', persistenceLoaded: true, stateRevision: null, storeRevisions: {}, state: {}, storeItems: [] })
})

function event(token: string | null = 'valid-token') {
  const request = new IncomingMessage(new Socket())
  request.url = '/api/mobile/widgets/widget-123/embed'
  request.method = 'POST'
  request.headers = token ? { authorization: 'Bearer ' + token } : {}
  const value = createEvent(request, new ServerResponse(request))
  value.context.params = { id: 'widget-123' }
  return value
}

describe('personal mobile widget HTTP ownership boundary', () => {
  it('uses the verified owner and caller RLS client, ignoring owner/widget overrides in mutation bodies', async () => {
    const expectedAbsentAt = new Date().toISOString()
    mock.body = { state: { any: ['JSON'] }, operationId: 'operation-one', expectedRevision: null, expectedAbsentAt, userId: 'victim', widgetId: 'victim-widget' }
    const request = event()
    await stateRoute(request)
    expect(mock.verify).toHaveBeenCalledWith('valid-token')
    expect(mock.requestClient).toHaveBeenCalledWith(request)
    expect(mock.commit).toHaveBeenCalledWith(mock.client, 'verified-owner', 'widget-123', { any: ['JSON'] }, { operationId: 'operation-one', expectedRevision: null, expectedAbsentAt })
    expect(request.node.res.getHeader('cache-control')).toBe('private, no-store')
  })

  it('keeps already-open legacy hosts writable with their original response shapes and verified owner', async () => {
    // Hosts loaded before this deployment omit all mutation fields. Their
    // compatibility path remains explicitly distinct from malformed modern CAS.
    mock.body = { state: { draft: 'old host' }, userId: 'victim', widgetId: 'victim-widget' }
    expect(await stateRoute(event())).toEqual({ ok: true })
    expect(mock.commit).toHaveBeenCalledWith(mock.client, 'verified-owner', 'widget-123', { draft: 'old host' }, null)
    for (const method of ['put', 'delete']) {
      mock.body = { method, key: 'task', value: 1, userId: 'victim' }
      expect(await storeRoute(event())).toEqual({ result: true })
      expect(mock.store).toHaveBeenLastCalledWith(mock.client, 'verified-owner', 'widget-123', method, 'task', 1, null)
    }
  })

  it.each([
    { operationId: undefined }, { operationId: null }, { operationId: 'operation-one' },
    { expectedRevision: undefined }, { expectedRevision: null }, { expectedAbsentAt: undefined },
    { expectedAbsentAt: new Date().toISOString() }, { operationId: '', expectedRevision: null },
    { operationId: 'operation-one', expectedRevision: 'today' }
  ])('never downgrades a partial or malformed modern mutation to legacy: %j', async metadata => {
    mock.body = { state: {}, ...metadata }
    await expect(stateRoute(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(mock.commit).not.toHaveBeenCalled()
    mock.body = { method: 'put', key: 'task', value: 1, ...metadata }
    await expect(storeRoute(event())).rejects.toMatchObject({ statusCode: 400 })
    expect(mock.store).not.toHaveBeenCalled()
  })

  it('keeps read-only store methods available with their revision metadata', async () => {
    mock.store.mockResolvedValueOnce({ result: [], storeRevisions: { task: 'server-revision' } })
    mock.body = { method: 'list' }
    expect(await storeRoute(event())).toEqual({ result: [], storeRevisions: { task: 'server-revision' } })
    expect(mock.store).toHaveBeenCalledWith(mock.client, 'verified-owner', 'widget-123', 'list', undefined, undefined, undefined)
    mock.store.mockResolvedValueOnce({ result: 1, revision: 'server-revision' })
    mock.body = { method: 'get', key: 'task' }
    expect(await storeRoute(event())).toEqual({ result: 1, revision: 'server-revision' })
    expect(mock.store).toHaveBeenLastCalledWith(mock.client, 'verified-owner', 'widget-123', 'get', 'task', undefined, undefined)
  })

  it('passes exact mutation tokens and structured conflicts without converting them to success', async () => {
    const revision = '2026-11-16T12:00:00.123456+00:00'
    mock.body = { method: 'delete', key: 'task', operationId: 'operation-delete', expectedRevision: revision }
    const failure = createError({ statusCode: 409, statusMessage: 'widget_data_conflict', data: { code: 'widget_data_conflict', operationId: 'operation-delete', document: { revision, deleted: false, value: 'newer' } } })
    mock.store.mockRejectedValueOnce(failure)
    await expect(storeRoute(event())).rejects.toBe(failure)
    expect(mock.store).toHaveBeenCalledWith(mock.client, 'verified-owner', 'widget-123', 'delete', 'task', undefined, { operationId: 'operation-delete', expectedRevision: revision })
  })

  it.each(['state', 'store', 'embed'])('rejects absent or invalid tokens before %s can read or write data', async kind => {
    const route = kind === 'state' ? stateRoute : kind === 'store' ? storeRoute : embedRoute
    await expect(route(event(null))).rejects.toMatchObject({ statusCode: 401 })
    mock.verify.mockRejectedValueOnce(createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' }))
    await expect(route(event('invalid-token'))).rejects.toMatchObject({ statusCode: 401 })
    expect(mock.requestClient).not.toHaveBeenCalled()
    expect(mock.commit).not.toHaveBeenCalled()
    expect(mock.store).not.toHaveBeenCalled()
    expect(mock.embed).not.toHaveBeenCalled()
  })

  it('does not expose a partial/default embed after the persistence read fails', async () => {
    mock.embed.mockRejectedValueOnce(createError({ statusCode: 503, statusMessage: 'Widget data temporarily unavailable' }))
    await expect(embedRoute(event())).rejects.toMatchObject({ statusCode: 503 })
    expect(mock.embed).toHaveBeenCalledWith(mock.client, 'verified-owner', 'widget-123')
  })
})
