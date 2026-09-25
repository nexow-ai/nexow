// Photos and videos in private messages (migration 0154). They live in the
// private `dm-media` bucket and are shown through short-lived signed URLs that
// storage RLS only signs for the thread's own people — never a public URL.

export const DM_MEDIA_BUCKET = 'dm-media'

/** How long a signed URL lasts; re-signed well before it runs out. */
export const DM_MEDIA_URL_TTL_SECONDS = 60 * 60

export interface DmAttachment {
  path: string
  kind: 'image' | 'video'
  mime: string
  size: number
  width?: number
  height?: number
  /** Seconds, for a video. */
  duration?: number
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** The `attachments` column, read defensively: anything that is not a
 *  well-formed image or video entry is dropped rather than rendered broken. */
export function parseDmAttachments(raw: unknown): DmAttachment[] {
  if (!Array.isArray(raw)) return []
  const out: DmAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const path = typeof entry.path === 'string' ? entry.path : ''
    const kind = entry.kind === 'image' || entry.kind === 'video' ? entry.kind : null
    if (!path || !kind) continue
    out.push({
      path,
      kind,
      mime: typeof entry.mime === 'string' ? entry.mime : '',
      size: num(entry.size) ?? 0,
      width: num(entry.width),
      height: num(entry.height),
      duration: num(entry.duration)
    })
  }
  return out
}

/** "0:42" for a video's length. */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}
