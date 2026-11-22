import { createError, getRequestHeader, type H3Event } from 'h3'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { WidgetDataItem, WidgetVersion } from '~/widgets/db'
import type { WidgetFile } from '~/widgets/files'
import { parseWidgetIcon, type WidgetIconSpec } from '~/widgets/widgetIcon'
import { parseWidgetPwa, type WidgetPwaIdentity } from '~/widgets/pwa/identity'
import { WIDGET_CHILD_SEP, widgetChildId } from '~/sync/docTypes'
import { gameKeyFor } from '~/widgets/scores'
import { titleFromPrompt } from '~/codegen/titleContract'
import type { MobileWidgetPersistenceSnapshot } from '~/widgets/mobilePersistenceContract'

type Db = SupabaseClient<Database>

export interface UserDocRow {
  collection?: string | null
  doc_id?: string | null
  data: unknown
  deleted?: boolean | null
  updated_at?: string | null
  origin?: string | null
}

export interface WidgetEmbedPayload extends MobileWidgetPersistenceSnapshot {
  id: string
  versionId: string
  /** Server source-read revision used by native collaboration's locked CAS. */
  sourceRevision?: {
    headUpdatedAt: string | null
    activeVersionId: string | null
    versionId: string
    versionDocId: string | null
    versionUpdatedAt: string | null
  }
  title: string
  icon?: WidgetIconSpec
  /** How it presents itself once installed (~/widgets/pwa/identity). Absent until then. */
  pwa?: WidgetPwaIdentity
  /** What the widget IS, across copies (~/widgets/lineage). `ctx.room`, `ctx.usage` and
   *  `ctx.api` are keyed on it, and the embed page has no local record to resolve it from. */
  lineageId?: string
  code: string
  files?: WidgetFile[]
  state: Record<string, unknown>
  storeItems: WidgetDataItem[]
  /** Venue ids the widget's runtime has requested (the head's `venues`, recorded
   *  by the bridge — see useWidgetConnections). Absent when none were recorded. */
  venues?: string[]
  /** The ctx.scores board this widget plays on: the head's lineage id, else the
   *  widget's own id (~/widgets/scores). Read here because the embed page has no
   *  local record to resolve it from. */
  gameKey?: string
  updatedAt?: string | null
  /** When the state last changed on the server. A cached launch compares it before it may
   *  write, so stale state can't overwrite newer edits. Absent when there is no state yet. */
  stateUpdatedAt?: string | null
  /** The same, for the widget's store items: the newest row, deletions included. */
  storeUpdatedAt?: string | null
}

export type WidgetStoreMethod = 'list' | 'get' | 'put' | 'delete'

export function bearerTokenFromAuthorization(value: string | null | undefined): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(value?.trim() ?? '')
  return match?.[1]?.trim() || null
}

/**
 * Was this token minted for a CONNECTED APP (Claude and other MCP clients, through
 * Supabase's OAuth server)? Those carry a `client_id` claim a session token never
 * has. Read without verifying the signature, which is safe for this one use: the
 * answer can only ever REFUSE a request — a forged claim gains nothing — and the
 * routes that then accept a token still verify it.
 */
export function isConnectedAppToken(token: string): boolean {
  const part = token.split('.')[1]
  if (!part) return false
  try {
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    const claims = JSON.parse(json) as { client_id?: unknown }
    return typeof claims.client_id === 'string' && claims.client_id.length > 0
  } catch {
    return false
  }
}

/**
 * Connected-app tokens are accepted at /mcp only, where every tool is a reviewed,
 * bounded surface. Everywhere else a Bearer token means the Nexow mobile app, and
 * a token Claude holds must not open the vault, billing, security or device routes
 * just because they also take one.
 */
export function assertNotConnectedAppToken(token: string): void {
  if (isConnectedAppToken(token)) {
    throw createError({ statusCode: 403, statusMessage: 'Connected-app tokens can only be used with the Nexow MCP connector' })
  }
}

export function requireBearerToken(event: H3Event): string {
  const token = bearerTokenFromAuthorization(getRequestHeader(event, 'authorization'))
  if (!token) {
    throw createError({ statusCode: 401, statusMessage: 'Missing mobile session token' })
  }
  assertNotConnectedAppToken(token)
  return token
}

export async function userIdFromBearerToken(token: string): Promise<string> {
  assertNotConnectedAppToken(token)
  const { data, error } = await publicAuthClient().auth.getUser(token)
  if (error || !data.user?.id) {
    throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
  }
  return data.user.id
}

interface SupabasePublicConfig {
  public: { supabase?: { url?: string; key?: string } }
}

function publicAuthClient(): Db {
  const config = useRuntimeConfig() as unknown as SupabasePublicConfig
  const url = config.public.supabase?.url
  const key = config.public.supabase?.key
  if (!url || !key) {
    throw new Error('Missing Supabase public URL or key')
  }
  return createClient<Database>(url, key, {
    auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false }
  })
}

export function assertSafeWidgetId(value: string): string {
  const id = value.trim()
  if (!id || id.includes(WIDGET_CHILD_SEP) || !/^[A-Za-z0-9_-]{6,128}$/.test(id.replaceAll('-', ''))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid widget id' })
  }
  return id
}

export async function readWidgetEmbed(db: Db, userId: string, widgetId: string, captureSourceRevision = false): Promise<WidgetEmbedPayload | null> {
  const [head, versions, state, storeItems] = await Promise.all([
    db
      .from('user_docs')
      .select('data, deleted, updated_at')
      .eq('user_id', userId)
      .eq('collection', 'widget')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    readChildRows(db, userId, 'widget-version', widgetId, false),
    db
      .from('user_docs')
      .select('data, deleted, updated_at')
      .eq('user_id', userId)
      .eq('collection', 'state')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    readWidgetStoreRows(db, userId, widgetId)
  ])

  if (head.error) throw createError({ statusCode: 500, statusMessage: `Widget read failed: ${head.error.message}` })
  if (versions.error || !versions.safe) {
    throw createError({ statusCode: 500, statusMessage: `Widget version read failed: ${versions.error?.message ?? 'incomplete'}` })
  }
  if (state.error) throw createError({ statusCode: 500, statusMessage: `Widget state read failed: ${state.error.message}` })
  return widgetEmbedFromDocs(widgetId, head.data, versions.rows, state.data, storeItems, captureSourceRevision)
}

export function widgetEmbedFromDocs(
  widgetId: string,
  headRow: UserDocRow | null,
  versionRows: UserDocRow[],
  stateRow: UserDocRow | null = null,
  dataRows: UserDocRow[] = [],
  captureSourceRevision = false
): WidgetEmbedPayload | null {
  // A deleted widget is gone. A MISSING head is not: the head and the version docs travel as
  // separate rows, so a phone can see the versions before (or without) the head, and the web
  // client already renders from the newest version in that case. Refusing here is what showed
  // such a widget as a title only on the phone while the desktop rendered it.
  if (headRow?.deleted) return null

  const head = objectValue(headRow?.data)
  const childVersions = versionRows
    .filter((row) => !row.deleted)
    .map((row) => objectValue(row.data)?.version)
    .filter(isWidgetVersion)
    .sort((a, b) => numberValue(a.createdAt) - numberValue(b.createdAt))

  const inlineVersions = arrayValue(head?.versions).filter(isWidgetVersion)
  const versions = childVersions.length ? childVersions : inlineVersions

  if (!head && !versions.length) return null

  const activeVersionId = stringValue(head?.activeVersionId)
  const version = (activeVersionId ? versions.find((v) => v.id === activeVersionId) : undefined)
    ?? versions[versions.length - 1]
  if (!version) return null
  const versionRow = childVersions.length ? versionRows.find(row => !row.deleted && objectValue(objectValue(row.data)?.version)?.id === version.id) : null
  const venues = arrayValue(head?.venues).filter((v): v is string => typeof v === 'string' && v.length > 0)
  const lineageId = stringValue(objectValue(head?.lineage)?.id)
  const gameKey = gameKeyFor(lineageId, widgetId)
  const pwa = parseWidgetPwa(head?.pwa)
  const newestStore = dataRows.reduce<string | null>((max, row) => (row.updated_at && (!max || row.updated_at > max) ? row.updated_at : max), null)

  return {
    id: widgetId,
    versionId: version.id,
    ...(captureSourceRevision ? { sourceRevision: {
      headUpdatedAt: headRow?.updated_at ?? null,
      activeVersionId: activeVersionId ?? null,
      versionId: version.id,
      versionDocId: versionRow?.doc_id ?? null,
      versionUpdatedAt: versionRow?.updated_at ?? null
    } } : {}),
    title: pwa?.name ?? titleFromHead(head, versions[0] ?? null),
    ...(parseWidgetIcon(head?.icon) ? { icon: parseWidgetIcon(head?.icon)! } : {}),
    ...(pwa ? { pwa } : {}),
    ...(lineageId ? { lineageId } : {}),
    code: version.code,
    ...(version.files?.length ? { files: version.files } : {}),
    state: stateFromRow(stateRow),
    storeItems: storeItemsFromRows(widgetId, dataRows),
    persistenceLoaded: true,
    readAt: new Date().toISOString(),
    stateRevision: widgetDocRevision(stateRow),
    storeRevisions: widgetStoreRevisions(widgetId, dataRows),
    ...(venues.length ? { venues } : {}),
    ...(gameKey ? { gameKey } : {}),
    updatedAt: headRow?.updated_at ?? null,
    ...(stateRow?.updated_at ? { stateUpdatedAt: stateRow.updated_at } : {}),
    ...(newestStore ? { storeUpdatedAt: newestStore } : {})
  }
}

/**
 * Just what a manifest shows, from the head alone: no version code, state or store rows are
 * read, so a manifest fetch stays cheap and cannot leak them. Null when the widget is gone.
 */
export async function readWidgetAppIdentity(
  db: Db,
  userId: string,
  widgetId: string
): Promise<{ title: string; pwa: WidgetPwaIdentity | null; iconUrl: string | null } | null> {
  const { data, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'widget')
    .eq('doc_id', widgetId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Widget read failed: ${error.message}` })
  if (!data || data.deleted) return null
  const head = objectValue(data.data)
  const pwa = parseWidgetPwa(head?.pwa)
  return { title: pwa?.name ?? titleFromHead(head, null), pwa, iconUrl: parseWidgetIcon(head?.icon)?.url ?? null }
}

export async function writeWidgetState(
  db: Db,
  userId: string,
  widgetId: string,
  state: Record<string, unknown>
): Promise<void> {
  const { error } = await db.from('user_docs').upsert({
    user_id: userId,
    collection: 'state',
    doc_id: widgetId,
    data: { widgetId, state },
    deleted: false,
    origin: 'mobile-embed'
  } as never)
  if (error) throw createError({ statusCode: 500, statusMessage: `Widget state write failed: ${error.message}` })
}

export async function runWidgetStoreMethod(
  db: Db,
  userId: string,
  widgetId: string,
  method: WidgetStoreMethod,
  key?: string,
  value?: unknown
): Promise<unknown> {
  if (method === 'list') {
    return storeItemsFromRows(widgetId, await readWidgetStoreRows(db, userId, widgetId, true))
  }

  const safeKey = assertSafeStoreKey(key)
  const docId = widgetChildId(widgetId, safeKey)

  if (method === 'get') {
    const { data, error } = await db
      .from('user_docs')
      .select('collection, doc_id, data, deleted, updated_at')
      .eq('user_id', userId)
      .eq('collection', 'widget-data')
      .eq('doc_id', docId)
      .maybeSingle()
    if (error) throw createError({ statusCode: 500, statusMessage: `Widget data read failed: ${error.message}` })
    return widgetDataItemFromRow(widgetId, data)?.value ?? null
  }

  if (method === 'delete') {
    const { error } = await db.from('user_docs').upsert({
      user_id: userId,
      collection: 'widget-data',
      doc_id: docId,
      data: null,
      deleted: true,
      origin: 'mobile-embed'
    } as never)
    if (error) throw createError({ statusCode: 500, statusMessage: `Widget data delete failed: ${error.message}` })
    return true
  }

  const item: WidgetDataItem = {
    widgetId,
    key: safeKey,
    value: jsonClone(value ?? null),
    updatedAt: Date.now()
  }
  assertMaxJsonSize(item.value, 64_000, 'ctx.store.put: value too large')
  const { error } = await db.from('user_docs').upsert({
    user_id: userId,
    collection: 'widget-data',
    doc_id: docId,
    data: item,
    deleted: false,
    origin: 'mobile-embed'
  } as never)
  if (error) throw createError({ statusCode: 500, statusMessage: `Widget data write failed: ${error.message}` })
  return true
}

/** The widget's name. Without one on the head, the ORIGINAL request names it
 *  ([first] is the oldest version), shaped like a title: the active version's prompt
 *  is the latest chat message ("it still doesn't download…"), never a name. */
function titleFromHead(head: Record<string, unknown> | null, first: WidgetVersion | null): string {
  const meta = objectValue(head?.meta)
  const prompt = stringValue(first?.prompt)
  return stringValue(head?.title)
    ?? stringValue(meta?.title)
    ?? stringValue(meta?.name)
    ?? (prompt && prompt !== '(chat edit)' ? titleFromPrompt(prompt) || undefined : undefined)
    ?? 'Widget'
}

function isWidgetVersion(value: unknown): value is WidgetVersion {
  const version = objectValue(value)
  return typeof version?.id === 'string' && typeof version.code === 'string'
}

export function stateFromRow(row: UserDocRow | null): Record<string, unknown> {
  if (!row || row.deleted) return {}
  const data = objectValue(row?.data)
  const state = objectValue(data?.state)
  if (!state) throw createError({ statusCode: 503, statusMessage: 'Widget state could not be loaded safely' })
  return state
}

export function storeItemsFromRows(widgetId: string, rows: UserDocRow[]): WidgetDataItem[] {
  return rows
    .filter((row) => !row.deleted)
    .map((row) => widgetDataItemFromRow(widgetId, row))
    .filter((item): item is WidgetDataItem => !!item)
    .sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))
}

export function widgetDataItemFromRow(widgetId: string, row: UserDocRow | null): WidgetDataItem | null {
  if (!row || row.deleted) return null
  const data = objectValue(row.data)
  const key = storeRowKey(widgetId, row)
  if (!data || (data.widgetId !== undefined && data.widgetId !== widgetId)) throw createError({ statusCode: 503, statusMessage: 'Widget data could not be loaded safely' })
  return {
    widgetId,
    key,
    value: data?.value ?? null,
    updatedAt: numberValue(data?.updatedAt) || Date.parse(row.updated_at ?? '') || 0
  }
}

function keyFromWidgetDataDocId(widgetId: string, docId: string): string | null {
  const prefix = `${widgetId}${WIDGET_CHILD_SEP}`
  return docId.startsWith(prefix) ? docId.slice(prefix.length) : null
}

export function assertSafeStoreKey(value: unknown): string {
  const key = typeof value === 'string' ? value : ''
  if (!key || key.length > 200) {
    throw createError({ statusCode: 400, statusMessage: 'ctx.store: a key (string, <=200 chars) is required' })
  }
  return key
}

/** Every row of one widget in a child collection, read through the prefix
 *  index (user_docs_by_prefix): filtering `doc_id like 'id:%'` on the table
 *  walked the account's whole collection on every call.
 *
 *  PostgREST caps one response. A partial list must never become a widget's
 *  supposedly complete store, especially when the next page failed: the walk
 *  ends on a page that comes back empty, never on a short one. */
async function readChildRows(db: Db, userId: string, collection: 'widget-data' | 'widget-version', widgetId: string, liveOnly: boolean): Promise<{ rows: UserDocRow[], error: { message: string } | null, safe: boolean }> {
  const rows: UserDocRow[] = []
  let after: string | null = null
  for (;;) {
    const { data, error }: { data: UserDocRow[] | null, error: { message: string } | null } = await db.rpc('user_docs_by_prefix', {
      p_user: userId, p_collection: collection, p_prefix: widgetId + WIDGET_CHILD_SEP,
      p_after: after ?? undefined, p_limit: 1000, p_live_only: liveOnly
    })
    if (error) return { rows, error, safe: false }
    if (!Array.isArray(data)) return { rows, error: null, safe: false }
    if (!data.length) return { rows, error: null, safe: true }
    rows.push(...data)
    const next: unknown = data.at(-1)?.doc_id
    if (typeof next !== 'string' || next === after) return { rows, error: null, safe: false }
    after = next
  }
}

/** `liveOnly` leaves tombstones in the database for callers that only list
 *  items; revisions still need them, so it is off by default. */
export async function readWidgetStoreRows(db: Db, userId: string, widgetId: string, liveOnly = false): Promise<UserDocRow[]> {
  const { rows, error, safe } = await readChildRows(db, userId, 'widget-data', widgetId, liveOnly)
  if (error) throw createError({ statusCode: 503, statusMessage: 'Widget data temporarily unavailable' })
  if (!safe) throw createError({ statusCode: 503, statusMessage: 'Widget data could not be loaded safely' })
  return rows
}

/** Null is reserved for a known absent row, never a failed/malformed read. */
export function widgetDocRevision(row: UserDocRow | null): string | null {
  if (!row) return null
  const revision = row.updated_at
  if (typeof revision !== 'string' || !Number.isFinite(Date.parse(revision))) throw createError({ statusCode: 503, statusMessage: 'Widget data revision unavailable' })
  return revision
}

function storeRowKey(widgetId: string, row: UserDocRow): string {
  const key = row.doc_id ? keyFromWidgetDataDocId(widgetId, row.doc_id) : stringValue(objectValue(row.data)?.key)
  if (!key || (objectValue(row.data)?.key !== undefined && objectValue(row.data)?.key !== key)) throw createError({ statusCode: 503, statusMessage: 'Widget data key unavailable' })
  return assertSafeStoreKey(key)
}

export function widgetStoreRevisions(widgetId: string, rows: UserDocRow[]): Record<string, string> {
  return Object.fromEntries(rows.map(row => [storeRowKey(widgetId, row), widgetDocRevision(row)!]))
}

export function assertPlainObject(value: unknown, message: string): Record<string, unknown> {
  const obj = objectValue(value)
  if (!obj) throw createError({ statusCode: 400, statusMessage: message })
  assertMaxJsonSize(obj, 128_000, message)
  return obj
}

function assertMaxJsonSize(value: unknown, max: number, message: string): void {
  if ((JSON.stringify(value)?.length ?? 0) > max) {
    throw createError({ statusCode: 400, statusMessage: message })
  }
}

function jsonClone(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Value must be JSON-serializable' })
  }
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
