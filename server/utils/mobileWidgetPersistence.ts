// Personal mobile widget data uses the same user_docs rows as the web driver.
// Conditional writes prevent an offline frame from replacing newer data. The
// operation receipt lives in the row's existing origin, so a lost reply can be
// retried without a second write and no additional table is required.
import { createError } from 'h3'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { widgetChildId } from '~/sync/docTypes'
import type {
  MobileWidgetConflictData,
  MobileWidgetDocument,
  MobileWidgetMutation,
  MobileWidgetMutationAck,
  MobileWidgetStateAck,
  MobileWidgetStoreAck
} from '~/widgets/mobilePersistenceContract'
import {
  assertPlainObject,
  assertSafeStoreKey,
  readWidgetStoreRows,
  stateFromRow,
  storeItemsFromRows,
  widgetDataItemFromRow,
  widgetDocRevision,
  widgetStoreRevisions,
  type UserDocRow,
  type WidgetStoreMethod
} from './widgetEmbed'

type Db = SupabaseClient<Database>
type Collection = 'state' | 'widget-data'
const ROW_COLUMNS = 'collection, doc_id, data, deleted, updated_at, origin'
// 0162 permits tombstone collection after a minimum seven days. A null baseline
// older than that cannot distinguish absence from a collected deletion.
const ABSENCE_PROOF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const ABSENCE_PROOF_FUTURE_MARGIN_MS = 60_000

export function parseMobileWidgetMutation(input: unknown): MobileWidgetMutation {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  const operationId = value.operationId
  if (typeof operationId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(operationId)) {
    throw createError({ statusCode: 400, statusMessage: 'A stable widget operationId is required' })
  }
  const expectedRevision = value.expectedRevision
  if (expectedRevision !== null && (typeof expectedRevision !== 'string' || expectedRevision.length > 100 || !/^\d{4}-\d\d-\d\dT/.test(expectedRevision) || !Number.isFinite(Date.parse(expectedRevision)))) {
    throw createError({ statusCode: 400, statusMessage: 'expectedRevision must be a server revision or explicit null' })
  }
  const expectedAbsentAt = value.expectedAbsentAt
  if (expectedAbsentAt !== undefined && (expectedRevision !== null || typeof expectedAbsentAt !== 'string'
    || expectedAbsentAt.length > 100 || !/^\d{4}-\d\d-\d\dT/.test(expectedAbsentAt) || !Number.isFinite(Date.parse(expectedAbsentAt)))) {
    throw createError({ statusCode: 400, statusMessage: 'expectedAbsentAt must be a server snapshot time for an absent document' })
  }
  return { operationId, expectedRevision, ...(typeof expectedAbsentAt === 'string' ? { expectedAbsentAt } : {}) }
}

/** Only pre-CAS hosts omit every mutation field. A partial modern request must
 * retain strict validation rather than falling back to legacy overwrite rules. */
export function parseMobileWidgetWriteMutation(input: unknown): MobileWidgetMutation | null {
  if (input && typeof input === 'object' && !Array.isArray(input)
    && !['operationId', 'expectedRevision', 'expectedAbsentAt'].some(key => Object.hasOwn(input, key))) return null
  return parseMobileWidgetMutation(input)
}

/** An authenticated user's random widget id is not evidence they own a widget.
 *  The caller's RLS-scoped client AND a live owned head must both agree. */
export async function assertMobileWidgetOwner(db: Db, userId: string, widgetId: string): Promise<void> {
  const { data, error } = await db.from('user_docs').select('data, deleted')
    .eq('user_id', userId).eq('collection', 'widget').eq('doc_id', widgetId).maybeSingle()
  if (error) throw unavailable()
  if (!data || data.deleted || !data.data || typeof data.data !== 'object' || Array.isArray(data.data)) {
    throw createError({ statusCode: 404, statusMessage: 'Widget not found' })
  }
}

function unavailable() {
  return createError({ statusCode: 503, statusMessage: 'Widget data temporarily unavailable' })
}

async function readDocument(db: Db, userId: string, collection: Collection, docId: string): Promise<UserDocRow | null> {
  const { data, error } = await db.from('user_docs').select(ROW_COLUMNS)
    .eq('user_id', userId).eq('collection', collection).eq('doc_id', docId).maybeSingle()
  if (error) throw unavailable()
  // A malformed row must never become an apparently absent document.
  if (data) widgetDocRevision(data)
  return data
}

function documentValue(widgetId: string, collection: Collection, row: UserDocRow | null): MobileWidgetDocument {
  return {
    revision: widgetDocRevision(row),
    deleted: !row || !!row.deleted,
    observedAt: new Date().toISOString(),
    value: !row || row.deleted ? null : collection === 'state' ? stateFromRow(row) : widgetDataItemFromRow(widgetId, row)!.value
  }
}

function conflict(operationId: string, document: MobileWidgetDocument): never {
  const data: MobileWidgetConflictData = { code: 'widget_data_conflict', operationId, document }
  throw createError({ statusCode: 409, statusMessage: 'widget_data_conflict', data })
}

function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, sort(child)]))
    return v
  }
  return JSON.stringify(sort(value))
}

function jsonValue(value: unknown, limit: number): unknown {
  try {
    const encoded = JSON.stringify(value ?? null)
    if (encoded.length > limit) throw new Error('too large')
    return JSON.parse(encoded)
  } catch {
    throw createError({ statusCode: 400, statusMessage: `Widget value must be JSON data of at most ${limit} characters` })
  }
}

async function commitDocument(
  db: Db, userId: string, widgetId: string, collection: Collection, docId: string,
  value: unknown, deleted: boolean, mutation: MobileWidgetMutation
): Promise<MobileWidgetMutationAck> {
  await assertMobileWidgetOwner(db, userId, widgetId)
  const origin = `mobile-embed:${mutation.operationId}`
  const current = await readDocument(db, userId, collection, docId)
  const image = documentValue(widgetId, collection, current)
  if (current?.origin === origin) {
    // Reusing an id for different content is a conflict, never a new mutation.
    if (image.deleted !== deleted || stableJson(image.value) !== stableJson(deleted ? null : value)) conflict(mutation.operationId, image)
    return { operationId: mutation.operationId, revision: image.revision! }
  }
  if (image.revision !== mutation.expectedRevision) conflict(mutation.operationId, image)
  if (mutation.expectedRevision === null) {
    const proof = Date.parse(mutation.expectedAbsentAt ?? '')
    const now = Date.now()
    if (!Number.isFinite(proof) || now - proof >= ABSENCE_PROOF_MAX_AGE_MS || proof - now > ABSENCE_PROOF_FUTURE_MARGIN_MS) {
      conflict(mutation.operationId, image)
    }
  }

  const data = deleted ? null : collection === 'state'
    ? { widgetId, state: value }
    : { widgetId, key: assertSafeStoreKey(docId.slice(widgetId.length + 1)), value, updatedAt: Date.now() }
  const write = { data, deleted, origin }
  const query = mutation.expectedRevision === null
    ? db.from('user_docs').insert({ user_id: userId, collection, doc_id: docId, ...write } as never)
    : db.from('user_docs').update(write as never).eq('user_id', userId).eq('collection', collection).eq('doc_id', docId).eq('updated_at', mutation.expectedRevision)
  const { data: written, error } = await query.select(ROW_COLUMNS).maybeSingle()
  if (error && error.code !== '23505') throw unavailable()
  if (written && !error) return { operationId: mutation.operationId, revision: widgetDocRevision(written)! }

  // A racing insert/update may be our own retry. Re-read its receipt before
  // deciding whether the caller must preserve its journal as a conflict.
  const raced = await readDocument(db, userId, collection, docId)
  const latest = documentValue(widgetId, collection, raced)
  if (raced?.origin === origin && latest.deleted === deleted && stableJson(latest.value) === stableJson(deleted ? null : value)) {
    return { operationId: mutation.operationId, revision: latest.revision! }
  }
  return conflict(mutation.operationId, latest)
}

/** Already-open older hosts have no revision to submit. Keep their original
 * last-write-wins contract through bounded, owner-scoped CAS attempts. */
async function commitLegacyDocument(
  db: Db, userId: string, widgetId: string, collection: Collection, docId: string,
  value: unknown, deleted: boolean
): Promise<MobileWidgetMutationAck> {
  await assertMobileWidgetOwner(db, userId, widgetId)
  const operationId = `legacy-${randomUUID()}`
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await readDocument(db, userId, collection, docId)
    const expectedRevision = widgetDocRevision(row)
    const mutation = { operationId, expectedRevision, ...(expectedRevision === null ? { expectedAbsentAt: new Date().toISOString() } : {}) }
    try {
      return await commitDocument(db, userId, widgetId, collection, docId, value, deleted, mutation)
    } catch (error) {
      const fault = error as { statusCode?: number, data?: MobileWidgetConflictData }
      if (attempt === 2 || fault.statusCode !== 409 || fault.data?.code !== 'widget_data_conflict' || fault.data.operationId !== operationId) throw error
    }
  }
  throw unavailable()
}

export async function commitMobileWidgetState(
  db: Db, userId: string, widgetId: string, input: unknown, mutation: MobileWidgetMutation | null
): Promise<MobileWidgetStateAck> {
  const state = assertPlainObject(jsonValue(input, 128_000), 'Widget state must be an object')
  const ack = mutation === null
    ? await commitLegacyDocument(db, userId, widgetId, 'state', widgetId, state, false)
    : await commitDocument(db, userId, widgetId, 'state', widgetId, state, false, mutation)
  return { ok: true, state, ...ack }
}

export async function runMobileWidgetStoreMethod(
  db: Db, userId: string, widgetId: string, method: WidgetStoreMethod,
  key?: unknown, value?: unknown, mutation?: MobileWidgetMutation | null
): Promise<{ result: unknown, revision?: string | null, storeRevisions?: Record<string, string>, operationId?: string }> {
  if (method === 'list') {
    await assertMobileWidgetOwner(db, userId, widgetId)
    const rows = await readWidgetStoreRows(db, userId, widgetId)
    return { result: storeItemsFromRows(widgetId, rows), storeRevisions: widgetStoreRevisions(widgetId, rows) }
  }
  const safeKey = assertSafeStoreKey(key)
  const docId = widgetChildId(widgetId, safeKey)
  if (method === 'get') {
    await assertMobileWidgetOwner(db, userId, widgetId)
    const row = await readDocument(db, userId, 'widget-data', docId)
    return { result: widgetDataItemFromRow(widgetId, row)?.value ?? null, revision: widgetDocRevision(row) }
  }
  if (mutation === undefined) throw createError({ statusCode: 400, statusMessage: 'A versioned widget mutation is required' })
  const stored = method === 'delete' ? null : jsonValue(value, 64_000)
  const ack = mutation === null
    ? await commitLegacyDocument(db, userId, widgetId, 'widget-data', docId, stored, method === 'delete')
    : await commitDocument(db, userId, widgetId, 'widget-data', docId, stored, method === 'delete', mutation)
  const result: MobileWidgetStoreAck = { result: true, ...ack }
  return result
}
