import { createError, getRequestHeader, type H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { WidgetVersion } from '~/widgets/db'
import type { WidgetFile } from '~/widgets/files'
import { WIDGET_CHILD_SEP } from '~/sync/docTypes'

type Db = SupabaseClient<Database>

interface UserDocRow {
  collection?: string | null
  doc_id?: string | null
  data: unknown
  deleted?: boolean | null
  updated_at?: string | null
}

export interface WidgetEmbedPayload {
  id: string
  versionId: string
  title: string
  code: string
  files?: WidgetFile[]
  updatedAt?: string | null
}

export function bearerTokenFromAuthorization(value: string | null | undefined): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(value?.trim() ?? '')
  return match?.[1]?.trim() || null
}

export function requireBearerToken(event: H3Event): string {
  const token = bearerTokenFromAuthorization(getRequestHeader(event, 'authorization'))
  if (!token) {
    throw createError({ statusCode: 401, statusMessage: 'Missing mobile session token' })
  }
  return token
}

export async function userIdFromBearerToken(token: string, db: Db): Promise<string> {
  const { data, error } = await db.auth.getUser(token)
  if (error || !data.user?.id) {
    throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
  }
  return data.user.id
}

export function assertSafeWidgetId(value: string): string {
  const id = value.trim()
  if (!id || id.includes(WIDGET_CHILD_SEP) || !/^[A-Za-z0-9_-]{6,128}$/.test(id.replaceAll('-', ''))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid widget id' })
  }
  return id
}

export async function readWidgetEmbed(db: Db, userId: string, widgetId: string): Promise<WidgetEmbedPayload | null> {
  const childPrefix = `${widgetId}${WIDGET_CHILD_SEP}`
  const [head, versions] = await Promise.all([
    db
      .from('user_docs')
      .select('data, deleted, updated_at')
      .eq('user_id', userId)
      .eq('collection', 'widget')
      .eq('doc_id', widgetId)
      .maybeSingle(),
    db
      .from('user_docs')
      .select('collection, doc_id, data, deleted, updated_at')
      .eq('user_id', userId)
      .eq('collection', 'widget-version')
      .like('doc_id', `${childPrefix}%`)
  ])

  if (head.error) throw createError({ statusCode: 500, statusMessage: `Widget read failed: ${head.error.message}` })
  if (versions.error) {
    throw createError({ statusCode: 500, statusMessage: `Widget version read failed: ${versions.error.message}` })
  }

  return widgetEmbedFromDocs(widgetId, head.data, versions.data ?? [])
}

export function widgetEmbedFromDocs(
  widgetId: string,
  headRow: UserDocRow | null,
  versionRows: UserDocRow[]
): WidgetEmbedPayload | null {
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

  return {
    id: widgetId,
    versionId: version.id,
    title: titleFromHead(head, version),
    code: version.code,
    ...(version.files?.length ? { files: version.files } : {}),
    updatedAt: headRow?.updated_at ?? null
  }
}

function titleFromHead(head: Record<string, unknown> | null, version: WidgetVersion): string {
  const meta = objectValue(head?.meta)
  return stringValue(head?.title)
    ?? stringValue(meta?.title)
    ?? stringValue(meta?.name)
    ?? stringValue(version.prompt)?.slice(0, 72)
    ?? 'Widget'
}

function isWidgetVersion(value: unknown): value is WidgetVersion {
  const version = objectValue(value)
  return typeof version?.id === 'string' && typeof version.code === 'string'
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
