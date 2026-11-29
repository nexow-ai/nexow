// One entry in a user's Account → Notices history, written from the server.
//
// The notice row is the delivery: a `notice` user_doc with a server origin, so every
// device's replicator pulls it and the Notices panel shows it whether or not the app was
// open (the same way the build sweep writes its docs).

import type { H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { buildNoticeEvent, type NoticeEvent, type NoticeInput } from '~/account/noticeEvent'
import { pushToUser } from './pushSender'

export async function writeNotice(
  db: SupabaseClient<Database>,
  userId: string,
  input: NoticeInput,
  origin: string
): Promise<NoticeEvent> {
  const row = buildNoticeEvent(input, crypto.randomUUID(), Date.now())
  const { error } = await db.from('user_docs').upsert(
    {
      user_id: userId,
      collection: 'notice',
      doc_id: row.id,
      data: row as unknown as Json,
      deleted: false,
      origin
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new Error(`notice write failed: ${error.message}`)
  return row
}

/**
 * Tell the owner something happened while nobody may be looking: the Notices row (the
 * delivery — every device pulls it) and a best-effort push for a closed app. Never
 * throws: an announcement must not fail the run, trade or pause it reports on.
 */
export async function announceToOwner(
  db: SupabaseClient<Database>,
  userId: string,
  input: NoticeInput,
  opts: { origin: string; url?: string; tag?: string; data?: Record<string, string | number | boolean>; event?: H3Event }
): Promise<void> {
  try {
    await writeNotice(db, userId, input, opts.origin)
  } catch (err) {
    console.warn('[notices] owner notice failed', userId, err instanceof Error ? err.message : err)
  }
  await pushToUser(db, userId, {
    title: input.title,
    body: input.description || input.title,
    topic: 'alerts',
    ...(opts.tag ? { tag: opts.tag } : {}),
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.data ? { data: opts.data } : {})
  }, opts.event).catch(() => undefined)
}

/** Where a notice about a widget's backend opens: the widget itself. */
export function widgetNoticeUrl(widgetId: string | null | undefined): string {
  return widgetId ? `/?widget=${encodeURIComponent(widgetId)}` : '/'
}
