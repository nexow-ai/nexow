// @vitest-environment node
// How a post is summarised in a small square: its best cover picture. A screen or
// workspace listing post now carries its publisher's picture (0213) — the trending rail
// and other summaries show it, and only ever an image.
import { describe, expect, it } from 'vitest'
import { postCover } from '~/utils/community/postVisual'

const PIC = 'data:image/jpeg;base64,c2hvdA=='
const post = (kind: string, artifact: unknown, media: { url: string; media_type: string }[] = []) =>
  ({ id: 'p1', kind, body: '', artifact, media }) as never

describe('postCover', () => {
  it('uses a screen or workspace listing\'s picture', () => {
    expect(postCover(post('screen', { kind: 'screen', title: 'Desk', thumbnail: PIC }))).toEqual({ kind: 'image', url: PIC })
    expect(postCover(post('workspace', { kind: 'workspace', title: 'W', thumbnail: PIC }))).toEqual({ kind: 'image', url: PIC })
  })

  it('has no cover for a listing without one, or with something that is not a picture', () => {
    expect(postCover(post('screen', { kind: 'screen', title: 'Desk' }))).toEqual({ kind: 'none', url: null })
    expect(postCover(post('screen', { kind: 'screen', thumbnail: 'https://evil.example/x.png' }))).toEqual({ kind: 'none', url: null })
  })

  it('still prefers the post\'s own media', () => {
    const cover = postCover(post('screen', { kind: 'screen', thumbnail: PIC }, [{ url: 'https://cdn/x.jpg', media_type: 'image' }]))
    expect(cover).toEqual({ kind: 'image', url: 'https://cdn/x.jpg' })
  })
})
