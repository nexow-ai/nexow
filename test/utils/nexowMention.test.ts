// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mentionsNexow, pinNexow } from '~/utils/community/nexowMention'
import { nexowReplyView, NEXOW_WRITING_STALE_MS, type NexowReplyRow } from '~/composables/community/useNexowReplies'

describe('mentionsNexow', () => {
  it('matches the handle the way the queue trigger does', () => {
    expect(mentionsNexow('hey @nexow what is this?')).toBe(true)
    expect(mentionsNexow('thanks @Nexow.')).toBe(true)
    expect(mentionsNexow('@nexow, explain')).toBe(true)
    expect(mentionsNexow('@nexowfan hi')).toBe(false)
    expect(mentionsNexow('nexow without the at')).toBe(false)
    expect(mentionsNexow(null)).toBe(false)
  })
})

describe('pinNexow', () => {
  const nexow = { id: 'n', username: 'nexow' }
  const rows = [{ id: 'a', username: 'nelly' }, { id: 'n', username: 'nexow' }, { id: 'b', username: 'ned' }]

  it('puts @nexow first from the first letter, once', () => {
    expect(pinNexow('n', [], nexow).map((r) => r.id)).toEqual(['n'])
    expect(pinNexow('ne', rows, nexow).map((r) => r.id)).toEqual(['n', 'a', 'b'])
    expect(pinNexow('NEX', rows, nexow)[0]!.id).toBe('n')
  })

  it('leaves other queries alone, and does nothing without the account', () => {
    expect(pinNexow('nel', rows, nexow).map((r) => r.id)).toEqual(['a', 'n', 'b'])
    expect(pinNexow('ne', rows, null).map((r) => r.id)).toEqual(['a', 'n', 'b'])
  })

  it('respects the list length', () => {
    expect(pinNexow('n', rows, nexow, 2).map((r) => r.id)).toEqual(['n', 'a'])
  })
})

describe('nexowReplyView', () => {
  const now = Date.parse('2026-10-25T12:00:00Z')
  const row = (over: Partial<NexowReplyRow>): NexowReplyRow => ({
    id: 'j',
    post_id: 'p',
    source_comment_id: 'c',
    requester_id: 'me',
    status: 'queued',
    error_code: null,
    manual_retries: 0,
    reply_comment_id: null,
    created_at: new Date(now - 5000).toISOString(),
    ...over
  })

  it('shows "writing" to every reader while queued or running', () => {
    expect(nexowReplyView(row({}), 'someone-else', now)).toEqual({ kind: 'writing' })
    expect(nexowReplyView(row({ status: 'running' }), null, now)).toEqual({ kind: 'writing' })
  })

  it('drops a stale "writing" (a failure RLS hides from this viewer)', () => {
    const old = row({ created_at: new Date(now - NEXOW_WRITING_STALE_MS - 1).toISOString() })
    expect(nexowReplyView(old, 'someone-else', now)).toBeNull()
  })

  it('shows failures to the requester only, with retry when the RPC allows it', () => {
    const failed = row({ status: 'error', error_code: 'unavailable' })
    expect(nexowReplyView(failed, 'someone-else', now)).toBeNull()
    expect(nexowReplyView(failed, 'me', now)).toEqual({ kind: 'failed', code: 'unavailable', canRetry: true })
    expect(nexowReplyView(row({ status: 'error', error_code: 'rate_limited' }), 'me', now)).toMatchObject({ canRetry: false })
    expect(nexowReplyView(row({ status: 'error', error_code: 'insufficient_credits' }), 'me', now)).toEqual({ kind: 'failed', code: 'insufficient_credits', canRetry: true })
    expect(nexowReplyView(row({ status: 'error', error_code: 'timeout', manual_retries: 2 }), 'me', now)).toMatchObject({ canRetry: false })
    expect(nexowReplyView(row({ status: 'skipped', error_code: 'not_public' }), 'me', now)).toEqual({ kind: 'failed', code: 'not_public', canRetry: false })
  })

  it('shows nothing once the reply is posted', () => {
    expect(nexowReplyView(row({ status: 'done' }), 'me', now)).toBeNull()
    expect(nexowReplyView(undefined, 'me', now)).toBeNull()
  })
})
