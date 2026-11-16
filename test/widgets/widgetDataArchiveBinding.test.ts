// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import {
  assertWidgetUsesPrivateData,
  captureWidgetDataArchiveBinding,
  publishOwnedDataSessionBindings,
  restoredOwnerDataBindings,
  validateWidgetDataArchiveRestore
} from '~/widgets/dataCollab/archiveBinding'
import type { DataSession, DataSessionInfo } from '~/widgets/dataCollab/contracts'

const CODE = 'export function render(){}'
const SESSION = '10000000-0000-4000-8000-000000000001'
const WIDGET = 'source-widget'
const files = [{ path: 'index.js', code: CODE }]
const binding = { id: SESSION, sourceWidgetId: WIDGET, ownerId: 'owner-a' }
const actor = ref<{ sub: string } | null>(null)
let sessions: DataSession[], info: DataSessionInfo
let rows: Array<{ user_id: string; collection: string; doc_id: string; data: unknown; deleted: boolean }>
let rpc: ReturnType<typeof vi.fn<(name: string, args?: Record<string, unknown>) => Promise<unknown>>>
const queries: Array<Record<string, unknown>> = []

beforeEach(() => {
  actor.value = { sub: 'owner-a' }; setStorageMode('cloud'); publishOwnedDataSessionBindings(null); queries.length = 0
  sessions = [{ id: SESSION, title: 'Shared work', ownerId: 'owner-a', widgetId: WIDGET, status: 'owner' }]
  info = { id: SESSION, title: 'Shared work', ownerId: 'owner-a', widgetId: WIDGET, source: { code: CODE }, items: [], members: [] }
  rows = [
    { user_id: 'owner-a', collection: 'widget', doc_id: WIDGET, data: { activeVersionId: 'v1' }, deleted: false },
    { user_id: 'owner-a', collection: 'widget-version', doc_id: WIDGET + ':v1', data: { version: { id: 'v1', code: CODE } }, deleted: false }
  ]
  rpc = vi.fn<(name: string, args?: Record<string, unknown>) => Promise<unknown>>(async name => ({ data: structuredClone(name === 'widget_data_sessions_list' ? sessions : info), error: null }))
  const client = {
    auth: { getSession: async () => ({ data: { session: actor.value ? { user: { id: actor.value.sub }, expires_at: Math.floor(Date.now() / 1000) + 3600 } : null }, error: null }) },
    rpc: (name: string, args?: Record<string, unknown>) => rpc(name, args),
    from() {
      const filters: Record<string, unknown> = {}
      const query = { select() { return query }, eq(key: string, value: unknown) { filters[key] = value; return query },
        maybeSingle: async () => { queries.push({ ...filters }); return { data: rows.find(row => Object.entries(filters).every(([key, value]) => row[key as keyof typeof row] === value)) ?? null, error: null } } }
      return query
    }
  }
  setSyncSession(client as never, actor)
})
afterEach(() => { actor.value = null; setStorageMode('local'); publishOwnedDataSessionBindings(null) })

describe('shared archive associations', () => {
  it('captures an owned session pointer and refuses the stale private-journal path', async () => {
    expect(await captureWidgetDataArchiveBinding(WIDGET, files)).toEqual(binding)
    await expect(assertWidgetUsesPrivateData(WIDGET)).rejects.toThrow(/shared session/)
    expect(queries.every(query => query.user_id === 'owner-a')).toBe(true)
    expect(restoredOwnerDataBindings('owner-a')).toEqual({ [WIDGET]: SESSION })
    expect(restoredOwnerDataBindings('owner-b')).toEqual({})
  })

  it('restores the original identity/binding only after current RLS ownership and source checks', async () => {
    expect(await validateWidgetDataArchiveRestore(binding, files)).toEqual({ widgetId: WIDGET })
    expect(rpc).toHaveBeenCalledWith('widget_data_info', { p_session: SESSION })
    expect(queries.map(query => query.collection)).toEqual(['widget', 'widget-version'])
    expect(restoredOwnerDataBindings('owner-a')[WIDGET]).toBe(SESSION)
  })

  it('does not infer private data after an unavailable or malformed association read', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } })
    await expect(captureWidgetDataArchiveBinding(WIDGET)).rejects.toThrow('unavailable')
    rpc.mockResolvedValueOnce({ data: null, error: null })
    await expect(captureWidgetDataArchiveBinding(WIDGET)).rejects.toThrow(/could not be verified/)
    expect(queries).toEqual([])
  })

  it('leaves a genuinely private widget and privacy-mode copy private', async () => {
    sessions = []
    expect(await captureWidgetDataArchiveBinding(WIDGET)).toBeNull()
    await expect(assertWidgetUsesPrivateData(WIDGET)).resolves.toBeUndefined()
    rpc.mockClear(); setStorageMode('local')
    expect(await captureWidgetDataArchiveBinding(WIDGET)).toBeNull()
    expect(rpc).not.toHaveBeenCalled()
    await expect(validateWidgetDataArchiveRestore(binding, files)).rejects.toThrow(/original cloud account/)
  })

  it('blocks another owner, revoked access, a missing head and changed live source without a private fork', async () => {
    await expect(validateWidgetDataArchiveRestore({ ...binding, ownerId: 'owner-b' }, files)).rejects.toThrow(/another account/)
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'access_revoked', code: '42501' } })
    await expect(validateWidgetDataArchiveRestore(binding, files)).rejects.toThrow('access_revoked')
    rows = []
    await expect(validateWidgetDataArchiveRestore(binding, files)).rejects.toThrow(/original shared widget is unavailable/)
  })

  it('checks the independent live source even when an old archive still matches the session', async () => {
    rows[1]!.data = { version: { id: 'v1', code: 'export function render(){/* edited */}' } }
    await expect(validateWidgetDataArchiveRestore(binding, files)).rejects.toThrow(/source changed/)
    expect(restoredOwnerDataBindings('owner-a')).toEqual({})
  })

  it('rejects a reply after A to B to A before publishing or restoring the binding', async () => {
    let finish!: (value: unknown) => void, started!: () => void
    const requested = new Promise<void>(resolve => { started = resolve })
    rpc.mockImplementationOnce(() => { started(); return new Promise(resolve => { finish = resolve }) })
    const pending = captureWidgetDataArchiveBinding(WIDGET, files)
    const rejected = expect(pending).rejects.toThrow(/account or storage mode changed/)
    await requested
    actor.value = { sub: 'owner-b' }; actor.value = { sub: 'owner-a' }
    finish({ data: sessions, error: null })
    await rejected
    expect(queries).toEqual([])
    expect(restoredOwnerDataBindings('owner-a')).toEqual({})
  })
})
