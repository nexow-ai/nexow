// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { CameraRollRecord } from '~/capture/cameraRoll'
import {
  CAMERA_ROLL_BUCKET,
  cameraRollObjectPath,
  listRemoteCameraRoll,
  publishCameraRollClip
} from '~/capture/cameraRollCloud'

function clip(mime = 'image/jpeg'): CameraRollRecord {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    kind: 'photo',
    source: 'camera',
    filterId: 'noir',
    mime,
    blob: new Blob(['jpeg'], { type: mime }),
    poster: null,
    width: 320,
    height: 240,
    durationMs: 0,
    bytes: 4,
    createdAt: 1_700_000_000_000,
    storagePath: null
  }
}

function fakeClient() {
  const uploads: { path: string; contentType?: string }[] = []
  const removed: string[][] = []
  const rows: unknown[] = []
  let failUpload = false
  const storage = {
    from: (bucket: string) => {
      expect(bucket).toBe(CAMERA_ROLL_BUCKET)
      return {
        upload: vi.fn(async (path: string, _body: Blob, options: { contentType?: string }) => {
          if (failUpload) return { error: { message: 'nope' } }
          uploads.push({ path, contentType: options.contentType })
          return { error: null }
        }),
        remove: vi.fn(async (paths: string[]) => {
          removed.push(paths)
          return { data: [], error: null }
        }),
        createSignedUrls: vi.fn(async (paths: string[]) => ({
          data: paths.map((path) => ({ error: null, path, signedUrl: `https://signed.example/${path}` })),
          error: null
        }))
      }
    }
  }
  const table = {
    upsert: vi.fn(async (row: unknown) => {
      rows.push(row)
      return { error: null }
    }),
    delete: () => ({
      eq: vi.fn(async () => ({ error: null }))
    }),
    select: () => table,
    order: () => table,
    limit: vi.fn(async () => ({ data: rows, error: null }))
  }
  const client = {
    storage,
    from: (name: string) => {
      expect(name).toBe('camera_roll')
      return table
    }
  }
  return {
    client: client as unknown as SupabaseClient<Database>,
    uploads,
    removed,
    rows,
    failUpload: () => { failUpload = true }
  }
}

describe('camera roll cloud', () => {
  it('stores the clip under the user folder and indexes it', async () => {
    const fake = fakeClient()
    const record = clip('video/mp4;codecs=vp9,opus')
    record.kind = 'video'
    const published = await publishCameraRollClip(fake.client, 'user-1', record, async () => true)

    expect(published).toEqual({
      status: 'saved',
      path: 'user-1/11111111-1111-1111-1111-111111111111.mp4'
    })
    expect(cameraRollObjectPath('user-1', record)).toBe(published.path)
    expect(fake.uploads[0]?.contentType).toBe('video/mp4')
    expect(fake.rows[0]).toMatchObject({
      user_id: 'user-1',
      storage_path: published.path,
      filter_id: 'noir',
      kind: 'video'
    })
  })

  it('removes the object when the clip was deleted while it uploaded', async () => {
    const fake = fakeClient()
    const published = await publishCameraRollClip(fake.client, 'user-1', clip(), async () => false)

    expect(published.status).toBe('dropped')
    expect(fake.rows).toEqual([])
    expect(fake.removed).toEqual([['user-1/11111111-1111-1111-1111-111111111111.jpg']])
  })

  it('does not index a clip the bucket refused', async () => {
    const fake = fakeClient()
    fake.failUpload()
    const published = await publishCameraRollClip(fake.client, 'user-1', clip(), async () => true)
    expect(published.status).toBe('failed')
    expect(fake.rows).toEqual([])
  })

  it('lists account clips this browser does not already have', async () => {
    const fake = fakeClient()
    fake.rows.push({
      id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      kind: 'photo',
      source: 'camera',
      filter_id: 'warm',
      mime: 'image/jpeg',
      storage_path: 'user-1/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg',
      width: 10,
      height: 10,
      duration_ms: 0,
      bytes: 4,
      created_at: '2026-01-01T00:00:00.000Z'
    })
    const clips = await listRemoteCameraRoll(
      fake.client,
      new Set(['11111111-1111-1111-1111-111111111111'])
    )
    expect(clips).toHaveLength(1)
    expect(clips[0]?.url).toBe('https://signed.example/user-1/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg')
    expect(clips[0]?.filterId).toBe('warm')
  })
})
