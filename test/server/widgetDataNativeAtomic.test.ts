// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError, defineEventHandler } from 'h3'
const state = vi.hoisted(() => ({ user: 'alice' as string | null, body: {} as Record<string, unknown>, callerRpc: vi.fn(), serverRpc: vi.fn(), readEmbed: vi.fn(), slot: vi.fn(), client: vi.fn() }))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: async () => state.user, requestClient: async (event: unknown) => { state.client(event); return { rpc: state.callerRpc } } }))
vi.mock('~~/server/utils/collabAccess', () => ({ requireCollabTier: async () => ({ userId: state.user, tier: 'supporter' }), requireCollabSessionSlot: (...args: unknown[]) => state.slot(...args) }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({ rpc: state.serverRpc }) }))
vi.mock('~~/server/utils/widgetEmbed', () => ({ readWidgetEmbed: (...args: unknown[]) => state.readEmbed(...args) }))
vi.mock('~~/server/utils/widgetApps/deployments', () => ({ appTable: () => { const table = { select: () => table, eq: () => table, maybeSingle: async () => ({ data: null, error: null }) }; return table } }))
const id = '10000000-0000-4000-8000-000000000001'
const embed = () => ({ id: 'private_widget', title: 'Tasks', code: 'export function render(){}', sourceRevision: { headUpdatedAt: '2026-11-15T12:00:00.123456Z', activeVersionId: 'v1', versionId: 'v1', versionDocId: 'private_widget:v1', versionUpdatedAt: '2026-11-15T12:00:00.234567Z' }, state: { filter: 'today' }, storeItems: [{ key: 'todo', value: { done: false } }] })
const info = () => ({ id, ownerId: 'alice', widgetId: 'private_widget', title: 'Tasks', source: { code: 'export function render(){}' }, items: [], members: [] })
const event = () => ({ context: { params: { id } }, headers: new Headers({ authorization: 'Bearer captured-native-token' }) }) as never
let create: (event: never) => Promise<unknown>, end: (event: never) => Promise<unknown>
beforeAll(async () => {
  vi.stubGlobal('defineEventHandler', defineEventHandler)
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('readBody', async () => state.body)
  create = (await import('~~/server/api/widgets/data-collab/index.post')).default as never
  end = (await import('~~/server/api/mobile/widget-data/[id]/end.post')).default as never
})
beforeEach(() => {
  state.user = 'alice'; state.body = { widgetId: 'private_widget', title: 'Tasks', profiles: ['20000000-0000-4000-8000-000000000002'] }
  state.client.mockReset(); state.slot.mockReset().mockResolvedValue(undefined)
  state.readEmbed.mockReset().mockResolvedValue(embed())
  state.serverRpc.mockReset().mockResolvedValue({ data: id, error: null })
  state.callerRpc.mockReset().mockImplementation(async (name: string) => ({ data: name === 'widget_data_authorized' ? true : name === 'widget_data_info' ? info() : { ...info(), personalApplied: false, backupWidgetId: 'durable-backup' }, error: null }))
})
describe('native authoritative creation and atomic closure', () => {
  it('seeds from cloud state and frontend source, pins the exact source revision and preserves server tier limits', async () => {
    expect(await create(event())).toEqual({ id })
    expect(state.readEmbed).toHaveBeenCalledWith(expect.anything(), 'alice', 'private_widget', true)
    expect(state.serverRpc).toHaveBeenCalledWith('create_widget_data_session_native', expect.objectContaining({ p_owner: 'alice', p_widget: 'private_widget', p_seat_limit: 3, p_session_limit: 1, p_source: { code: embed().code, files: [{ path: 'index.js', code: embed().code }] }, p_items: [{ kind: 'state', key: 'filter', value: 'today' }, { kind: 'store', key: 'todo', value: { done: false } }], p_revision: { ...embed().sourceRevision, source: { code: embed().code, files: null } } }))
    expect(state.callerRpc).toHaveBeenCalledWith('widget_data_authorized', undefined)
    expect(state.client.mock.calls[0]![0].headers.get('authorization')).toBe('Bearer captured-native-token')
  })
  it('keeps the existing browser source/items contract and RPC unchanged', async () => {
    state.body = { ...state.body, source: { code: embed().code }, items: [] }
    await create(event())
    expect(state.readEmbed).not.toHaveBeenCalled()
    expect(state.serverRpc).toHaveBeenCalledWith('create_widget_data_session', expect.not.objectContaining({ p_revision: expect.anything() }))
  })
  it('reports an intervening source edit as retryable 409 rather than creating a stale session', async () => {
    state.serverRpc.mockResolvedValueOnce({ data: null, error: { message: 'source_conflict', code: '40001' } })
    await expect(create(event())).rejects.toMatchObject({ statusCode: 409, statusMessage: 'source_conflict' })
  })
  it('refuses an unverified caller before reading any private source or creating a session', async () => {
    state.callerRpc.mockResolvedValueOnce({ data: false, error: null })
    await expect(create(event())).rejects.toMatchObject({ statusCode: 403 })
    expect(state.readEmbed).not.toHaveBeenCalled(); expect(state.serverRpc).not.toHaveBeenCalled()
  })
  it('ends through one caller-scoped transaction with bounded backup title and the source revision', async () => {
    state.body = { backupTitle: 'x'.repeat(200) }
    expect(await end(event())).toMatchObject({ ownerId: 'alice', backupWidgetId: 'durable-backup' })
    expect(state.callerRpc).toHaveBeenCalledWith('widget_data_end_native', { p_session: id, p_source_matches: true, p_backup_title: 'x'.repeat(120), p_revision: { ...embed().sourceRevision, source: { code: embed().code, files: null } } })
    expect(state.serverRpc).not.toHaveBeenCalled()
  })
  it('preserves both code versions when the personal source has changed', async () => {
    state.readEmbed.mockResolvedValueOnce({ ...embed(), code: 'export function render(){return 2}' })
    await end(event())
    expect(state.callerRpc).toHaveBeenLastCalledWith('widget_data_end_native', expect.objectContaining({ p_source_matches: false }))
  })
  it('bounds localized backup names without splitting a Unicode character', async () => {
    state.body = { backupTitle: 'x'.repeat(119) + '🦋' + ' suffix' }
    await end(event())
    expect(state.callerRpc).toHaveBeenLastCalledWith('widget_data_end_native', expect.objectContaining({ p_backup_title: 'x'.repeat(119) + '🦋' }))
  })
  it('can recover an owner backup by retry after the share has already ended', async () => {
    state.callerRpc.mockResolvedValueOnce({ data: null, error: { message: 'access_revoked', code: '42501' } })
    expect(await end(event())).toMatchObject({ backupWidgetId: 'durable-backup' })
    expect(state.callerRpc).toHaveBeenLastCalledWith('widget_data_end_native', { p_session: id, p_source_matches: false, p_backup_title: null, p_revision: null })
  })
  it('never lets a guest end a session or read the owner personal source', async () => {
    state.callerRpc.mockResolvedValueOnce({ data: { ...info(), ownerId: 'other' }, error: null })
    await expect(end(event())).rejects.toMatchObject({ statusCode: 403 })
    expect(state.readEmbed).not.toHaveBeenCalled()
    expect(state.callerRpc).toHaveBeenCalledTimes(1)
  })
  it('requires a verified HTTP caller and surfaces transaction refusal without exposing snapshots', async () => {
    state.user = null
    await expect(end(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(state.callerRpc).not.toHaveBeenCalled()
    state.user = 'alice'
    state.callerRpc.mockImplementation(async (name: string) => name === 'widget_data_info' ? { data: info(), error: null } : { data: null, error: { message: 'owner_required', code: '42501' } })
    await expect(end(event())).rejects.toMatchObject({ statusCode: 403, statusMessage: 'access_revoked' })
  })
})
