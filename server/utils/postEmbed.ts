// The widget a community post carries, reduced to what the mobile embed page
// needs to run it: one runnable version, its file tree, the published demo data.
//
// Reads go through an RLS-scoped client — the caller's Bearer token when the
// mobile app sends one, otherwise the request's own cookie session (or none) —
// so a restricted post resolves exactly as it does on /p/<id>: the database
// decides who may see it, never this file.
//
// The artifact at rest is already the public projection: the insert trigger
// `sanitize_post_artifact` (0065, redefined through 0146) strips prompts, spend
// and history it must not carry and keeps `files` and `demo`. Nothing here
// re-sanitizes, because a second sanitizer that lagged the SQL one is how
// multi-file widgets silently lost their helpers on the anonymous snapshot.

import { createError, getRequestHeader, type H3Event } from 'h3'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { versionFiles, type WidgetFile } from '~/widgets/files'
import { assertNotConnectedAppToken, bearerTokenFromAuthorization } from './widgetEmbed'

type Db = SupabaseClient<Database>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface PostEmbedPayload {
  /** The post id — also the key the runtime scopes state and store under. */
  id: string
  title: string
  code: string
  files?: WidgetFile[]
  /** Untrusted wire shape; the page parses it with parseWidgetDemoData. */
  demo: unknown
  lineageId: string | null
  connectors: string[]
  updatedAt?: string | null
}

interface PostRow {
  id?: string | null
  kind?: string | null
  artifact?: unknown
  updated_at?: string | null
}

export function assertSafePostId(value: string): string {
  const id = value.trim().toLowerCase()
  if (!UUID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'Invalid post id' })
  return id
}

/** Null when the post is not a widget post, or carries nothing runnable. */
export function postEmbedFromRow(row: PostRow | null): PostEmbedPayload | null {
  if (!row || row.kind !== 'widget') return null
  const artifact = objectValue(row.artifact)
  if (!artifact) return null

  const versions = arrayValue(artifact.versions).map(objectValue).filter((v): v is Record<string, unknown> => !!v)
  const activeId = stringValue(artifact.activeVersionId)
  const active = (activeId ? versions.find((v) => v.id === activeId) : undefined)
    ?? (versions.length === 1 ? versions[0] : undefined)
  const code = typeof active?.code === 'string' ? active.code : ''
  if (!code.trim()) return null

  const rawFiles = arrayValue(active?.files)
    .map(objectValue)
    .filter((f): f is Record<string, unknown> => !!f && typeof f.path === 'string' && typeof f.code === 'string')
    .map((f) => ({ path: f.path as string, code: f.code as string }))
  const files = versionFiles({ code, files: rawFiles })
  const lineage = objectValue(artifact.lineage)

  return {
    id: String(row.id ?? ''),
    title: stringValue(artifact.title) ?? 'Widget',
    code,
    ...(files.length > 1 ? { files } : {}),
    demo: artifact.demo ?? null,
    lineageId: stringValue(lineage?.id),
    connectors: arrayValue(artifact.connectors).filter((c): c is string => typeof c === 'string').slice(0, 20),
    updatedAt: row.updated_at ?? null
  }
}

/** The post as the caller may see it: RLS through their Bearer token, else
 *  through the request's cookie session (anonymous callers get public posts). */
export async function readPostEmbed(event: H3Event, postId: string): Promise<PostEmbedPayload | null> {
  const db = await scopedClient(event)
  const { data, error } = await db
    .from('profile_posts')
    .select('id, kind, artifact, updated_at')
    .eq('id', postId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Post read failed: ${error.message}` })
  return postEmbedFromRow(data)
}

interface CommentRow {
  id?: string | null
  artifact?: unknown
  updated_at?: string | null
}

/** A comment's widget (0174) in the post embed's shape: a comment's artifact is
 *  the same sanitized widget artifact a widget post carries. */
export function commentEmbedFromRow(row: CommentRow | null): PostEmbedPayload | null {
  if (!row) return null
  return postEmbedFromRow({ id: row.id, kind: 'widget', artifact: row.artifact, updated_at: row.updated_at })
}

/** The comment as the caller may see it — the comment's RLS follows its post's
 *  visibility (0078), so this answers exactly when /p/<post> would show it. */
export async function readCommentEmbed(event: H3Event, commentId: string): Promise<PostEmbedPayload | null> {
  const db = await scopedClient(event)
  const { data, error } = await db
    .from('profile_post_comments')
    .select('id, artifact, updated_at')
    .eq('id', commentId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Comment read failed: ${error.message}` })
  return commentEmbedFromRow(data)
}

interface AssetDetailRow {
  asset_id?: string | null
  kind?: string | null
  preview?: unknown
  published_at?: string | null
}

/** A store listing to TRY (/embed/try/<asset>): the public preview
 *  `marketplace_asset_detail` already serves its page — the runnable artifact of a
 *  free listing, or the locked pitch of a priced one the caller has not bought,
 *  which has no code and answers null here. Reading it counts no install and writes
 *  nothing: trying is not installing. */
export function assetTryEmbedFromRow(row: AssetDetailRow | null): PostEmbedPayload | null {
  if (!row || row.kind !== 'widget') return null
  const preview = objectValue(row.preview)
  if (!preview || preview.locked === true) return null
  return postEmbedFromRow({ id: row.asset_id, kind: 'widget', artifact: preview, updated_at: row.published_at })
}

export async function readAssetTryEmbed(event: H3Event, assetId: string): Promise<PostEmbedPayload | null> {
  const db = await scopedClient(event)
  const { data, error } = await db.rpc('marketplace_asset_detail', { p_asset_id: assetId })
  if (error) throw createError({ statusCode: 500, statusMessage: `Listing read failed: ${error.message}` })
  const row = (Array.isArray(data) ? data[0] : data) as AssetDetailRow | undefined
  return assetTryEmbedFromRow(row ?? null)
}

async function scopedClient(event: H3Event): Promise<Db> {
  const token = bearerTokenFromAuthorization(getRequestHeader(event, 'authorization'))
  if (!token) return await serverSupabaseClient<Database>(event)
  // The mobile app's session, never a connected app's (Claude's): those are for /mcp only.
  assertNotConnectedAppToken(token)

  const config = useRuntimeConfig() as unknown as { public: { supabase?: { url?: string; key?: string } } }
  const url = config.public.supabase?.url
  const key = config.public.supabase?.key
  if (!url || !key) throw new Error('Missing Supabase public URL or key')
  return createClient<Database>(url, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false }
  })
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
