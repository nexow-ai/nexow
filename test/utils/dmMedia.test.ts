// @vitest-environment node
// Private message attachments (0154): the column is read defensively, and a
// message that carries photos never collapses into an emoji sticker.

import { describe, it, expect } from 'vitest'
import { parseDmAttachments, formatDuration } from '~/utils/community/dmMedia'
import { buildChatRows } from '~/utils/community/chatRows'

describe('parseDmAttachments', () => {
  it('keeps well-formed images and videos with their measurements', () => {
    expect(parseDmAttachments([
      { path: 'dm/a_b/a/p.jpg', kind: 'image', mime: 'image/jpeg', size: 10, width: 4, height: 3 },
      { path: 'g/g1/a/v.mp4', kind: 'video', mime: 'video/mp4', size: 20, duration: 12.5 }
    ])).toEqual([
      { path: 'dm/a_b/a/p.jpg', kind: 'image', mime: 'image/jpeg', size: 10, width: 4, height: 3, duration: undefined },
      { path: 'g/g1/a/v.mp4', kind: 'video', mime: 'video/mp4', size: 20, width: undefined, height: undefined, duration: 12.5 }
    ])
  })

  it('drops what it cannot show instead of rendering it broken', () => {
    expect(parseDmAttachments(null)).toEqual([])
    expect(parseDmAttachments('x')).toEqual([])
    expect(parseDmAttachments([{ kind: 'image' }, { path: 'p', kind: 'pdf' }, 3, null])).toEqual([])
  })

  it('formats a video length the way players do', () => {
    expect(formatDuration(0)).toBe('0:00')
    expect(formatDuration(42.4)).toBe('0:42')
    expect(formatDuration(61)).toBe('1:01')
  })
})

describe('buildChatRows with attachments', () => {
  const photo = { path: 'dm/a_b/a/p.jpg', kind: 'image' as const, mime: 'image/jpeg', size: 1 }
  const rows = (body: string) => buildChatRows(
    [{ id: 'm1', senderId: 'a', createdAt: new Date().toISOString(), body, attachments: [photo] }],
    (m) => m,
    { viewerId: 'a', openedAt: 0 }
  )

  it('passes the photos through to the bubble', () => {
    const row = rows('look')[1]!
    expect(row.kind === 'msg' && row.content.attachments).toEqual([photo])
  })

  it('a photo with a lone emoji is a captioned photo, not a sticker', () => {
    const row = rows('🔥')[1]!
    expect(row.kind === 'msg' && row.content.jumbo).toBeNull()
    expect(row.kind === 'msg' && row.content.segments).toEqual([{ type: 'text', value: '🔥' }])
  })
})
