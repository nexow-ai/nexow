// @vitest-environment node
//
// Badges unlock while the app is open: a successful write to a table the reputation
// stats count signals a re-snapshot; reads and unrelated writes do not.
import { describe, expect, it, vi } from 'vitest'
import { emitReputationActivity, isReputationWrite, onReputationActivity } from '~/utils/reputationActivity'

const REST = 'https://abc.supabase.co/rest/v1'

describe('isReputationWrite', () => {
  it('flags writes to the counted tables and the publish RPC', () => {
    expect(isReputationWrite(`${REST}/profile_posts?select=*`, 'POST')).toBe(true)
    expect(isReputationWrite(`${REST}/profile_post_likes?post_id=eq.1`, 'DELETE')).toBe(true)
    expect(isReputationWrite(`${REST}/profile_follows`, 'post')).toBe(true)
    expect(isReputationWrite(`${REST}/rpc/publish_marketplace_asset`, 'POST')).toBe(true)
  })

  it('ignores reads, other tables, other RPCs and malformed URLs', () => {
    expect(isReputationWrite(`${REST}/profile_posts?select=*`, 'GET')).toBe(false)
    expect(isReputationWrite(`${REST}/profile_posts`, undefined)).toBe(false)
    expect(isReputationWrite(`${REST}/profile_posts`, 'HEAD')).toBe(false)
    expect(isReputationWrite(`${REST}/user_docs?on_conflict=user_id`, 'POST')).toBe(false)
    expect(isReputationWrite(`${REST}/rpc/community_feed`, 'POST')).toBe(false)
    expect(isReputationWrite('not a url', 'POST')).toBe(false)
  })
})

describe('reputation activity signal', () => {
  it('reaches every listener until it unsubscribes, and survives a throwing one', () => {
    const a = vi.fn()
    const off = onReputationActivity(a)
    const offBad = onReputationActivity(() => { throw new Error('boom') })
    emitReputationActivity()
    off()
    offBad()
    emitReputationActivity()
    expect(a).toHaveBeenCalledTimes(1)
  })
})
