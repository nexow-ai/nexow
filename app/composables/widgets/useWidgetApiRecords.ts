// The Data tab's model for a widget WITHOUT a backend: the records its Public API stores
// (widget_api_records), read and edited through POST /api/widgets/api/records.
//
// It mirrors useWidgetAppData's surface (collections, counts, rows, total, query,
// updateRow, deleteRow, exportCsv) so the same table and inspector render both. What
// differs: there is no schema (a records.put stores whatever its spec builds), no live
// channel (refresh re-reads), and every read goes through the server, because these rows
// are visible to the widget's owner only and the table has no read policy at all.
//
// `state` is the route's answer before any row: 'unpublished' (no API was ever published,
// so nothing can have been stored), 'forbidden' (an installed copy — the records are its
// author's), or 'ok'.

import { rowsToCsv } from '~/widgets/apps/csv'
import type { AppCollectionView, AppDataFilter, AppDataQuery, AppDataRow, AppDataSort } from '~/composables/widgets/useWidgetAppData'

export type ApiRecordsState = 'unknown' | 'unpublished' | 'forbidden' | 'ok'

interface CollectionsAnswer {
  state: Exclude<ApiRecordsState, 'unknown'>
  collections: { name: string, count: number | null }[]
}

const ROUTE = '/api/widgets/api/records'
const EXPORT_PAGE = 1000
const EXPORT_MAX_ROWS = 10_000

function messageOf(e: unknown): string {
  const err = e as { data?: { statusMessage?: string, message?: string }, statusMessage?: string, message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.statusMessage ?? err?.message ?? String(e)
}

export function useWidgetApiRecords(lineageId: () => string | undefined, declared: () => string[]) {
  const state = ref<ApiRecordsState>('unknown')
  const collections = ref<AppCollectionView[]>([])
  const counts = ref<Record<string, number>>({})
  const rows = ref<AppDataRow[]>([])
  const total = ref(0)
  /** The collections read is in flight (or has never answered). */
  const loadingCollections = ref(false)
  const loading = ref(false)
  /** The collections read failed: nothing below it is known. */
  const loadError = ref<string | null>(null)
  /** The last row read failed — the table shows it in place. */
  const error = ref<string | null>(null)

  let lastQuery: AppDataQuery | null = null
  let seq = 0

  function post<T>(body: Record<string, unknown>): Promise<T> {
    // `$fetch<unknown> … as Promise<T>` (as useDao does): Nitro types a known route's answer
    // from its handler (TypedInternalResponse), which is not `T`, whenever the generated
    // route table is small enough to stay typed.
    return $fetch<unknown>(ROUTE, { method: 'POST', body: { lineageId: lineageId(), ...body } }) as Promise<T>
  }

  async function load(): Promise<void> {
    if (!lineageId()) return
    loadingCollections.value = true
    try {
      const out = await post<CollectionsAnswer>({ op: 'collections', declared: declared() })
      state.value = out.state
      collections.value = out.collections.map((c) => ({ name: c.name, read: 'owner', schema: {} }))
      const next: Record<string, number> = {}
      for (const c of out.collections) if (c.count !== null) next[c.name] = c.count
      counts.value = next
      loadError.value = null
    } catch (e) {
      loadError.value = messageOf(e)
    } finally {
      loadingCollections.value = false
    }
  }

  async function query(q: AppDataQuery): Promise<{ rows: AppDataRow[], total: number }> {
    lastQuery = q
    if (!lineageId() || state.value !== 'ok') {
      rows.value = []
      total.value = 0
      return { rows: [], total: 0 }
    }
    const gen = ++seq
    loading.value = true
    try {
      const out = await post<{ rows: AppDataRow[], total: number }>({
        op: 'list',
        collection: q.collection,
        page: q.page ?? 0,
        pageSize: q.pageSize ?? 50,
        sort: q.sort ?? null,
        where: q.where ?? null
      })
      if (gen !== seq) return { rows: rows.value, total: total.value }
      error.value = null
      rows.value = out.rows
      total.value = out.total
      return out
    } catch (e) {
      if (gen === seq) error.value = messageOf(e)
      return { rows: rows.value, total: total.value }
    } finally {
      if (gen === seq) loading.value = false
    }
  }

  /** Re-read the counts and the current page (the table's Refresh, and after a write). */
  async function refetch(): Promise<void> {
    await load()
    if (lastQuery) await query(lastQuery)
  }

  async function updateRow(collection: string, key: string, data: Record<string, unknown>): Promise<boolean> {
    try {
      const out = await post<{ ok: boolean, error?: string }>({ op: 'put', collection, key, data })
      if (!out.ok) {
        error.value = out.error === 'full' ? 'full' : (out.error ?? 'failed')
        return false
      }
      await refetch()
      return true
    } catch (e) {
      error.value = messageOf(e)
      return false
    }
  }

  async function deleteRow(collection: string, key: string): Promise<boolean> {
    try {
      const out = await post<{ ok: boolean }>({ op: 'delete', collection, key })
      await refetch()
      return out.ok
    } catch (e) {
      error.value = messageOf(e)
      return false
    }
  }

  async function exportCsv(collection: string, opts: { where?: AppDataFilter | null, sort?: AppDataSort | null } = {}): Promise<string> {
    const all: AppDataRow[] = []
    for (let page = 0; all.length < EXPORT_MAX_ROWS; page++) {
      const out = await post<{ rows: AppDataRow[], total: number }>({
        op: 'list', collection, page, pageSize: EXPORT_PAGE, sort: opts.sort ?? null, where: opts.where ?? null
      }).catch(() => null)
      if (!out) return ''
      all.push(...out.rows)
      if (out.rows.length < EXPORT_PAGE || all.length >= out.total) break
    }
    // Same columns as the app Data tab's export: bookkeeping first, then every data field.
    const kept = all.slice(0, EXPORT_MAX_ROWS)
    const flat = kept.map((r) => ({ id: r.id, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at, ...r.data }))
    const dataCols = new Set<string>()
    for (const r of kept) for (const k of Object.keys(r.data ?? {})) dataCols.add(k)
    return rowsToCsv(flat, ['id', 'created_by', 'created_at', 'updated_at', ...dataCols])
  }

  return {
    state,
    collections,
    counts,
    rows,
    total,
    loading,
    loadingCollections,
    loadError,
    error,
    load,
    query,
    refetch,
    updateRow,
    deleteRow,
    exportCsv
  }
}

export type UseWidgetApiRecords = ReturnType<typeof useWidgetApiRecords>
