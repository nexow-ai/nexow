import type { WidgetFile } from '~/widgets/files'
import type { DocRow } from '~/sync/docTypes'

export interface DataSession { id: string; title: string; ownerId: string; ownerName?: string; widgetId?: string | null; status: 'owner' | 'pending' | 'active' }
export interface DataMember { id: string; name: string; avatarUrl?: string | null; status: 'pending' | 'active' | 'revoked' | 'left' }
export interface DataItem { session_id: string; kind: 'state' | 'store'; key: string; value: unknown; rev: number; deleted: boolean; updated_at: string; updated_by?: string }
export interface DataSource { code: string; files?: WidgetFile[] }
export interface DataSessionInfo { id: string; title: string; ownerId: string; widgetId: string | null; source: DataSource; items: DataItem[]; members: DataMember[] }
export interface DataEndSnapshot extends DataSessionInfo { personalApplied: boolean; personalDocs: DocRow[] }
export interface DataUpdate { kind: 'state' | 'store'; key: string; value?: unknown; deleted?: boolean; expectedRev: number }
export type DataRpcClient = { rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }
export async function dataRpc<T>(client: unknown, name: string, args?: Record<string, unknown>): Promise<T> {
  const result = await (client as DataRpcClient).rpc(name, args)
  if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code })
  return result.data as T
}
export function itemId(item: Pick<DataItem, 'kind' | 'key'>) { return item.kind + ':' + item.key }
export function stateOf(items: readonly DataItem[]): Record<string, unknown> {
  return Object.fromEntries(items.filter(i => i.kind === 'state' && !i.deleted).map(i => [i.key, i.value]))
}
export function stateUpdates(before: readonly DataItem[], state: Record<string, unknown>): DataUpdate[] {
  const old = new Map(before.filter(i => i.kind === 'state').map(i => [i.key, i]))
  const keys = new Set([...old.keys(), ...Object.keys(state)])
  const result: DataUpdate[] = []
  for (const key of keys) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid state key')
    const previous = old.get(key)
    const deleted = !Object.prototype.hasOwnProperty.call(state, key)
    if ((!previous || previous.deleted) && deleted) continue
    if (previous && previous.deleted === deleted && JSON.stringify(previous.value) === JSON.stringify(state[key])) continue
    result.push({ kind: 'state', key, value: deleted ? null : state[key], deleted, expectedRev: previous?.rev ?? 0 })
  }
  return result
}
