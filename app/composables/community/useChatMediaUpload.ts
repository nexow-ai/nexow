// Client-side validation + upload for Community Chat's image/video messages.
// Reuses the exact upload shape useDashboardImageUpload.ts/useCommunityCompose.ts
// already use against the shared profile-posts Storage bucket (owner-foldered
// RLS, already public-read) — no new bucket or storage policy needed. Files
// that fail validation are rejected here and never reach Storage.
//
// Caps and video-duration probing have no existing precedent to inherit in
// this codebase (useCommunityCompose's post-media upload has no explicit
// cap), so these are concrete new defaults rather than a reused convention.

import type { Database } from '~/types/database.types'

const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_VIDEO_BYTES = 30 * 1024 * 1024
const MAX_VIDEO_SECONDS = 60
const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const ACCEPTED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime']

export interface ChatMediaMeta {
  width: number
  height: number
  duration?: number
}

export interface ChatMediaUploadResult {
  url?: string
  mediaMeta?: ChatMediaMeta
  error?: string
}

export interface ChatCoverUploadResult {
  url?: string
  kind?: 'image' | 'video'
  error?: string
}

function randomPathId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function extensionFor(file: File): string {
  const fromType = file.type.split('/')[1]
  if (fromType) return fromType === 'quicktime' ? 'mov' : fromType
  const parts = file.name.split('.')
  return parts.length > 1 ? parts[parts.length - 1]! : 'bin'
}

/** Probe an image file's pixel dimensions without uploading it — same
 *  "decode via a hidden media element" technique useWidgetChatAttachments.ts
 *  uses before downscaling. */
export function probeImage(file: File): Promise<{ width: number, height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve({ width: img.naturalWidth, height: img.naturalHeight })
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('decode failed'))
    }
    img.src = url
  })
}

/** Probe a video file's dimensions + duration without uploading it. */
export function probeVideo(file: File): Promise<{ width: number, height: number, duration: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const el = document.createElement('video')
    el.preload = 'metadata'
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url)
      resolve({ width: el.videoWidth, height: el.videoHeight, duration: el.duration })
    }
    el.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('decode failed'))
    }
    el.src = url
  })
}

export function useChatMediaUpload() {
  const supabase = useSupabaseClient<Database>()

  async function uploadTo(path: string, file: File): Promise<{ url?: string, error?: string }> {
    const { error } = await supabase.storage
      .from('profile-posts')
      .upload(path, file, { cacheControl: '3600', contentType: file.type || undefined })
    if (error) return { error: 'failed' }
    const { data } = supabase.storage.from('profile-posts').getPublicUrl(path)
    if (!data.publicUrl) return { error: 'failed' }
    return { url: data.publicUrl }
  }

  /** Validate + upload an image message attachment. */
  async function uploadImage(file: File, userId: string, roomId: string, index = 0): Promise<ChatMediaUploadResult> {
    if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) return { error: 'unsupportedType' }
    if (file.size > MAX_IMAGE_BYTES) return { error: 'tooLarge' }

    let mediaMeta: ChatMediaMeta
    try {
      mediaMeta = await probeImage(file)
    } catch {
      return { error: 'unsupportedType' }
    }

    const path = `${userId}/chat/${roomId}/${Date.now()}-${index}-${randomPathId()}.${extensionFor(file)}`
    const uploaded = await uploadTo(path, file)
    if (uploaded.error || !uploaded.url) return { error: uploaded.error ?? 'failed' }
    return { url: uploaded.url, mediaMeta }
  }

  /** Validate + upload a video message attachment. */
  async function uploadVideo(file: File, userId: string, roomId: string, index = 0): Promise<ChatMediaUploadResult> {
    if (!ACCEPTED_VIDEO_TYPES.includes(file.type)) return { error: 'unsupportedType' }
    if (file.size > MAX_VIDEO_BYTES) return { error: 'tooLarge' }

    let probed: { width: number, height: number, duration: number }
    try {
      probed = await probeVideo(file)
    } catch {
      return { error: 'unsupportedType' }
    }
    if (probed.duration > MAX_VIDEO_SECONDS) return { error: 'videoTooLong' }

    const path = `${userId}/chat/${roomId}/${Date.now()}-${index}-${randomPathId()}.${extensionFor(file)}`
    const uploaded = await uploadTo(path, file)
    if (uploaded.error || !uploaded.url) return { error: uploaded.error ?? 'failed' }
    return { url: uploaded.url, mediaMeta: { width: probed.width, height: probed.height, duration: probed.duration } }
  }

  /** Validate + upload a room's cover image/video, picked in the create-room
   *  modal before the room itself exists — so the path has no roomId, just a
   *  covers subfolder keyed by upload time (`create_chat_room` takes the
   *  resulting URL directly rather than the room being patched after the
   *  fact). Kind is inferred from the file's own MIME type. */
  async function uploadRoomCover(file: File, userId: string): Promise<ChatCoverUploadResult> {
    const isVideo = file.type.startsWith('video/')
    if (isVideo) {
      if (!ACCEPTED_VIDEO_TYPES.includes(file.type)) return { error: 'unsupportedType' }
      if (file.size > MAX_VIDEO_BYTES) return { error: 'tooLarge' }
      let probed: { duration: number }
      try {
        probed = await probeVideo(file)
      } catch {
        return { error: 'unsupportedType' }
      }
      if (probed.duration > MAX_VIDEO_SECONDS) return { error: 'videoTooLong' }
    } else {
      if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) return { error: 'unsupportedType' }
      if (file.size > MAX_IMAGE_BYTES) return { error: 'tooLarge' }
      try {
        await probeImage(file)
      } catch {
        return { error: 'unsupportedType' }
      }
    }

    const path = `${userId}/chat/covers/${Date.now()}-${randomPathId()}.${extensionFor(file)}`
    const uploaded = await uploadTo(path, file)
    if (uploaded.error || !uploaded.url) return { error: uploaded.error ?? 'failed' }
    return { url: uploaded.url, kind: isVideo ? 'video' : 'image' }
  }

  return { uploadImage, uploadVideo, uploadRoomCover }
}
