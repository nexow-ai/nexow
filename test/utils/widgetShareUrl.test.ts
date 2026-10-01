// @vitest-environment node
// A widget sent privately travels as `<title>\n<origin>/ws/<share-id>` — the
// shape the mobile app's "Send privately" writes. Both clients must recognise
// the same messages as the same card, and only for links on our own host: a
// `/ws/<id>` somewhere else is somebody else's page.

import { describe, it, expect } from 'vitest'
import {
  CANONICAL_APP_ORIGIN,
  isWidgetShareId,
  widgetShareHosts,
  widgetShareIn,
  widgetShareMessage,
  widgetSharePath,
  widgetShareUrl
} from '~/utils/community/widgetShareUrl'

const ID = '11111111-2222-4333-8444-555555555555'
const HOSTS = ['x.nexow.ai']

describe('widgetShareIn', () => {
  it('finds the share in the message mobile sends, with the title as the rest', () => {
    expect(widgetShareIn(`Revenue monitor\nhttps://x.nexow.ai/ws/${ID}`, HOSTS))
      .toEqual({ shareId: ID, rest: 'Revenue monitor' })
  })

  it('a bare link has no rest', () => {
    expect(widgetShareIn(`https://x.nexow.ai/ws/${ID}`, HOSTS)).toEqual({ shareId: ID, rest: null })
  })

  it('ignores other hosts, however similar', () => {
    expect(widgetShareIn(`https://evil.test/ws/${ID}`, HOSTS)).toBeNull()
    expect(widgetShareIn(`https://x.nexow.ai.evil.test/ws/${ID}`, HOSTS)).toBeNull()
  })

  it('matches the host case-insensitively, and a port when the page has one', () => {
    expect(widgetShareIn(`https://X.Nexow.AI/ws/${ID}`, HOSTS)?.shareId).toBe(ID)
    expect(widgetShareIn(`http://localhost:3000/ws/${ID}`, ['localhost:3000'])?.shareId).toBe(ID)
  })

  it('a longer path, or something that is not a uuid, is some other page', () => {
    expect(widgetShareIn(`https://x.nexow.ai/ws/${ID}/more`, HOSTS)).toBeNull()
    expect(widgetShareIn('https://x.nexow.ai/ws/------------------------------------', HOSTS)).toBeNull()
    expect(widgetShareIn('just words', HOSTS)).toBeNull()
    expect(widgetShareIn(null, HOSTS)).toBeNull()
  })

  it('knows the path and the id shape', () => {
    expect(widgetSharePath(ID)).toBe(`/ws/${ID}`)
    expect(isWidgetShareId(ID)).toBe(true)
    expect(isWidgetShareId('abc')).toBe(false)
  })
})

describe('widgetShareMessage', () => {
  it('writes exactly what the mobile app writes: the title, then the link', () => {
    expect(widgetShareMessage('Revenue monitor', ID, 'https://x.nexow.ai'))
      .toBe(`Revenue monitor\nhttps://x.nexow.ai/ws/${ID}`)
  })

  it('points at production by default, never at the page it was sent from', () => {
    expect(CANONICAL_APP_ORIGIN).toBe('https://x.nexow.ai')
    expect(widgetShareUrl(ID)).toBe(`https://x.nexow.ai/ws/${ID}`)
  })

  it('reads back as the same card on every client', () => {
    const sent = widgetShareMessage('Revenue monitor', ID)
    expect(widgetShareIn(sent, HOSTS)).toEqual({ shareId: ID, rest: 'Revenue monitor' })
  })

  it('recognises production links even when served from another host', () => {
    expect(widgetShareHosts()).toContain('x.nexow.ai')
  })
})
