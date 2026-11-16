/** Comment attachments use the post gallery's media vocabulary and ordering.
 * Private Storage paths are authoritative; expiring URLs are read-time data. */
export const COMMENT_MEDIA_BUCKET = 'comment-media'
export const COMMENT_MEDIA_MAX_FILES = 8
export const COMMENT_MEDIA_MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const COMMENT_MEDIA_MAX_VIDEO_BYTES = 30 * 1024 * 1024
export const COMMENT_MEDIA_MAX_VIDEO_SECONDS = 60
export const COMMENT_MEDIA_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export const COMMENT_MEDIA_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const
export const COMMENT_MEDIA_ACCEPT = [...COMMENT_MEDIA_IMAGE_TYPES, ...COMMENT_MEDIA_VIDEO_TYPES].join(',')

export interface CommentMediaAttachment {
  id: string
  storage_path: string
  media_type: 'image' | 'video'
  mime_type: string
  size_bytes: number
  width?: number
  height?: number
  duration?: number
}

export type CommentMediaError = 'tooMany' | 'unsupportedType' | 'tooLarge' | 'videoTooLong' | 'uploadFailed' | 'alreadySent'
export interface AddCommentOptions {
  /** Retain this UUID until the insert is confirmed, including network retries. */
  commentId: string
  files: readonly File[]
  /** Uploaded attachments / total; 0..1, with no false completion on failure. */
  onProgress?: (fraction: number) => void
}

export function commentMediaKind(type: string): 'image' | 'video' | null {
  if ((COMMENT_MEDIA_IMAGE_TYPES as readonly string[]).includes(type)) return 'image'
  if ((COMMENT_MEDIA_VIDEO_TYPES as readonly string[]).includes(type)) return 'video'
  return null
}

export function validateCommentMediaFiles(files: readonly Pick<File, 'size' | 'type'>[]): CommentMediaError | null {
  if (files.length > COMMENT_MEDIA_MAX_FILES) return 'tooMany'
  for (const file of files) {
    const kind = commentMediaKind(file.type)
    if (!kind || file.size <= 0) return 'unsupportedType'
    if (file.size > (kind === 'image' ? COMMENT_MEDIA_MAX_IMAGE_BYTES : COMMENT_MEDIA_MAX_VIDEO_BYTES)) return 'tooLarge'
  }
  return null
}

export function parseCommentMedia(value: unknown): CommentMediaAttachment[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is CommentMediaAttachment => !!item && typeof item === 'object'
    && typeof item.id === 'string' && typeof item.storage_path === 'string'
    && (item.media_type === 'image' || item.media_type === 'video')
    && typeof item.mime_type === 'string' && Number.isFinite(item.size_bytes) && item.size_bytes > 0)
}
