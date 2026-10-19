// @vitest-environment nuxt
import { beforeEach, describe, expect, it } from 'vitest'
import {
  cameraRollDropIds,
  deleteCameraRoll,
  listCameraRoll,
  putCameraRoll,
  __resetCameraRollDb,
  type NewCameraRollItem
} from '~/capture/cameraRoll'

beforeEach(() => {
  __resetCameraRollDb()
})

function clip(bytes: number, createdAt: number): NewCameraRollItem {
  return {
    kind: 'photo',
    source: 'camera',
    filterId: 'none',
    mime: 'image/jpeg',
    blob: new Blob([new Uint8Array(bytes)]),
    poster: null,
    width: 10,
    height: 10,
    durationMs: 0,
    createdAt
  }
}

describe('camera roll eviction', () => {
  it('drops the oldest rows until the new clip fits both caps', () => {
    const existing = [
      { id: 'a', createdAt: 1, bytes: 40 },
      { id: 'b', createdAt: 2, bytes: 40 },
      { id: 'c', createdAt: 3, bytes: 40 }
    ]
    expect(cameraRollDropIds(existing, 30, { maxItems: 3, maxBytes: 100 })).toEqual(['a', 'b'])
  })

  it('drops nothing when the incoming clip already fits', () => {
    expect(cameraRollDropIds([{ id: 'a', createdAt: 1, bytes: 10 }], 10, { maxItems: 4, maxBytes: 100 })).toEqual([])
  })
})

describe('camera roll storage', () => {
  const tight = { maxItems: 2, maxBytes: 100, itemMax: 80 }

  it('round-trips a photo, newest first', async () => {
    expect((await putCameraRoll(clip(20, 1), tight)).outcome).toBe('saved')
    expect((await putCameraRoll(clip(20, 2), tight)).outcome).toBe('saved')
    const rows = await listCameraRoll()
    expect(rows.map((row) => row.createdAt)).toEqual([2, 1])
    expect(rows[0]?.blob.size).toBe(20)
  })

  it('refuses a clip that cannot fit even alone', async () => {
    expect((await putCameraRoll(clip(90, 1), tight)).outcome).toBe('too-large')
    expect(await listCameraRoll()).toEqual([])
  })

  it('evicts the oldest clip when the roll is over the cap', async () => {
    await putCameraRoll(clip(40, 1), tight)
    await putCameraRoll(clip(40, 2), tight)
    expect((await putCameraRoll(clip(40, 3), tight)).outcome).toBe('saved')
    const rows = await listCameraRoll()
    expect(rows.map((row) => row.createdAt)).toEqual([3, 2])
  })

  it('deletes one clip', async () => {
    await putCameraRoll(clip(10, 1), tight)
    const [row] = await listCameraRoll()
    await deleteCameraRoll(row!.id)
    expect(await listCameraRoll()).toEqual([])
  })
})
