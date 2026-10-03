// The snapshot a private widget share carries (0156 widget_direct_shares), for
// the mobile app's /embed/ws/<share-id> frame.
//
// The phone runs a widget in a WebView with nothing but a Bearer token on the
// page request, so it cannot read the share through RLS from the page itself.
// This reads it with the service role and applies the table's own rule by hand:
// the row is for its sender and its recipient, and for nobody else — anyone
// else gets the same null as a share that was taken back.
//
// Only what runs leaves here: id, title, code and files. Never the prompt
// (0158 stops the share carrying it; this would not hand it out regardless).

import { createError } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { WidgetFile } from '~/widgets/files'

export interface WidgetShareEmbedPayload {
  id: string
  title: string
  code: string
  files?: WidgetFile[]
}

const SHARE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function assertSafeShareId(value: string): string {
  const id = value.trim()
  if (!SHARE_ID_RE.test(id)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid share id' })
  }
  return id
}

interface ShareEmbedRow {
  id: string
  sender_id: string
  recipient_id: string
  title: string | null
  code: string | null
  files: unknown
}

function filesOf(value: unknown): WidgetFile[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files = value.filter((f): f is WidgetFile =>
    !!f && typeof f === 'object'
    && typeof (f as WidgetFile).path === 'string'
    && typeof (f as WidgetFile).code === 'string')
  return files.length ? files : undefined
}

/** The share's runnable snapshot, or null when there is none for [userId]. */
export async function readWidgetShareEmbed(
  db: SupabaseClient,
  userId: string,
  shareId: string
): Promise<WidgetShareEmbedPayload | null> {
  const { data, error } = await db
    .from('widget_direct_shares')
    .select('id, sender_id, recipient_id, title, code, files')
    .eq('id', shareId)
    .maybeSingle()
  if (error) {
    throw createError({ statusCode: 500, statusMessage: 'Could not read the share' })
  }
  const row = data as ShareEmbedRow | null
  if (!row || (row.sender_id !== userId && row.recipient_id !== userId)) return null
  const code = row.code ?? ''
  if (!code.trim()) return null
  const files = filesOf(row.files)
  return {
    id: row.id,
    title: row.title?.trim() || 'Widget',
    code,
    ...(files ? { files } : {})
  }
}
