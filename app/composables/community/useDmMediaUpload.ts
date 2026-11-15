// Uploads pictures for a private message (1:1 or group) into the private `dm-media`
// bucket (migration 0154) and returns the `attachments` entries the send RPCs take.
// The folder names the thread and the sender — storage RLS and the RPC both check it —
// so the caller passes the thread's folder, not a free path.
import type { Database } from '~/types/database.types'
import { DM_MEDIA_BUCKET, type DmAttachment } from '~/utils/community/dmMedia'
import { probeImage } from '~/composables/community/useChatMediaUpload'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** The bucket's own list, minus video — a paste is a picture. */
const ACCEPTED = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const DM_MAX_ATTACHMENTS = 8

export type DmUploadError = 'unsupportedType' | 'tooLarge' | 'failed'

function extFor(file: File): string {
  const sub = file.type.split('/')[1] ?? 'png'
  return sub === 'jpeg' ? 'jpg' : sub
}

function randomId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** `dm/<least>_<greatest>` for a pair (the canonical order the RPC expects). */
export function dmPairFolder(a: string, b: string): string {
  return a < b ? `dm/${a}_${b}` : `dm/${b}_${a}`
}

export function dmGroupFolder(groupId: string): string {
  return `g/${groupId}`
}

export function useDmMediaUpload() {
  const supabase = useSupabaseClient<Database>()

  async function uploadImages(
    files: File[],
    folder: string,
    senderId: string
  ): Promise<{ attachments?: DmAttachment[], error?: DmUploadError }> {
    const picked = files.slice(0, DM_MAX_ATTACHMENTS)
    for (const file of picked) {
      if (!ACCEPTED.includes(file.type)) return { error: 'unsupportedType' }
      if (file.size > MAX_IMAGE_BYTES) return { error: 'tooLarge' }
    }
    const out: DmAttachment[] = []
    for (const [i, file] of picked.entries()) {
      let size: { width: number, height: number }
      try {
        size = await probeImage(file)
      } catch {
        return { error: 'unsupportedType' }
      }
      const path = `${folder}/${senderId}/${Date.now()}-${i}-${randomId()}.${extFor(file)}`
      const { error } = await supabase.storage
        .from(DM_MEDIA_BUCKET)
        .upload(path, file, { cacheControl: '3600', contentType: file.type })
      if (error) return { error: 'failed' }
      out.push({ path, kind: 'image', mime: file.type, size: file.size, width: size.width, height: size.height })
    }
    return { attachments: out }
  }

  return { uploadImages }
}
