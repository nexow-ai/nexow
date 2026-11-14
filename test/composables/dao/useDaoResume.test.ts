// Finishing a DAO trip to the Phantom app on the page load that comes back.
//
// A phone joins and votes by leaving: the request goes to the wallet, the tab is
// replaced, and what returns is a cold load whose only memory of why it left is the
// parked reply (useSolanaWallet().linkReturn). useDao().resumeFromLink is what turns
// that reply into the thing the person did — a membership, or a vote on chain — and it
// must take ONLY its own replies: a marketplace payment coming back is not the DAO's.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { computed, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useDao, __resetDaoForTests } from '~/composables/dao/useDao'
import { base58 } from '~/marketplace/solana'
import type { PhantomReturn } from '~/marketplace/phantomLink'

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => '00000000-0000-4000-8000-000000000001')
}))

const calls: { url: string; body: unknown }[] = []
const fetchMock = vi.fn(async (url: string, opts?: { body?: unknown }): Promise<unknown> => {
  calls.push({ url, body: opts?.body })
  if (url === '/api/dao/members/link') return { linked: true, wallet: 'W1', mintedWeight: 3, targetWeight: 3 }
  return {}
})
vi.stubGlobal('$fetch', fetchMock)

type Dao = ReturnType<typeof useDao>
let dao: Dao | null = null
async function api(): Promise<Dao> {
  if (dao) return dao
  await mountSuspended(defineComponent({
    setup() {
      dao = useDao()
      return () => null
    }
  }))
  return dao!
}

function park(reply: PhantomReturn | null) {
  useState<PhantomReturn | null>('nexow-phantom-return').value = reply
}

describe('useDao — coming back from the Phantom app', () => {
  beforeEach(() => {
    __resetDaoForTests()
    calls.length = 0
    fetchMock.mockClear()
    park(null)
  })

  it('makes the signature the next tap once a join trip comes back linked', async () => {
    const d = await api()
    park({ action: 'connect', intent: { action: 'connect', at: Date.now(), resume: 'daoJoin' }, address: 'W1' })

    expect((await d.resumeFromLink()).outcome).toBe('continue')
    expect(d.linkPending.value).toBe(true)
    // Consumed: a second reader must not act on it again.
    expect(useState('nexow-phantom-return').value).toBeNull()
    expect(calls).toHaveLength(0)
  })

  it('files the membership signature it came back with', async () => {
    const d = await api()
    park({ action: 'daoJoin', intent: { action: 'daoJoin', at: Date.now(), wallet: 'W1', version: 1 }, signature: 'SIG58' })

    expect((await d.resumeFromLink()).outcome).toBe('joined')
    expect(calls[0]).toEqual({ url: '/api/dao/members/link', body: { wallet: 'W1', signature: 'SIG58' } })
    expect(d.membership.value?.linked).toBe(true)
  })

  it('hands the signed vote to the server as base64, and says which ballot it was', async () => {
    const d = await api()
    const signed = new Uint8Array([1, 2, 3, 250, 251, 252])
    park({
      action: 'daoVote',
      intent: { action: 'daoVote', at: Date.now(), wallet: 'W1', proposalId: 'p9', voteId: 'v9', choice: 'approve' },
      transaction: base58(signed)
    })

    const result = await d.resumeFromLink()
    expect(result).toEqual({ outcome: 'voted', proposalId: 'p9' })
    const submit = calls.find(c => c.url === '/api/dao/votes/submit')
    expect(submit?.body).toEqual({ voteId: 'v9', transaction: btoa(String.fromCharCode(...signed)) })
  })

  it('treats a dismissed approval as a change of mind, not a failure', async () => {
    const d = await api()
    park({ action: 'daoJoin', intent: { action: 'daoJoin', at: Date.now(), wallet: 'W1' }, error: 'rejected' })

    expect((await d.resumeFromLink()).outcome).toBe('rejected')
    expect(calls).toHaveLength(0)
  })

  it('leaves another surface’s reply alone', async () => {
    const d = await api()
    const payment: PhantomReturn = { action: 'pay', intent: { action: 'pay', at: Date.now(), orderId: 'o1' }, signature: 'PAYSIG' }
    park(payment)

    expect((await d.resumeFromLink()).outcome).toBe('none')
    expect(useState('nexow-phantom-return').value).toEqual(payment)
    expect(calls).toHaveLength(0)
  })
})
