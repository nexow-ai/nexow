import { describe, it, expect } from 'vitest'
import {
  MAX_VERSION_PICTURES,
  isPictureDataUrl,
  picturesToEvict,
  readVersionPicture,
  writeVersionPicture
} from '~/widgets/versionPictures'

const SHOT = 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
const commit = (n: number) => `${'f'.repeat(16)}-${n.toString(16).padStart(10, '0')}`

describe('versionPictures — this device\'s picture of every version', () => {
  it('keeps a picture under its commit id and reads it back', async () => {
    expect(await writeVersionPicture(commit(1), SHOT)).toBe(true)
    expect(await readVersionPicture(commit(1))).toBe(SHOT)
  })

  it('replaces an earlier picture of the same commit', async () => {
    const next = 'data:image/png;base64,iVBORw0KGgo='
    await writeVersionPicture(commit(2), SHOT)
    await writeVersionPicture(commit(2), next)
    expect(await readVersionPicture(commit(2))).toBe(next)
  })

  it('refuses anything that is not a commit id or not a picture', async () => {
    expect(await writeVersionPicture('not a commit', SHOT)).toBe(false)
    expect(await writeVersionPicture(commit(3), 'javascript:alert(1)')).toBe(false)
    expect(await readVersionPicture(null)).toBeNull()
    expect(await readVersionPicture(commit(404))).toBeNull()
  })

  it('only takes image data URLs', () => {
    expect(isPictureDataUrl(SHOT)).toBe(true)
    expect(isPictureDataUrl('data:image/webp;base64,UklGR')).toBe(true)
    expect(isPictureDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false)
    expect(isPictureDataUrl('https://x.io/a.jpg')).toBe(false)
  })

  it('evicts the oldest pictures past the cap', () => {
    const rows = Array.from({ length: MAX_VERSION_PICTURES + 3 }, (_, i) => ({ commitId: `c${i}`, savedAt: 1000 - i }))
    expect(picturesToEvict(rows)).toEqual([`c${MAX_VERSION_PICTURES + 2}`, `c${MAX_VERSION_PICTURES + 1}`, `c${MAX_VERSION_PICTURES}`])
    expect(picturesToEvict(rows.slice(0, 5))).toEqual([])
  })
})
