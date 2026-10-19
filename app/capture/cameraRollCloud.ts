// The account copy of a camera clip.
//
// The bucket is private. A public URL would hand anyone with the link a photo
// of the user's face, so playback uses a signed URL that only the owner's
// session can mint. Paths are `<user id>/<clip id>.<ext>`, the same
// owner-folder shape as the other personal buckets.
//
// Privacy mode (storage_mode = 'local') never calls this. The caller decides.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { extensionForMime } from '~/capture/recorderCodecs'
import type { CameraRollKind, CameraRollRecord, CameraRollSource } from '~/capture/cameraRoll'

export const CAMERA_ROLL_BUCKET = 'camera-roll'
const SIGNED_URL_SECONDS = 60 * 60

export type CameraRollRow = Database['public']['Tables']['camera_roll']['Insert']

export interface RemoteCameraClip {
  id: string
  kind: CameraRollKind
  source: CameraRollSource
  filterId: string
  mime: string
  storagePath: string
  width: number
  height: number
  durationMs: number
  bytes: number
  createdAt: number
  url: string
}

type Client = SupabaseClient<Database>

function contentType(mime: string, kind: CameraRollKind): string {
  const base = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  if (base === 'image/jpeg' || base === 'video/mp4' || base === 'video/webm') return base
  return kind === 'photo' ? 'image/jpeg' : 'video/webm'
}

export function cameraRollObjectPath(userId: string, record: Pick<CameraRollRecord, 'id' | 'kind' | 'mime'>): string {
  const ext = record.kind === 'photo'
    ? 'jpg'
    : (extensionForMime(record.mime) === 'mp4' ? 'mp4' : 'webm')
  return `${userId}/${record.id}.${ext}`
}

/**
 * Upload the bytes, then the row. Returns the storage path.
 *
 * `stillThere` runs after the upload and again after the row. A delete that
 * lands in either gap must not leave an object or a row behind.
 */
export type CameraRollPublish = 'saved' | 'failed' | 'dropped'

export async function publishCameraRollClip(
  client: Client,
  userId: string,
  record: CameraRollRecord,
  stillThere: () => Promise<boolean>
): Promise<{ status: CameraRollPublish; path: string | null }> {
  const path = cameraRollObjectPath(userId, record)
  const { error: uploadError } = await client.storage
    .from(CAMERA_ROLL_BUCKET)
    .upload(path, record.blob, {
      contentType: contentType(record.mime, record.kind),
      upsert: true,
      cacheControl: '3600'
    })
  if (uploadError) return { status: 'failed', path: null }
  if (!await stillThere()) {
    await client.storage.from(CAMERA_ROLL_BUCKET).remove([path])
    return { status: 'dropped', path: null }
  }

  const row: CameraRollRow = {
    id: record.id,
    user_id: userId,
    kind: record.kind,
    source: record.source,
    filter_id: record.filterId,
    mime: contentType(record.mime, record.kind),
    storage_path: path,
    width: record.width,
    height: record.height,
    duration_ms: record.durationMs,
    bytes: record.bytes,
    created_at: new Date(record.createdAt).toISOString()
  }
  const { error: rowError } = await client.from('camera_roll').upsert(row)
  if (rowError || !await stillThere()) {
    await client.from('camera_roll').delete().eq('id', record.id)
    await client.storage.from(CAMERA_ROLL_BUCKET).remove([path])
    return { status: rowError ? 'failed' : 'dropped', path: null }
  }
  return { status: 'saved', path }
}

export async function removeCameraRollClip(client: Client, id: string, storagePath: string | null): Promise<void> {
  await client.from('camera_roll').delete().eq('id', id)
  if (storagePath) await client.storage.from(CAMERA_ROLL_BUCKET).remove([storagePath])
}

function isKind(value: string): value is CameraRollKind {
  return value === 'photo' || value === 'video'
}

function isSource(value: string): value is CameraRollSource {
  return value === 'camera' || value === 'canvas' || value === 'window'
}

/** Clips in the account that this browser does not already have, newest first. */
export async function listRemoteCameraRoll(client: Client, knownIds: ReadonlySet<string>): Promise<RemoteCameraClip[]> {
  const { data, error } = await client
    .from('camera_roll')
    .select('id, kind, source, filter_id, mime, storage_path, width, height, duration_ms, bytes, created_at')
    .order('created_at', { ascending: false })
    .limit(40)
  if (error || !data?.length) return []

  const missing = data.filter((row) => !knownIds.has(row.id) && isKind(row.kind) && isSource(row.source))
  if (!missing.length) return []

  const { data: signed, error: signError } = await client.storage
    .from(CAMERA_ROLL_BUCKET)
    .createSignedUrls(missing.map((row) => row.storage_path), SIGNED_URL_SECONDS)
  if (signError || !signed) return []

  const urlByPath = new Map(
    signed.flatMap((entry) => (entry.path && entry.signedUrl ? [[entry.path, entry.signedUrl] as const] : []))
  )
  const clips: RemoteCameraClip[] = []
  for (const row of missing) {
    const url = urlByPath.get(row.storage_path)
    if (!url || !isKind(row.kind) || !isSource(row.source)) continue
    clips.push({
      id: row.id,
      kind: row.kind,
      source: row.source,
      filterId: row.filter_id,
      mime: row.mime,
      storagePath: row.storage_path,
      width: row.width,
      height: row.height,
      durationMs: row.duration_ms,
      bytes: row.bytes,
      createdAt: Date.parse(row.created_at),
      url
    })
  }
  return clips.sort((a, b) => b.createdAt - a.createdAt)
}
