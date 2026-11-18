// @vitest-environment node
//
// Ringing a callee's other devices: one push per INVITED participant when a call is new and
// ringing; nothing for a rejoined call, a non-ringing one, or garbage. Never throws.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const push = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('~~/server/utils/pushSender', () => ({ pushToUser: push }))
vi.mock('~~/server/utils/webBrowserMemory', () => ({
  afterResponse: (_e: unknown, work: () => Promise<unknown>) => work().then(() => undefined, () => undefined)
}))
const tables = vi.hoisted(() => ({ invited: [{ user_id: 'b' }, { user_id: 'c' }] as { user_id: string }[], caller: { display_name: 'Ana', username: 'ana' } as unknown }))
vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: tables.caller }),
        then: (res: (v: unknown) => void) => res({ data: table === 'call_participants' ? tables.invited : null })
      }
      return chain
    }
  })
}))

const { ringCalleesByPush } = await import('~~/server/utils/callPush')
const CALL = '33333333-3333-4333-8333-333333333333'
const ev = {} as never
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => push.mockClear())

describe('ringCalleesByPush', () => {
  it('pushes every invited participant, naming the caller and the media', async () => {
    ringCalleesByPush(ev, { id: CALL, status: 'ringing', media: 'video', existing: false }, 'a')
    await flush()
    expect(push).toHaveBeenCalledTimes(2)
    expect(push).toHaveBeenCalledWith(expect.anything(), 'b', expect.objectContaining({
      title: 'Ana is video calling you', topic: 'messages', category: 'messages', url: `/?account=messages&call=${CALL}`, data: expect.objectContaining({ callId: CALL, kind: 'call' })
    }), ev)
  })

  it('stays quiet for a rejoined call, a call that is not ringing, or junk', async () => {
    ringCalleesByPush(ev, { id: CALL, status: 'ringing', existing: true }, 'a')
    ringCalleesByPush(ev, { id: CALL, status: 'active' }, 'a')
    ringCalleesByPush(ev, null, 'a')
    ringCalleesByPush(ev, { status: 'ringing' }, 'a')
    await flush()
    expect(push).not.toHaveBeenCalled()
  })

  it('does not throw when a push fails', async () => {
    push.mockRejectedValueOnce(new Error('fcm down'))
    expect(() => ringCalleesByPush(ev, { id: CALL, status: 'ringing', media: 'audio' }, 'a')).not.toThrow()
    await flush()
  })
})
