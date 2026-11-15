// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { WidgetDataRuntime } from '~/widgets/dataCollab/runtime'
import { stateUpdates, type DataItem, type DataSessionInfo } from '~/widgets/dataCollab/contracts'
import { dataSourceOf, validateDataSource } from '~/widgets/dataCollab/source'
const item = (key: string, value: unknown, rev = 1, kind: 'state' | 'store' = 'state'): DataItem => ({ session_id: 's', kind, key, value, rev, deleted: false, updated_at: '2026-11-15T00:00:00Z' })
const info = (items: DataItem[]): DataSessionInfo => ({ id: 's', ownerId: 'owner', widgetId: 'w', title: 'Todo', source: { code: 'export function render() {}' }, items, members: [] })
describe('private widget data revisions', () => {
  it('shares only the frontend source tree and rejects backend/private payloads at the API boundary', () => {
    const code = 'export function render() {}'
    expect(dataSourceOf({ code, files: [{ path: 'index.js', code }, { path: 'lib/tasks.js', code: 'export const tasks=[]' }, { path: 'backend/index.js', code: 'SERVER_PRIVATE' }, { path: 'app.json', code: '{"backend":true}' }, { path: 'private/keys.json', code: 'PRIVATE_CONFIG' }] })).toEqual({ code, files: [{ path: 'index.js', code }, { path: 'lib/tasks.js', code: 'export const tasks=[]' }] })
    for (const path of ['backend/index.js', 'app.json', 'APP.JSON', 'private/keys.json', '.env.json', 'lib/secrets.json', '../hidden.js']) {
      expect(() => validateDataSource({ code, files: [{ path: 'index.js', code }, { path, code: 'PRIVATE' }] })).toThrow('invalid_source')
    }
    expect(() => validateDataSource({ code, files: [{ path: 'index.js', code: 'different' }] })).toThrow('invalid_source')
    expect(() => validateDataSource({ code, ownerCredentials: 'PRIVATE' })).toThrow('invalid_source')
    const importsPrivate = "import './private/data.js'; export function render() {}"
    expect(() => dataSourceOf({ code: importsPrivate, files: [{ path: 'index.js', code: importsPrivate }, { path: 'private/data.js', code: 'export const secret=1' }] })).toThrow('unshareable_dependencies')
    expect(() => validateDataSource({ code: importsPrivate })).toThrow('invalid_source')
    expect(validateDataSource({ code, files: [{ path: 'index.js', code }] })).toEqual({ code, files: [{ path: 'index.js', code }] })
  })
  it('changes only observed state keys and retains deletion revisions', () => {
    expect(stateUpdates([item('alarm', '06:30', 2), item('filter', 'all', 8)], { alarm: '07:30', filter: 'all' })).toEqual([{ kind: 'state', key: 'alarm', value: '07:30', deleted: false, expectedRev: 2 }])
    expect(stateUpdates([item('alarm', '06:30', 2)], {})).toEqual([{ kind: 'state', key: 'alarm', value: null, deleted: true, expectedRev: 2 }])
    expect(stateUpdates([{ ...item('alarm', null, 3), deleted: true }], { alarm: '08:00' })[0]!.expectedRev).toBe(3)
  })
  it('serializes rapid alarm edits against committed revisions without touching code', async () => {
    const stored = [item('alarm', '06:30')]
    const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => {
      if (name === 'widget_data_info') return { data: info(stored), error: null }
      const change = (args!.p_updates as { value: unknown; expectedRev: number }[])[0]!
      expect(change.expectedRev).toBe(stored[0]!.rev)
      stored[0] = item('alarm', change.value, stored[0]!.rev + 1)
      return { data: [...stored], error: null }
    })
    const runtime = new WidgetDataRuntime({ rpc }, 's', () => {})
    expect(await runtime.state()).toEqual({ alarm: '06:30' })
    await Promise.all([runtime.writeState({ alarm: '07:30' }), runtime.writeState({ alarm: '08:00' })])
    expect(stored[0]).toMatchObject({ value: '08:00', rev: 3 })
    expect(rpc.mock.calls.every(([name]) => name === 'widget_data_info' || name === 'widget_data_write')).toBe(true)
  })
  it('reports conflicts and never retries a stale write as an unconditional overwrite', async () => {
    const fault = vi.fn()
    const rpc = vi.fn(async (name: string) => name === 'widget_data_info' ? { data: info([item('todos', ['one'])]), error: null } : { data: null, error: { message: 'data_conflict', code: '40001' } })
    const runtime = new WidgetDataRuntime({ rpc }, 's', fault)
    await runtime.state()
    await expect(runtime.writeState({ todos: ['one', 'mine'] })).rejects.toThrow('data_conflict')
    expect(fault).toHaveBeenCalledOnce()
    expect(rpc.mock.calls.filter(([name]) => name === 'widget_data_write')).toHaveLength(1)
  })
  it('keeps per-task keys independent and refuses queued mutations after revocation/disposal', async () => {
    const rpc = vi.fn(async (name: string, args?: Record<string, unknown>) => name === 'widget_data_info' ? { data: info([item('task:a', { done: false }, 4, 'store')]), error: null } : { data: [(args!.p_updates as object[])[0]], error: null })
    const runtime = new WidgetDataRuntime({ rpc }, 's', () => {})
    expect(await runtime.store('get', 'task:a')).toEqual({ done: false })
    runtime.dispose()
    await expect(runtime.store('put', 'task:a', { done: true })).rejects.toThrow('access_revoked')
    expect(rpc).toHaveBeenCalledOnce()
  })
})
