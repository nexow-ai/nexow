// The Data tab's model: an app deployment's collections, read straight from
// widget_app_rows through PostgREST (RLS decides what the viewer may see — the deployer
// everything, a member what the manifest marks `members`, anyone what it marks `public`).
//
// Reads are plain selects with server paging, one equality filter (`data @> {k: v}`) and
// one sort; writes go through POST /api/widgets/apps/data, the thin wrapper over the
// backend's own `_wa` row ops, so the Data tab can never write a row the backend could
// not have. Live: widget_app_rows is deliberately not in the realtime publication, so the
// host pings a reserved private channel after every backend write (pingRowsChanged) and
// this refetches, with 200 ms coalescing. The ping carries nothing; the select is the
// truth. RLS decides who may join, and `live` says only what the socket really managed.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'
import { useWidgetAppChannels, type WidgetAppChannelHandle } from '~/composables/widgets/useWidgetAppChannels'
import { ROWS_PING_CHANNEL, type AppManifest, type FieldType } from '~/widgets/apps/manifest'
import { rowsToCsv } from '~/widgets/apps/csv'

// widget_app_* tables are not in the generated Database types yet (0166 lands with the
// routes), so this client is deliberately untyped at the table level.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseClient = SupabaseClient<any, 'public', any>

export const DATA_PAGE_SIZE = 50
/** Past the server's one-ping-per-second throttle (ROWS_PING_WINDOW_MS), so the writes
 *  that landed after the last ping of a burst are still read. */
const LIVE_TAIL_REFETCH_MS = 1200
/** Export reads in pages of this; the hard cap keeps a runaway collection from
 *  freezing the tab (and matches the server RPC's own limit order of magnitude). */
const EXPORT_PAGE = 1000
const EXPORT_MAX_ROWS = 10_000

export interface AppCollectionView {
  name: string
  read: string
  schema: Record<string, FieldType>
}

export interface AppDataRow {
  id: string
  data: Record<string, unknown>
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface AppDataSort {
  field: string
  dir: 'asc' | 'desc'
}

export interface AppDataFilter {
  field: string
  value: string
}

export interface AppDataQuery {
  collection: string
  where?: AppDataFilter | null
  sort?: AppDataSort | null
  page?: number
  pageSize?: number
}

/** Bookkeeping columns a sort may name directly (everything else is a `data` field). */
export const ROW_COLUMNS = ['id', 'created_at', 'updated_at', 'created_by'] as const

/** Collections the UI shows: `_`-prefixed names are the backend's private bookkeeping. */
export function visibleCollections(manifest: AppManifest | null): AppCollectionView[] {
  if (!manifest?.collections) return []
  return Object.entries(manifest.collections)
    .filter(([name]) => !name.startsWith('_'))
    .map(([name, spec]) => ({ name, read: spec.read, schema: spec.schema ?? {} }))
}

/** The equality value as the schema types it, so `"42"` matches a number field. */
export function coerceFilterValue(raw: string, type: FieldType | undefined): unknown {
  const text = raw.trim()
  if (type === 'number') {
    const n = Number(text)
    return Number.isFinite(n) ? n : text
  }
  if (type === 'boolean') {
    if (text === 'true') return true
    if (text === 'false') return false
    return text
  }
  if (type === 'json') {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  return raw
}

function orderColumn(field: string): string {
  return (ROW_COLUMNS as readonly string[]).includes(field) ? field : `data->>${field}`
}

export function useWidgetAppData(
  deploymentId: () => string | null,
  manifest: () => AppManifest | null,
  lineageId: () => string | undefined
) {
  const supabase = useSupabaseClient() as unknown as LooseClient
  const channels = useWidgetAppChannels()

  const collections = computed(() => visibleCollections(manifest()))
  const counts = ref<Record<string, number>>({})
  const rows = ref<AppDataRow[]>([])
  const total = ref(0)
  const loading = ref(false)
  const error = ref<string | null>(null)
  /** The channel is joined: edits by the backend show up without a refresh. */
  const live = ref(false)
  /** Bumped on every live invalidation, so a table can flash "updated". */
  const liveRev = ref(0)

  let lastQuery: AppDataQuery | null = null
  let seq = 0

  function base(collection: string) {
    const id = deploymentId()
    return supabase
      .from('widget_app_rows')
      .select('id, data, created_by, created_at, updated_at', { count: 'exact' })
      .eq('deployment_id', id)
      .eq('collection', collection)
      .eq('deleted', false)
  }

  function applyWhere(q: ReturnType<typeof base>, collection: string, where: AppDataFilter | null | undefined) {
    if (!where || !where.field) return q
    const schema = collections.value.find((c) => c.name === collection)?.schema ?? {}
    if ((ROW_COLUMNS as readonly string[]).includes(where.field)) return q.eq(where.field, where.value)
    return q.contains('data', { [where.field]: coerceFilterValue(where.value, schema[where.field]) })
  }

  async function query(q: AppDataQuery): Promise<{ rows: AppDataRow[]; total: number }> {
    const id = deploymentId()
    lastQuery = q
    if (!id) {
      rows.value = []
      total.value = 0
      return { rows: [], total: 0 }
    }
    const gen = ++seq
    loading.value = true
    const page = Math.max(0, q.page ?? 0)
    const size = Math.max(1, q.pageSize ?? DATA_PAGE_SIZE)
    const sort = q.sort ?? { field: 'updated_at', dir: 'desc' }
    try {
      const req = applyWhere(base(q.collection), q.collection, q.where)
        .order(orderColumn(sort.field), { ascending: sort.dir === 'asc' })
        .range(page * size, page * size + size - 1)
      const { data, error: err, count } = await req
      if (gen !== seq) return { rows: rows.value, total: total.value }
      if (err) {
        error.value = err.message
        return { rows: rows.value, total: total.value }
      }
      error.value = null
      rows.value = (data ?? []) as AppDataRow[]
      total.value = count ?? rows.value.length
      return { rows: rows.value, total: total.value }
    } catch (e) {
      // supabase-js answers most failures as `{ error }`, but a dropped connection or an
      // aborted fetch can still throw — and a throw here used to leave a blank table with
      // nothing on screen saying why.
      if (gen === seq) error.value = (e as Error)?.message ?? String(e)
      return { rows: rows.value, total: total.value }
    } finally {
      if (gen === seq) loading.value = false
    }
  }

  /** A collection's live row count, or null when it could not be read (no deployment
   *  yet, or the read failed) — "unknown" must not render as "0 rows". */
  async function count(collection: string): Promise<number | null> {
    const id = deploymentId()
    if (!id) return null
    try {
      const { count: n, error: err } = await supabase
        .from('widget_app_rows')
        .select('id', { count: 'exact', head: true })
        .eq('deployment_id', id)
        .eq('collection', collection)
        .eq('deleted', false)
      if (err) return null
      return n ?? 0
    } catch {
      return null
    }
  }

  async function loadCounts(): Promise<void> {
    const names = collections.value.map((c) => c.name)
    const out = await Promise.all(names.map(async (name) => [name, await count(name)] as const))
    counts.value = Object.fromEntries(out.filter((entry): entry is readonly [string, number] => entry[1] !== null))
  }

  async function write(body: Record<string, unknown>): Promise<boolean> {
    const lineage = lineageId()
    if (!lineage) return false
    try {
      const out = await $fetch<{ ok?: boolean; error?: string }>('/api/widgets/apps/data', {
        method: 'POST',
        body: { lineageId: lineage, ...body }
      })
      if (out && out.ok === false) {
        error.value = out.error ?? 'Write failed'
        return false
      }
      error.value = null
      return true
    } catch (e) {
      const data = (e as { data?: { error?: string; message?: string } }).data
      error.value = data?.error ?? data?.message ?? (e as Error)?.message ?? String(e)
      return false
    }
  }

  async function updateRow(collection: string, id: string, data: Record<string, unknown>): Promise<boolean> {
    const ok = await write({ op: 'put', collection, id, data })
    if (ok) {
      rows.value = rows.value.map((r) => (r.id === id ? { ...r, data, updated_at: new Date().toISOString() } : r))
      void refetch()
    }
    return ok
  }

  async function deleteRow(collection: string, id: string): Promise<boolean> {
    const ok = await write({ op: 'delete', collection, id })
    if (ok) {
      rows.value = rows.value.filter((r) => r.id !== id)
      total.value = Math.max(0, total.value - 1)
      void refetch()
    }
    return ok
  }

  /** Every row of a collection (same filter/sort as the table), as a CSV string. */
  async function exportCsv(collection: string, opts: { where?: AppDataFilter | null; sort?: AppDataSort | null } = {}): Promise<string> {
    const id = deploymentId()
    if (!id) return ''
    const sort = opts.sort ?? { field: 'updated_at', dir: 'desc' }
    const all: AppDataRow[] = []
    for (let page = 0; all.length < EXPORT_MAX_ROWS; page++) {
      const { data, error: err } = await applyWhere(base(collection), collection, opts.where)
        .order(orderColumn(sort.field), { ascending: sort.dir === 'asc' })
        .range(page * EXPORT_PAGE, page * EXPORT_PAGE + EXPORT_PAGE - 1)
      if (err) {
        error.value = err.message
        break
      }
      const batch = (data ?? []) as AppDataRow[]
      all.push(...batch)
      if (batch.length < EXPORT_PAGE) break
    }
    const columns = ['id', 'created_by', 'created_at', 'updated_at']
    const flat = all.map((r) => ({ id: r.id, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at, ...r.data }))
    const dataCols = new Set<string>()
    for (const r of all) for (const k of Object.keys(r.data ?? {})) dataCols.add(k)
    return rowsToCsv(flat, [...columns, ...dataCols])
  }

  async function refetch(): Promise<void> {
    if (lastQuery) await query(lastQuery)
    void loadCounts()
  }

  // ---- live invalidation -----------------------------------------------------
  let handle: WidgetAppChannelHandle | null = null
  let channelId: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let tailTimer: ReturnType<typeof setTimeout> | null = null

  function reread(): void {
    liveRev.value++
    void refetch()
  }

  function invalidate(): void {
    if (tailTimer) clearTimeout(tailTimer)
    tailTimer = setTimeout(() => {
      tailTimer = null
      reread()
    }, LIVE_TAIL_REFETCH_MS)
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      reread()
    }, 200)
  }

  function start(): void {
    const id = deploymentId()
    if (!id) return
    if (handle && channelId === id) return
    stop()
    channelId = id
    handle = channels.acquire(id, ROWS_PING_CHANNEL, {
      onEvent: invalidate,
      onJoined: (joined) => {
        if (channelId === id) live.value = joined
      }
    })
  }

  function stop(): void {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (tailTimer) {
      clearTimeout(tailTimer)
      tailTimer = null
    }
    handle?.release()
    handle = null
    channelId = null
    live.value = false
  }

  if (getCurrentInstance()) {
    onMounted(start)
    onBeforeUnmount(stop)
    watch(deploymentId, (id, prev) => {
      if (id !== prev) start()
    })
  }

  return {
    collections,
    counts,
    rows,
    total,
    loading,
    error,
    live,
    liveRev,
    query,
    count,
    loadCounts,
    updateRow,
    deleteRow,
    exportCsv,
    refetch,
    start,
    stop
  }
}

export type UseWidgetAppData = ReturnType<typeof useWidgetAppData>
