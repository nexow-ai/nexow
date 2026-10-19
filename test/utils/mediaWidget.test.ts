import { describe, expect, it } from 'vitest'
import { mediaWidgetCode } from '~/utils/dashboard/mediaWidget'

const url = 'https://cdn.example/file'

describe('mediaWidgetCode', () => {
  it('plays a video in place', () => {
    const code = mediaWidgetCode({ url: `${url}.mp4`, title: 'clip.mp4', kind: 'video' })
    expect(code).toContain("createElement('video')")
    expect(code).toContain(`${url}.mp4`)
    expect(code).toContain("media.kind === 'video'")
  })

  it('plays an mp3 in place', () => {
    const code = mediaWidgetCode({ url: `${url}.mp3`, title: 'song.mp3', kind: 'audio' })
    expect(code).toContain("createElement('audio')")
    expect(code).toContain('song')
  })

  it('opens a document in a real tab instead of framing it', () => {
    const code = mediaWidgetCode({
      url: `${url}.pdf`,
      title: 'brief.pdf',
      kind: 'pdf',
      kindLabel: 'PDF',
      openLabel: 'Open'
    })
    expect(code).toContain('data-nexow-open')
    expect(code).toContain(`${url}.pdf`)
    expect(code).toContain('PDF')
    expect(code).toContain('Open')
  })
})
