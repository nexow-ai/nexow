// Forwarding a post is an ordinary message carrying its link: one RPC per target,
// direct messages to friends and group messages to groups.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const rpc = vi.hoisted(() => vi.fn())
mockNuxtImport('useSupabaseClient', () => () => ({ rpc }))

beforeEach(() => rpc.mockReset())

describe('forwardBody', () => {
  it('puts the note first and the link on its own line', async () => {
    const { forwardBody } = await import('~/composables/community/useForwardPost')
    expect(forwardBody('https://x.nexow.ai/p/1', '  look  ')).toBe('look\nhttps://x.nexow.ai/p/1')
    expect(forwardBody('https://x.nexow.ai/p/1', ' ')).toBe('https://x.nexow.ai/p/1')
  })
})

describe('useForwardPost', () => {
  it('sends a direct message to each friend and a group message to each group, and counts failures', async () => {
    rpc.mockImplementation(async (_fn: string, args?: Record<string, unknown>) => ({ error: args?.p_group === 'g-bad' ? { message: 'no' } : null }))
    const { useForwardPost } = await import('~/composables/community/useForwardPost')
    const forward = useForwardPost()
    forward.openForward({ url: 'https://x.nexow.ai/p/9', preview: 'Hello' })
    expect(forward.open.value).toBe(true)
    const result = await forward.send([{ kind: 'friend', id: 'u-1' }, { kind: 'group', id: 'g-1' }, { kind: 'group', id: 'g-bad' }], 'for you')
    expect(result).toEqual({ sent: 2, failed: 1 })
    expect(rpc).toHaveBeenCalledWith('send_direct_message', { p_recipient: 'u-1', p_body: 'for you\nhttps://x.nexow.ai/p/9' })
    expect(rpc).toHaveBeenCalledWith('send_dm_group_message', { p_group: 'g-1', p_body: 'for you\nhttps://x.nexow.ai/p/9' })
  })

  it('sends nothing without a payload or a target', async () => {
    const { useForwardPost } = await import('~/composables/community/useForwardPost')
    expect(await useForwardPost().send([], 'x')).toEqual({ sent: 0, failed: 0 })
    expect(rpc).not.toHaveBeenCalled()
  })
})
