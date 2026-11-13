// Joining the DAO from a desktop wallet: a wallet that didn't connect must say so (not
// pass as a cancel, which the UI keeps quiet about), a real cancel stays a cancel, and
// two taps share ONE connect request instead of the second returning nothing.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { computed, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useDao, __resetDaoForTests } from '~/composables/dao/useDao'
import { PayError } from '~/marketplace/solana'

const sign = vi.hoisted(() => ({
  message: vi.fn(),
  memo: vi.fn()
}))
vi.mock('~/marketplace/solana', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/marketplace/solana')>()),
  signMessageWithPhantom: sign.message,
  signMemoProofWithPhantom: sign.memo
}))
const posted: unknown[] = []
vi.stubGlobal('$fetch', vi.fn(async (_url: string, opts?: { body?: unknown }) => {
  posted.push(opts?.body)
  return { linked: true, wallet: 'W', mintedWeight: 3, targetWeight: 3 }
}))

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => '00000000-0000-4000-8000-000000000001')
}))

const ADDRESS = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const connect = vi.fn()
;(globalThis as unknown as { phantom: unknown }).phantom = {
  solana: { isPhantom: true, isConnected: false, publicKey: null, on() {}, off() {}, removeListener() {}, connect, disconnect: vi.fn() }
}

type Api = { dao: ReturnType<typeof useDao>; wallet: ReturnType<typeof useSolanaWallet> }
let api: Api | null = null
async function mount(): Promise<Api> {
  if (api) return api
  await mountSuspended(defineComponent({
    setup() {
      api = { dao: useDao(), wallet: useSolanaWallet() }
      return () => null
    }
  }))
  return api!
}

describe('joining from a desktop wallet', () => {
  beforeEach(async () => {
    __resetDaoForTests()
    connect.mockReset()
    sign.message.mockReset()
    sign.memo.mockReset()
    posted.length = 0
    const { wallet } = await mount()
    wallet.address.value = null
    wallet.error.value = null
    useState<boolean>('nexow-wallet-installed').value = true
    useState<boolean>('nexow-wallet-mobile').value = false
  })

  it('says the wallet did not connect, instead of passing it off as a cancel', async () => {
    const { dao } = await mount()
    connect.mockRejectedValue(new Error('Unexpected error'))

    expect(await dao.join()).toBe('wallet_connect_failed')
  })

  it('keeps a real cancel a cancel', async () => {
    const { dao } = await mount()
    connect.mockRejectedValue(Object.assign(new Error('User rejected the request.'), { code: 4001 }))

    expect(await dao.join()).toBe('rejected')
  })

  it('shares one connect request between two taps', async () => {
    const { wallet } = await mount()
    let resolve!: (v: unknown) => void
    connect.mockReturnValue(new Promise((r) => { resolve = r }))

    const first = wallet.connect()
    const second = wallet.connect()
    resolve({ publicKey: { toBase58: () => ADDRESS } })

    expect(await first).toBe(ADDRESS)
    expect(await second).toBe(ADDRESS)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  // Phantom's "Unexpected error" on signMessage (and Ledger accounts, which can't sign
  // a plain message) used to end the join at "Something went wrong".
  it('proves the wallet with a memo transaction when the message signature fails', async () => {
    const { dao } = await mount()
    connect.mockResolvedValue({ publicKey: { toBase58: () => ADDRESS } })
    sign.message.mockRejectedValue(new PayError('failed', 'Unexpected error'))
    sign.memo.mockResolvedValue('SIGNED_MEMO_TX')

    expect(await dao.join()).toBeNull()
    expect(sign.memo).toHaveBeenCalledWith(expect.stringContaining(`Wallet: ${ADDRESS}`), ADDRESS)
    expect(posted.at(-1)).toEqual({ wallet: ADDRESS, transaction: 'SIGNED_MEMO_TX' })
  })

  it('does not fall back when the person cancels the signature', async () => {
    const { dao } = await mount()
    connect.mockResolvedValue({ publicKey: { toBase58: () => ADDRESS } })
    sign.message.mockRejectedValue(new PayError('rejected'))

    expect(await dao.join()).toBe('rejected')
    expect(sign.memo).not.toHaveBeenCalled()
  })
})
