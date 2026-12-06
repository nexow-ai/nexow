// Small helpers shared by the Copilot's app deps (see composables/copilot/useCopilotAppDeps.ts).

import type { AppToolImage } from '~/copilot/copilotAppTools'
import { sleep } from '#shared/utils/time'

/** Long edge of a `look` image: Anthropic's vision models downscale past ~1568px anyway. */
export const LOOK_MAX_EDGE = 1568
export const LOOK_MAX_BYTES = 500_000
export const LOOK_MAX_WIDGETS = 4
/** How much of each widget's readout `look` hands over (read_widget has the rest). */
export const LOOK_READOUT_CHARS = 2500


/** Poll `ok` every 50 ms for up to `ms`. */
export async function waitFor(ok: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (ok()) return true
    await sleep(50)
  }
  return ok()
}

export function boxMounted(widgetId: string): boolean {
  if (typeof document === 'undefined') return false
  return !!document.querySelector(`[data-widget-id="${CSS.escape(widgetId)}"]`)
}

export function ago(iso: string | number | null | undefined): string {
  if (!iso) return ''
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86_400)}d ago`
}

export function handle(p: { username: string | null, display_name?: string | null }): string {
  if (p.username) return p.display_name && p.display_name !== p.username ? `${p.display_name} (@${p.username})` : `@${p.username}`
  return p.display_name || 'someone'
}

export const NOTIFICATION_VERB: Record<string, string> = {
  like: 'liked your post',
  comment: 'commented on your post',
  reply: 'replied to you',
  mention: 'mentioned you',
  follow: 'followed you',
  install: 'installed your widget',
  connection_request: 'sent you a connection request',
  connection_accepted: 'accepted your connection request',
  comment_like: 'liked your comment',
  collab_invite: 'invited you to a shared screen',
  dao_result: 'DAO proposal result',
  dao_bounty: 'DAO bounty update',
  dao_alert: 'DAO alert',
  room_live: 'went live in a room you are in',
  room_live_soon: 'is going live soon in a room you follow',
  room_mention: 'mentioned you in a room',
  room_reply: 'replied to you in a room'
}

/** Downscale a capture (data URL) to a JPEG the model can read, under the size cap. */
export async function toModelImage(dataUrl: string): Promise<AppToolImage | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('capture decode failed'))
    img.src = dataUrl
  })
  let scale = Math.min(1, LOOK_MAX_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const quality = attempt === 0 ? 0.8 : 0.7
    const out = canvas.toDataURL('image/jpeg', quality)
    const data = out.slice(out.indexOf(',') + 1)
    // base64 → bytes ≈ 3/4 of the characters.
    if (data.length * 0.75 <= LOOK_MAX_BYTES) return { mediaType: 'image/jpeg', data }
    scale *= 0.7
  }
  return null
}
