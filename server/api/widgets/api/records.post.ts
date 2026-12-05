// POST /api/widgets/api/records { lineageId, op, … }
//
// The Data tab of a widget WITHOUT a backend: the records its Public API stores
// (widget_api_records, 0148), for the widget's author to read, fix and remove.
//
// widget_api_records has RLS on and no read policy, on purpose: a public POST endpoint
// stores whatever a stranger sent, and the one account that may see it is the widget's
// owner (widget_apis.owner_id). So this route makes that check itself and reads with the
// service role. Writes go through the RPCs the executor uses (widget_api_record_put /
// _delete), so the row quota and the "who may overwrite" rule stay in one place, and
// `created_by` keeps naming whoever wrote the row, not the owner who edited it.
//
//   collections { declared }                        → { state, collections: [{ name, count }] }
//   list        { collection, page, pageSize, sort, where } → { rows, total }
//   put         { collection, key, data }           → { ok, error? }
//   delete      { collection, key }                 → { ok }
//
// `collections` answers the states the tab draws instead of throwing them: no API was
// ever published (no row, so nothing can be stored) or this copy is someone else's
// (an installed widget keeps its author's lineage). The row ops refuse those with 404/403.

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import { serverSupabaseServiceRole } from '#supabase/server'
import { MAX_QUERY_ROWS, MAX_RECORD_BYTES, RECORD_COLLECTION_RE } from '~/widgets/apiSpec'
import { appStringField, readAppBody } from '../../../utils/widgetApps/appRoutes'
import { MAX_RECORDS_PER_WIDGET } from '../../../utils/widgetApi/execute'
import { requireUserId } from '../../../utils/requestUser'

// widget_api_* are not in the generated Database types, so the client is untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseClient = SupabaseClient<any, 'public', any>

/** Collections one answer lists: what the spec declares plus what rows turn up. */
const MAX_COLLECTIONS = 40
/** Rows sampled to find collections the current spec no longer names. */
const DISCOVERY_SAMPLE = 1000
const KEY_MAX = 128
const FILTER_VALUE_MAX = 500
/** A `data` field a sort or filter may name: interpolated into `data->>field`. */
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
/** Bookkeeping columns; `id` is the Data table's name for `key`. */
const COLUMNS: Record<string, string> = { id: 'key', key: 'key', created_at: 'created_at', updated_at: 'updated_at', created_by: 'created_by' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SELECT = 'key, data, created_by, created_at, updated_at'

type Access = 'unpublished' | 'forbidden' | 'ok'

interface RecordRow {
  key: string
  data: Record<string, unknown> | null
  created_by: string | null
  created_at: string
  updated_at: string
}

function client(event: H3Event): LooseClient {
  return serverSupabaseServiceRole(event) as unknown as LooseClient
}

async function accessTo(supabase: LooseClient, lineageId: string, userId: string): Promise<Access> {
  const { data, error } = await supabase
    .from('widget_apis')
    .select('owner_id')
    .eq('lineage_id', lineageId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not read this widget\'s API' })
  if (!data) return 'unpublished'
  return (data as { owner_id: string }).owner_id === userId ? 'ok' : 'forbidden'
}

function requireAccess(access: Access): void {
  if (access === 'unpublished') throw createError({ statusCode: 404, statusMessage: 'This widget has no published API' })
  if (access === 'forbidden') throw createError({ statusCode: 403, statusMessage: 'Only the widget\'s author can see its records' })
}

function collectionField(body: Record<string, unknown>): string {
  const name = appStringField(body, 'collection', 48)
  if (!RECORD_COLLECTION_RE.test(name)) throw createError({ statusCode: 400, statusMessage: 'That is not a collection name' })
  return name
}

function intField(raw: unknown, min: number, max: number, fallback: number): number {
  const n = typeof raw === 'number' && Number.isInteger(raw) ? raw : fallback
  return Math.min(max, Math.max(min, n))
}

/** A sort/filter field as a column PostgREST understands, or null when it is not one. */
function columnFor(field: unknown): string | null {
  if (typeof field !== 'string') return null
  if (COLUMNS[field]) return COLUMNS[field]!
  return FIELD_RE.test(field) ? `data->>${field}` : null
}

function toRow(r: RecordRow) {
  return { id: r.key, data: r.data ?? {}, created_by: r.created_by, created_at: r.created_at, updated_at: r.updated_at }
}

async function listCollections(supabase: LooseClient, lineageId: string, declared: string[]) {
  const names = new Set(declared)
  const { data: sample } = await supabase
    .from('widget_api_records')
    .select('collection')
    .eq('lineage_id', lineageId)
    .order('updated_at', { ascending: false })
    .limit(DISCOVERY_SAMPLE)
  for (const r of (sample ?? []) as { collection: string }[]) names.add(r.collection)

  const list = [...names].slice(0, MAX_COLLECTIONS)
  // A count that fails reads as null ("unknown"), never as 0 rows.
  return Promise.all(list.map(async (name) => {
    const { count, error } = await supabase
      .from('widget_api_records')
      .select('key', { count: 'exact', head: true })
      .eq('lineage_id', lineageId)
      .eq('collection', name)
    return { name, count: error ? null : count ?? 0 }
  }))
}

async function listRows(supabase: LooseClient, lineageId: string, body: Record<string, unknown>) {
  const collection = collectionField(body)
  const pageSize = intField(body.pageSize, 1, MAX_QUERY_ROWS, 50)
  const page = intField(body.page, 0, Math.floor(MAX_RECORDS_PER_WIDGET / pageSize), 0)
  const sort = (body.sort ?? {}) as { field?: unknown, dir?: unknown }
  const orderBy = columnFor(sort.field) ?? 'updated_at'
  const where = (body.where ?? null) as { field?: unknown, value?: unknown } | null

  let query = supabase
    .from('widget_api_records')
    .select(SELECT, { count: 'exact' })
    .eq('lineage_id', lineageId)
    .eq('collection', collection)

  if (where && where.field !== undefined) {
    const column = columnFor(where.field)
    const value = typeof where.value === 'string' ? where.value.slice(0, FILTER_VALUE_MAX) : null
    if (!column || value === null) throw createError({ statusCode: 400, statusMessage: 'That filter cannot be applied' })
    // created_by is a uuid column: anything else would be a Postgres cast error, and the
    // honest answer to "rows written by <not an id>" is none.
    if (column === 'created_by' && !UUID_RE.test(value)) return { rows: [], total: 0 }
    query = query.eq(column, value)
  }

  const { data, error, count } = await query
    .order(orderBy, { ascending: sort.dir === 'asc' })
    .range(page * pageSize, page * pageSize + pageSize - 1)
  if (error) throw createError({ statusCode: 502, statusMessage: 'Those records could not be loaded' })
  const rows = ((data ?? []) as RecordRow[]).map(toRow)
  return { rows, total: count ?? rows.length }
}

async function putRow(supabase: LooseClient, lineageId: string, userId: string, body: Record<string, unknown>) {
  const collection = collectionField(body)
  const key = appStringField(body, 'key', KEY_MAX)
  const raw = body.data
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw createError({ statusCode: 400, statusMessage: 'data must be a JSON object' })
  }
  // Provenance is the server's, as in the executor: a hand edit cannot claim a writer.
  const data = { ...(raw as Record<string, unknown>) }
  delete data._key
  delete data._by
  delete data._at
  if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_RECORD_BYTES) {
    throw createError({ statusCode: 413, statusMessage: `That record is too large (${MAX_RECORD_BYTES / 1024} KB limit)` })
  }
  const { error } = await supabase.rpc('widget_api_record_put', {
    p_lineage: lineageId,
    p_collection: collection,
    p_key: key,
    p_data: data,
    p_by: userId,
    p_max_rows: MAX_RECORDS_PER_WIDGET
  })
  if (!error) return { ok: true }
  if (error.code === '53100') return { ok: false, error: 'full' }
  if (error.code === '42501') throw createError({ statusCode: 403, statusMessage: 'That record belongs to someone else' })
  throw createError({ statusCode: 502, statusMessage: 'That record could not be saved' })
}

async function deleteRow(supabase: LooseClient, lineageId: string, body: Record<string, unknown>) {
  const collection = collectionField(body)
  const key = appStringField(body, 'key', KEY_MAX)
  const { data, error } = await supabase.rpc('widget_api_record_delete', {
    p_lineage: lineageId,
    p_collection: collection,
    p_key: key
  })
  if (error) throw createError({ statusCode: 502, statusMessage: 'That record could not be removed' })
  return { ok: data === true }
}

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to see this widget\'s data')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const op = body.op
  if (op !== 'collections' && op !== 'list' && op !== 'put' && op !== 'delete') {
    throw createError({ statusCode: 400, statusMessage: "op must be 'collections', 'list', 'put' or 'delete'" })
  }

  const supabase = client(event)
  const access = await accessTo(supabase, lineageId, userId)

  if (op === 'collections') {
    if (access !== 'ok') return { state: access, collections: [] }
    const declared = (Array.isArray(body.declared) ? body.declared : [])
      .filter((n): n is string => typeof n === 'string' && RECORD_COLLECTION_RE.test(n))
      .slice(0, MAX_COLLECTIONS)
    return { state: access, collections: await listCollections(supabase, lineageId, declared) }
  }

  requireAccess(access)
  if (op === 'list') return listRows(supabase, lineageId, body)
  if (op === 'put') return putRow(supabase, lineageId, userId, body)
  return deleteRow(supabase, lineageId, body)
})
