// POST /_wa/notify — `ctx.notify(notice)`: one entry in the deployer's Account →
// Notices history plus a best-effort push.
//
// The notice row is the delivery. It is written as a `notice` user_doc with a
// server origin, the way the build sweep writes its docs, so every device's
// replicator pulls it and the Notices panel shows it whether or not the app was
// open. Push is the extra that reaches a closed app and must never fail the call.

import { defineEventHandler } from 'h3'
import type { Json } from '~/types/database.types'
import { NOTICE_KINDS, buildNoticeEvent, type NoticeKind } from '~/account/noticeEvent'
import type { NotifyLevel } from '~/utils/notify'
import { pushToUser } from '../../utils/pushSender'
import { WaRefusal, defineWaRoute } from '../../utils/widgetApps/waAuth'

const LEVELS: ReadonlySet<string> = new Set<NotifyLevel>(['info', 'success', 'warn', 'error'])
const TAG_MAX_CHARS = 64
const URL_MAX_CHARS = 512

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Scalars only — the notice meta rides jsonb and the push `data` is a flat map. */
function scalarMeta(value: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  if (!isPlainObject(value)) return out
  for (const [k, v] of Object.entries(value).slice(0, 16)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v
  }
  return out
}

export default defineEventHandler(defineWaRoute('notify', async ({ body, deployment, manifest, userId, supabase }, event) => {
  const notice = isPlainObject(body.notice) ? body.notice : {}
  const message = typeof notice.message === 'string' ? notice.message : (typeof notice.body === 'string' ? notice.body : '')
  const title = typeof notice.title === 'string' && notice.title.trim() ? notice.title.trim() : manifest.name
  if (!message.trim() && !(typeof notice.title === 'string' && notice.title.trim())) {
    throw new WaRefusal(200, 'notify needs a title or a message', 'badRequest')
  }
  const level = typeof notice.level === 'string' && LEVELS.has(notice.level) ? (notice.level as NotifyLevel) : 'info'
  const kind = typeof notice.kind === 'string' && (NOTICE_KINDS as readonly string[]).includes(notice.kind) ? (notice.kind as NoticeKind) : 'alert'
  const tag = typeof notice.tag === 'string' && notice.tag && notice.tag.length <= TAG_MAX_CHARS ? notice.tag : `app:${deployment.id}`
  const url = typeof notice.url === 'string' && notice.url.startsWith('/') && notice.url.length <= URL_MAX_CHARS
    ? notice.url
    : (deployment.widget_id ? `/?widget=${encodeURIComponent(deployment.widget_id)}` : '/')

  const id = crypto.randomUUID()
  const row = buildNoticeEvent(
    {
      level,
      kind,
      source: 'widget-app',
      title,
      description: message || undefined,
      meta: { ...scalarMeta(notice.data), deploymentId: deployment.id, app: manifest.slug }
    },
    id,
    Date.now()
  )
  const { error } = await supabase.from('user_docs').upsert(
    {
      user_id: userId,
      collection: 'notice',
      doc_id: id,
      data: row as unknown as Json,
      deleted: false,
      origin: 'server:widget-app'
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw new WaRefusal(200, `notice write failed: ${error.message}`, 'dbError')

  const push = await pushToUser(supabase, userId, {
    title,
    body: message || title,
    topic: 'alerts',
    tag,
    url,
    data: { deploymentId: deployment.id, ...scalarMeta(notice.data) }
  }, event).catch(() => ({ sent: 0, failed: 0, removed: 0, skipped: true }))

  return { id, pushed: push.sent }
}))
