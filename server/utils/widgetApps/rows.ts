// The `widget_app_rows` accessors behind `ctx.db` and `ctx.state`.
//
// A collection is a bag of JSON documents keyed by id, scoped to one deployment,
// bounded by the plan's row cap. The SQL functions (migration 0166) own the hard
// parts — the cap is checked atomically inside `widget_app_rows_put`, the query DSL
// is compiled server-side in `widget_app_rows_find` — so this module is the thin,
// validated client: it shapes a row the way a backend sees it (`{ id, ...data }`),
// bounds what a query may ask for, and turns the RPC's null-on-cap into a coded
// error the backend can branch on.
//
// Point reads go straight to the table rather than through the find DSL: `id` is a
// column, not a document field, and a DSL built for document fields would have to
// special-case it.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { parseWhere, sortToSqlArg, whereToSqlArg } from '~/widgets/apps/queryDsl'
import { appRpc, appTable } from './deployments'
import { WaRefusal } from './waAuth'

/** Largest document one row may hold (JSON characters). Mirrors the 16 KB
 *  pg_column_size check inside widget_app_rows_put — refused here first so the
 *  backend reads a coded error instead of a SQL one. Rows are records, not blobs. */
export const ROW_MAX_BYTES = 16 * 1024
/** The SQL CHECK on widget_app_rows.id. */
export const ROW_ID_MAX_CHARS = 120
/** Most rows one find may return; the default when a query names no limit. */
export const FIND_MAX_LIMIT = 200
export const FIND_DEFAULT_LIMIT = 50
const WHERE_MAX_FIELDS = 16
const SORT_MAX_CHARS = 64

type Client = SupabaseClient<Database>

export type AppRowDoc = Record<string, unknown>

/** A stored row as PostgREST returns it. */
export interface AppRowRecord {
  id: string
  data: AppRowDoc
  created_at?: string
  updated_at?: string
  created_by?: string | null
}

export interface AppRowQuery {
  where: Record<string, unknown>
  sort: string | null
  limit: number
  offset: number
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** A row the way a backend sees it: the document with its id folded in. A stored
 *  document never carries its own `id` key (put strips it) so the fold is lossless. */
export function shapeAppRow(id: string, data: unknown): AppRowDoc {
  return { ...(isPlainObject(data) ? data : {}), id }
}

const RECORD_KEYS = new Set(['id', 'data', 'createdBy', 'createdAt', 'updatedAt', 'created_by', 'created_at', 'updated_at', 'collection', 'deployment_id'])

/** The RPCs return `{ id, data, createdBy, createdAt, updatedAt }` records
 *  (0166); a bare document with an id is accepted too so the route does not
 *  depend on which shape a future function version picks. */
export function normalizeAppRow(item: unknown): AppRowDoc | null {
  if (!isPlainObject(item)) return null
  if (typeof item.id === 'string' && isPlainObject(item.data) && Object.keys(item).every((k) => RECORD_KEYS.has(k))) {
    return shapeAppRow(item.id, item.data)
  }
  return typeof item.id === 'string' ? { ...item } : null
}

export function requireRowId(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > ROW_ID_MAX_CHARS) {
    throw new WaRefusal(200, `id must be a string of 1–${ROW_ID_MAX_CHARS} characters`, 'badRequest')
  }
  return value
}

/** Validate a document: a plain object whose JSON fits the row cap. */
export function requireRowDoc(value: unknown, what = 'data'): AppRowDoc {
  if (!isPlainObject(value)) throw new WaRefusal(200, `${what} must be a plain object`, 'badRequest')
  let size: number
  try {
    size = JSON.stringify(value).length
  } catch {
    throw new WaRefusal(200, `${what} is not JSON-serialisable`, 'badRequest')
  }
  if (size > ROW_MAX_BYTES) throw new WaRefusal(200, `${what} exceeds ${ROW_MAX_BYTES} bytes`, 'rowTooLarge')
  return value
}

/** Bound a find/count query and rewrite it into what the SQL DSL reads. A filter or
 *  a sort that cannot run is refused by name here: handed through as written it would
 *  compile to a predicate that quietly matches nothing. */
export function parseAppRowQuery(value: unknown): AppRowQuery {
  if (value !== undefined && value !== null && !isPlainObject(value)) {
    throw new WaRefusal(200, 'the query must be an object of { where, sort, limit, offset }', 'badRequest')
  }
  const q = isPlainObject(value) ? value : {}
  const where = parseAppRowWhere(q.where)
  let sort: string | null = null
  if (q.sort !== undefined && q.sort !== null) {
    const normalized = typeof q.sort === 'string' && q.sort.length <= SORT_MAX_CHARS ? sortToSqlArg(q.sort) : null
    if (!normalized) throw new WaRefusal(200, 'sort must be a field name, optionally prefixed with "-"', 'badRequest')
    sort = normalized
  }
  const limitRaw = Number(q.limit ?? FIND_DEFAULT_LIMIT)
  const offsetRaw = Number(q.offset ?? 0)
  const limit = Number.isFinite(limitRaw) ? Math.min(FIND_MAX_LIMIT, Math.max(1, Math.floor(limitRaw))) : FIND_DEFAULT_LIMIT
  const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0
  return { where, sort, limit, offset }
}

export function parseAppRowWhere(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {}
  if (!isPlainObject(value)) throw new WaRefusal(200, 'where must be an object of field → value', 'badRequest')
  if (Object.keys(value).length > WHERE_MAX_FIELDS) {
    throw new WaRefusal(200, `where may name at most ${WHERE_MAX_FIELDS} fields`, 'badRequest')
  }
  const parsed = parseWhere(value)
  if (!parsed.ok) throw new WaRefusal(200, parsed.error, 'badRequest')
  return whereToSqlArg(parsed.clauses)
}

function rpcFailed(what: string, error: { message: string } | null): WaRefusal {
  return new WaRefusal(200, `${what} failed: ${error?.message ?? 'unknown error'}`, 'dbError')
}

/** Point read. Null when there is no such row. */
export async function getAppRow(supabase: Client, deploymentId: string, collection: string, id: string): Promise<AppRowDoc | null> {
  const { data, error } = await appTable<AppRowRecord & { deployment_id: string; collection: string }>(supabase, 'widget_app_rows')
    .select('id, data')
    .eq('deployment_id', deploymentId)
    .eq('collection', collection)
    .eq('id', id)
    // Deletes are tombstones (the RPCs skip them); a point read must too.
    .eq('deleted', false)
    .maybeSingle()
  if (error) throw rpcFailed('db.get', error)
  if (!data) return null
  const row = data as AppRowRecord
  return shapeAppRow(row.id, row.data)
}

/**
 * Upsert one document. Throws code 'rowCap' when the deployment is at its plan's
 * row ceiling (the RPC answers null instead of writing). `data.id` is never
 * stored inside the document — the column is the id.
 */
export async function putAppRow(
  supabase: Client,
  i: { deploymentId: string; collection: string; id: string; data: AppRowDoc; createdBy: string | null; rowCap: number }
): Promise<AppRowDoc> {
  const { id: _dropped, ...document } = i.data
  const { data, error } = await appRpc(supabase, 'widget_app_rows_put', {
    p_deployment: i.deploymentId,
    p_collection: i.collection,
    p_id: i.id,
    p_data: document,
    p_created_by: i.createdBy,
    p_row_cap: i.rowCap
  })
  if (error) throw rpcFailed('db.put', error)
  if (data === null || data === undefined) {
    throw new WaRefusal(200, `row cap reached: this deployment may keep at most ${i.rowCap} rows across its collections`, 'rowCap')
  }
  return normalizeAppRow(data) ?? shapeAppRow(i.id, document)
}

export async function deleteAppRow(supabase: Client, deploymentId: string, collection: string, id: string): Promise<boolean> {
  const { data, error } = await appRpc(supabase, 'widget_app_rows_delete', {
    p_deployment: deploymentId,
    p_collection: collection,
    p_id: id
  })
  if (error) throw rpcFailed('db.delete', error)
  return data === true
}

export async function findAppRows(supabase: Client, deploymentId: string, collection: string, q: AppRowQuery): Promise<AppRowDoc[]> {
  const { data, error } = await appRpc(supabase, 'widget_app_rows_find', {
    p_deployment: deploymentId,
    p_collection: collection,
    p_where: q.where,
    p_sort: q.sort,
    p_limit: q.limit,
    p_offset: q.offset
  })
  if (error) throw rpcFailed('db.find', error)
  const items = Array.isArray(data) ? data : []
  const out: AppRowDoc[] = []
  for (const item of items) {
    const row = normalizeAppRow(item)
    if (row) out.push(row)
  }
  return out
}

export async function countAppRows(supabase: Client, deploymentId: string, collection: string, where: Record<string, unknown>): Promise<number> {
  const { data, error } = await appRpc(supabase, 'widget_app_rows_count', {
    p_deployment: deploymentId,
    p_collection: collection,
    p_where: where
  })
  if (error) throw rpcFailed('db.count', error)
  const n = Number(data)
  return Number.isFinite(n) ? n : 0
}
