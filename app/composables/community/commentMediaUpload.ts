import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { uploadWithProgress } from '~/utils/storageUploadProgress'
import { probeImage, probeVideo } from './useChatMediaUpload'
import { COMMENT_MEDIA_BUCKET, COMMENT_MEDIA_MAX_VIDEO_SECONDS, commentMediaKind, validateCommentMediaFiles, type CommentMediaAttachment, type CommentMediaError } from '~/utils/community/commentMedia'

type Db = SupabaseClient<Database>
interface Slot { file: File; attachment: CommentMediaAttachment; uploaded: boolean }
const extension: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov'
}
export class CommentUploadError extends Error {
  constructor(readonly code: CommentMediaError) { super(code) }
}

/** Stable immutable paths let a failed send retry its successful uploads without
 * making a second comment. Only a definite unpublished failure permits cleanup. */
export function createCommentMediaUpload(db: Db) {
  const drafts = new Map<string, Slot[]>()
  let confirmed = new WeakMap<File, Map<string, CommentMediaAttachment[]>>()
  const key = (owner: string, post: string, comment: string) => `${owner}/${post}/${comment}`
  function slotsFor(owner: string, post: string, comment: string, files: readonly File[], create: boolean): Slot[] | null {
    const scope = key(owner, post, comment), slots = drafts.get(scope) ?? [], used = new Set<Slot>(), selected: Slot[] = []
    for (const file of files) {
      let slot = slots.find(value => value.file === file && !used.has(value))
      if (!slot) {
        if (!create) return null
        const id = crypto.randomUUID(), kind = commentMediaKind(file.type)
        if (!kind) throw new CommentUploadError('unsupportedType')
        slot = { file, uploaded: false, attachment: { id, storage_path: `${owner}/comments/${post}/${comment}/${id}.${extension[file.type]}`,
          media_type: kind, mime_type: file.type, size_bytes: file.size } }
        slots.push(slot)
      }
      used.add(slot); selected.push(slot)
    }
    if (create) drafts.set(scope, slots)
    return selected
  }
  async function metadata(slot: Slot) {
    try {
      if (slot.attachment.media_type === 'video') {
        const info = await probeVideo(slot.file)
        if (!Number.isFinite(info.duration) || info.duration <= 0) throw new CommentUploadError('unsupportedType')
        if (info.duration > COMMENT_MEDIA_MAX_VIDEO_SECONDS) throw new CommentUploadError('videoTooLong')
        Object.assign(slot.attachment, info)
      } else Object.assign(slot.attachment, await probeImage(slot.file))
      if (!slot.attachment.width || !slot.attachment.height) throw new CommentUploadError('unsupportedType')
    } catch (error) { throw error instanceof CommentUploadError ? error : new CommentUploadError('unsupportedType') }
  }
  return {
    expected(owner: string, post: string, comment: string, files: readonly File[]): CommentMediaAttachment[] | null {
      const pending = slotsFor(owner, post, comment, files, false)
      if (pending) return pending.map(slot => ({ ...slot.attachment }))
      const scope = key(owner, post, comment), used = new Set<string>(), media: CommentMediaAttachment[] = []
      for (const file of files) {
        const attachment = confirmed.get(file)?.get(scope)?.find(item => !used.has(item.id))
        if (!attachment) return null
        used.add(attachment.id); media.push({ ...attachment })
      }
      return media
    },
    async upload(owner: string, post: string, comment: string, files: readonly File[], assertCurrent: () => void, progress?: (fraction: number) => void): Promise<CommentMediaAttachment[]> {
      const invalid = validateCommentMediaFiles(files)
      if (invalid) throw new CommentUploadError(invalid)
      const slots = slotsFor(owner, post, comment, files, true)!
      progress?.(0)
      for (const [index, slot] of slots.entries()) {
        assertCurrent()
        if (!slot.uploaded) {
          if (!slot.attachment.width) await metadata(slot)
          assertCurrent()
          // Byte-level progress within the file: one video used to sit at 0% until done.
          const { error } = await uploadWithProgress(db, COMMENT_MEDIA_BUCKET, slot.attachment.storage_path, slot.file, {
            contentType: slot.file.type,
            onProgress: progress ? (f) => progress((index + f) / slots.length) : undefined
          })
          assertCurrent()
          if (error) {
            // The upload itself may have committed before its reply was lost.
            // Inspect only our immutable exact path; never overwrite an object.
            const path = slot.attachment.storage_path, split = path.lastIndexOf('/'), name = path.slice(split + 1)
            const { data, error: readError } = await db.storage.from(COMMENT_MEDIA_BUCKET).list(path.slice(0, split), { search: name, limit: 1 })
            assertCurrent()
            const stored = data?.find(item => item.name === name)
            if (readError || !stored || stored.metadata?.mimetype !== slot.file.type || stored.metadata?.size !== slot.file.size) throw new CommentUploadError('uploadFailed')
          }
          slot.uploaded = true
        }
        progress?.((index + 1) / slots.length)
      }
      return slots.map(slot => ({ ...slot.attachment }))
    },
    async finish(owner: string, post: string, comment: string, keep: readonly string[], assertCurrent: () => void) {
      const scope = key(owner, post, comment), slots = drafts.get(scope) ?? []
      const unused = slots.filter(slot => slot.uploaded && !keep.includes(slot.attachment.storage_path)).map(slot => slot.attachment.storage_path)
      if (unused.length) {
        try { assertCurrent(); await db.storage.from(COMMENT_MEDIA_BUCKET).remove(unused); assertCurrent() } catch { /* Unattached private uploads remain owned and recoverable. */ }
      }
      for (const slot of slots.filter(value => keep.includes(value.attachment.storage_path))) {
        const byComment = confirmed.get(slot.file) ?? new Map<string, CommentMediaAttachment[]>()
        byComment.set(scope, [...(byComment.get(scope) ?? []), { ...slot.attachment }])
        confirmed.set(slot.file, byComment)
      }
      drafts.delete(scope)
    },
    clear() { drafts.clear(); confirmed = new WeakMap() }
  }
}
