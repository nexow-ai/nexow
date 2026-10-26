// @vitest-environment node
//
// ~/widgets/scores — the one place the ctx.scores answers are parsed, whichever
// transport (browser RPC or the app's WebView handler) produced them.

import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_SCORES_HANDLER,
  gameKeyFor,
  isGameKey,
  mobileScoresTransport,
  normalizeLimit,
  normalizePeriod,
  normalizeScore,
  parseBoard,
  parseSubmit
} from '~/widgets/scores'

describe('game keys', () => {
  it('uses the lineage, else the widget id, and only identifier shapes', () => {
    expect(gameKeyFor('6f1c2a40-0000-4000-8000-000000000001', 'w-1234567')).toBe('6f1c2a40-0000-4000-8000-000000000001')
    expect(gameKeyFor(null, 'w-1234567')).toBe('w-1234567')
    expect(gameKeyFor(undefined, 'preview:post-1')).toBeNull()
    expect(isGameKey('short')).toBe(false)
    expect(isGameKey('a b c d e f')).toBe(false)
    expect(isGameKey('x'.repeat(129))).toBe(false)
  })
})

describe('normalizers', () => {
  it('takes finite, non-negative integers', () => {
    expect(normalizeScore(12.4)).toBe(12)
    expect(normalizeScore('7')).toBe(7)
    expect(normalizeScore(-1)).toBeNull()
    expect(normalizeScore(Number.NaN)).toBeNull()
    expect(normalizeScore(Infinity)).toBeNull()
    expect(normalizeScore('')).toBeNull()
    expect(normalizeScore({})).toBeNull()
  })
  it('bounds periods and limits', () => {
    expect(normalizePeriod('week')).toBe('week')
    expect(normalizePeriod('month')).toBe('all')
    expect(normalizeLimit(0)).toBe(1)
    expect(normalizeLimit(500)).toBe(50)
    expect(normalizeLimit('x')).toBe(10)
  })
})

describe('parseBoard', () => {
  it('maps the RPC rows and the viewer place', () => {
    const board = parseBoard({
      period: 'week',
      total: 9530,
      top: [
        { rank: 1, userId: 'u2', username: 'bob', name: null, avatarUrl: '', score: 90, at: '2026-10-25T10:00:00Z' },
        { rank: 2, userId: 'u1', username: null, name: null, score: 40 },
        { rank: 'x', userId: 'u3', score: 1 },
        'junk'
      ],
      me: { rank: 1284, best: 40, total: 9530, at: null }
    }, 'u1')
    expect(board.period).toBe('week')
    expect(board.total).toBe(9530)
    expect(board.top).toEqual([
      { rank: 1, userId: 'u2', name: 'bob', handle: 'bob', avatar: null, score: 90, at: Date.parse('2026-10-25T10:00:00Z'), me: false },
      { rank: 2, userId: 'u1', name: 'Player', handle: null, avatar: null, score: 40, at: null, me: true }
    ])
    expect(board.me).toEqual({ rank: 1284, best: 40, total: 9530, at: null })
    expect(board.available).toBe(true)
  })

  it('keeps the stale flag the app sets offline, and survives garbage', () => {
    expect(parseBoard({ top: [], me: null, stale: true }, null).stale).toBe(true)
    expect(parseBoard(null, null, 'week')).toEqual({ period: 'week', total: 0, top: [], me: null, available: false })
    expect(parseBoard({ me: { rank: null, best: null } }, 'u1').me).toEqual({ rank: null, best: null, total: 0, at: null })
  })
})

describe('parseSubmit', () => {
  it('passes the known refusals and nothing else', () => {
    expect(parseSubmit({ ok: false, reason: 'rate_limited' })).toEqual({ ok: false, reason: 'rate_limited' })
    expect(parseSubmit({ ok: false, reason: 'drop table' })).toEqual({ ok: false, reason: 'unavailable' })
    expect(parseSubmit(null)).toEqual({ ok: false, reason: 'unavailable' })
  })
  it('keeps the success fields', () => {
    expect(parseSubmit({ ok: true, improved: false, best: 9, weekBest: 3, rank: null, total: 2, extra: 1 }))
      .toEqual({ ok: true, improved: false, best: 9, weekBest: 3, rank: null, total: 2 })
    expect(parseSubmit({ ok: true, queued: true })).toEqual({ ok: true, queued: true })
  })
})

describe('mobileScoresTransport', () => {
  it('is null in a browser and calls the app handler inside the app', async () => {
    expect(mobileScoresTransport({})).toBeNull()
    const callHandler = vi.fn(async () => ({ ok: true }))
    const send = mobileScoresTransport({ flutter_inappwebview: { callHandler } })!
    expect(await send({ method: 'submit', game: 'g-1234567', score: 1 })).toEqual({ ok: true })
    expect(callHandler).toHaveBeenCalledWith(MOBILE_SCORES_HANDLER, { method: 'submit', game: 'g-1234567', score: 1 })
  })
  it('turns a throwing or silent app into null', async () => {
    expect(await mobileScoresTransport({ flutter_inappwebview: { callHandler: async () => { throw new Error('x') } } })!({ method: 'board', game: 'g-1234567' })).toBeNull()
    expect(await mobileScoresTransport({ flutter_inappwebview: { callHandler: async () => undefined } })!({ method: 'board', game: 'g-1234567' })).toBeNull()
  })
})
