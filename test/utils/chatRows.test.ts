// @vitest-environment node
// Thread layout: the 1:1 and group chats both render whatever this returns, so
// the run-grouping rules (which bubble gets the tail, which gets tucked) and
// the body parsing (image URLs lifted out of the text) are pinned here rather
// than re-derived in each component.

import { describe, it, expect } from 'vitest'
import { buildChatRows, parseBody, stickerBody, stickerOf, GROUP_GAP_MS, type ChatEntry } from '~/utils/community/chatRows'

const T0 = Date.UTC(2026, 6, 29, 12, 0, 0)
const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString()

interface Msg { id: string, senderId: string, createdAt: string, body: string }
const read = (m: Msg): ChatEntry => m

function msg(id: string, senderId: string, offsetMs: number, body = 'hi'): Msg {
  return { id, senderId, createdAt: at(offsetMs), body }
}

const OPTS = { viewerId: 'me', openedAt: T0 - 1000 }

describe('buildChatRows', () => {
  it('opens with a date separator and marks the viewer their own messages', () => {
    const rows = buildChatRows([msg('a', 'me', 0)], read, OPTS)
    expect(rows.map((r) => r.kind)).toEqual(['date', 'msg'])
    expect(rows[1]).toMatchObject({ kind: 'msg', mine: true, firstOfGroup: true, lastOfGroup: true })
  })

  it('collapses a same-sender burst into one run', () => {
    const rows = buildChatRows(
      [msg('a', 'you', 0), msg('b', 'you', 1000), msg('c', 'you', 2000)],
      read,
      OPTS
    )
    const msgs = rows.filter((r) => r.kind === 'msg')
    expect(msgs.map((m) => [m.firstOfGroup, m.lastOfGroup])).toEqual([
      [true, false],
      [false, false],
      [false, true]
    ])
  })

  it('breaks the run when the sender changes', () => {
    const rows = buildChatRows([msg('a', 'you', 0), msg('b', 'me', 1000)], read, OPTS)
    const msgs = rows.filter((r) => r.kind === 'msg')
    expect(msgs.every((m) => m.firstOfGroup && m.lastOfGroup)).toBe(true)
  })

  it('breaks the run on a long pause', () => {
    const rows = buildChatRows([msg('a', 'you', 0), msg('b', 'you', GROUP_GAP_MS + 1)], read, OPTS)
    const msgs = rows.filter((r) => r.kind === 'msg')
    expect(msgs.every((m) => m.firstOfGroup && m.lastOfGroup)).toBe(true)
  })

  it('starts a fresh run after a day separator', () => {
    const DAY = 24 * 60 * 60 * 1000
    const rows = buildChatRows([msg('a', 'you', 0), msg('b', 'you', DAY)], read, OPTS)
    expect(rows.map((r) => r.kind)).toEqual(['date', 'msg', 'date', 'msg'])
    // Without the reset the second day's opener would read as a continuation.
    expect(rows[3]).toMatchObject({ firstOfGroup: true, lastOfGroup: true })
  })

  it('only animates messages that arrived after the thread opened', () => {
    const rows = buildChatRows([msg('a', 'you', -5000), msg('b', 'you', 5000)], read, {
      viewerId: 'me',
      openedAt: T0
    })
    const msgs = rows.filter((r) => r.kind === 'msg')
    expect(msgs.map((m) => m.animate)).toEqual([false, true])
  })
})

describe('parseBody', () => {
  it('splits links out of the text', () => {
    const out = parseBody('see https://example.com ok')
    expect(out.segments).toEqual([
      { type: 'text', value: 'see ' },
      { type: 'link', value: 'https://example.com' },
      { type: 'text', value: ' ok' }
    ])
    expect(out.images).toEqual([])
  })

  it('lifts image URLs into previews instead of leaving them as text', () => {
    const out = parseBody('https://cdn.test/a.png')
    expect(out.images).toEqual(['https://cdn.test/a.png'])
    // Nothing left to print — the bubble would otherwise show the raw URL and
    // the picture, reading as the message sent twice.
    expect(out.segments).toEqual([])
  })

  it('keeps the caption when a message is text plus an image', () => {
    const out = parseBody('look at this https://cdn.test/a.jpg')
    expect(out.images).toEqual(['https://cdn.test/a.jpg'])
    expect(out.segments).toEqual([{ type: 'text', value: 'look at this' }])
  })

  it('treats emoji-only bodies as sticker art', () => {
    expect(parseBody('🚀🌕')).toEqual({ jumbo: '🚀🌕', segments: [], images: [] })
    expect(parseBody('hey 🚀').jumbo).toBeNull()
  })

  it('lifts Tenor/KLIPY hosts and SVG stickers as image previews', () => {
    expect(parseBody('https://media.tenor.com/abc/tenor.gif').images).toEqual(['https://media.tenor.com/abc/tenor.gif'])
    expect(parseBody('https://c.tenor.com/abc/aaa.webp').images).toEqual(['https://c.tenor.com/abc/aaa.webp'])
    expect(parseBody('https://cdn.klipy.com/abc/clip.webp').images).toEqual(['https://cdn.klipy.com/abc/clip.webp'])
    expect(parseBody('https://app.test/stickers/rocket.svg').images).toEqual(['https://app.test/stickers/rocket.svg'])
  })
})

describe('stickers', () => {
  const klipy = 'https://static.klipy.com/ii/a5166a66/0f/ab/1Sv8sUEx.gif'

  it('paints a marked sticker alone, without a bubble', () => {
    expect(parseBody(stickerBody(klipy))).toEqual({ jumbo: null, segments: [], images: [], sticker: klipy })
  })

  it('keeps an unmarked KLIPY URL an image in a bubble — the GIFs, and every sticker sent before the mark', () => {
    expect(parseBody(klipy)).toEqual({ jumbo: null, segments: [], images: [klipy] })
  })

  it('is a sticker only when the mark is the whole message', () => {
    expect(stickerOf(`look ${stickerBody(klipy)}`)).toBeNull()
    expect(stickerOf('https://example.com/page#sticker')).toBeNull()
    expect(stickerOf(`http://static.klipy.com/a.gif#sticker`)).toBeNull()
    expect(stickerOf(` ${stickerBody(klipy)}\n`)).toBe(klipy)
  })

  it('reads the same body the phone sends', () => {
    // nexow-mobile's `stickerBody` appends the same fragment; a sticker picked
    // on either side paints the same on the other.
    expect(stickerBody(klipy)).toBe(`${klipy}#sticker`)
  })

  it('falls back to a plain picture when the message also carries attachments', () => {
    const rows = buildChatRows(
      [{ id: 'a', senderId: 'me', createdAt: at(0), body: stickerBody(klipy), attachments: [{ path: 'x/y.jpg', kind: 'image', mime: 'image/jpeg', size: 1 }] }],
      (m) => m as ChatEntry,
      OPTS
    )
    const row = rows.find((r) => r.kind === 'msg')
    expect(row && row.kind === 'msg' && row.content.images).toEqual([klipy])
    expect(row && row.kind === 'msg' && row.content.sticker).toBeFalsy()
  })
})

describe('edited and deleted messages', () => {
  it('marks an edited message, and paints a deleted one as nothing but the fact', () => {
    const rows = buildChatRows(
      [
        { id: 'a', senderId: 'me', createdAt: at(0), body: 'fixed', editedAt: at(1000) },
        { id: 'b', senderId: 'me', createdAt: at(2000), body: '', deletedAt: at(3000) }
      ],
      (m) => m as ChatEntry,
      OPTS
    )
    const msgs = rows.filter((r) => r.kind === 'msg')
    expect(msgs[0]!.kind === 'msg' && msgs[0]!.content).toMatchObject({ edited: true, segments: [{ type: 'text', value: 'fixed' }] })
    expect(msgs[1]!.kind === 'msg' && msgs[1]!.content).toEqual({ jumbo: null, segments: [], images: [], deleted: true })
  })
})

describe('parseBody — a widget sent privately', () => {
  const id = '11111111-2222-4333-8444-555555555555'

  it('draws the share link as a card titled by the rest of the message', () => {
    const content = parseBody(`Revenue monitor\nhttps://x.nexow.ai/ws/${id}`, ['x.nexow.ai'])
    expect(content.widgetShare).toEqual({ shareId: id, title: 'Revenue monitor' })
    // The raw link is the card — it is not repeated as text.
    expect(content.segments).toEqual([])
  })

  it('leaves a /ws/ link on another host as an ordinary link', () => {
    const content = parseBody(`https://evil.test/ws/${id}`, ['x.nexow.ai'])
    expect(content.widgetShare).toBeUndefined()
    expect(content.segments).toEqual([{ type: 'link', value: `https://evil.test/ws/${id}` }])
  })
})
