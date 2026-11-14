// The wallet picker: Solflare, Phantom, MetaMask… found through the Wallet Standard,
// picked by the person, and then the ONE wallet every DAO signature goes through.
//
// Wallets here are stand-ins that register the way real extensions do (the
// `wallet-standard:register-wallet` event); the legacy Phantom provider is present too,
// so a test can prove the picked wallet is used INSTEAD of it.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { computed, defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useDao, __resetDaoForTests } from '~/composables/dao/useDao'
import { registerWalletPickerHost, __resetWalletPickerForTests } from '~/composables/wallet/useWalletPicker'
import { __resetWalletDiscoveryForTests, setWalletCluster, type StandardWallet } from '~/wallet/standard'
import { signTransactionsWithWallet } from '~/marketplace/solana'

const posted: Record<string, unknown>[] = []
vi.stubGlobal('$fetch', vi.fn(async (_url: string, opts?: { body?: Record<string, unknown> }) => {
  if (opts?.body) posted.push(opts.body)
  return { linked: true, wallet: 'W', mintedWeight: 3, targetWeight: 3 }
}))

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => '00000000-0000-4000-8000-000000000001')
}))

const phantomConnect = vi.fn()
;(globalThis as unknown as { phantom: unknown }).phantom = {
  solana: { isPhantom: true, isConnected: false, publicKey: null, on() {}, off() {}, removeListener() {}, connect: phantomConnect, disconnect: vi.fn() }
}

const SOLFLARE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const METAMASK = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

function fakeWallet(name: string, opts: { address?: string | null; chains?: string[] } = {}) {
  const address = opts.address === undefined ? SOLFLARE : opts.address
  const account = address ? { address, publicKey: new Uint8Array(32), chains: ['solana:mainnet', 'solana:devnet'], features: [] } : null
  const wallet = {
    version: '1.0.0',
    name,
    icon: 'data:image/svg+xml,<svg/>',
    chains: opts.chains ?? ['solana:mainnet', 'solana:devnet'],
    accounts: [] as unknown[],
    features: {
      'standard:connect': {
        version: '1.0.0',
        connect: vi.fn(async (input?: { silent?: boolean }) => {
          if (!input?.silent && account) wallet.accounts = [account]
          return { accounts: wallet.accounts }
        })
      },
      'standard:disconnect': { version: '1.0.0', disconnect: vi.fn(async () => {}) },
      'solana:signMessage': {
        version: '1.0.0',
        signMessage: vi.fn(async (input: { account: { address: string }; message: Uint8Array }) => [{ signedMessage: input.message, signature: new Uint8Array(64).fill(7) }])
      },
      'solana:signTransaction': {
        version: '1.0.0',
        signTransaction: vi.fn(async (input: { transaction: Uint8Array }) => [{ signedTransaction: new Uint8Array([...input.transaction, 9]) }])
      }
    }
  }
  return wallet
}

function install(...wallets: ReturnType<typeof fakeWallet>[]): void {
  window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', {
    detail: ({ register }: { register: (...w: StandardWallet[]) => void }) => register(...(wallets as unknown as StandardWallet[]))
  }))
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

describe('the wallet picker', () => {
  let unhost: () => void = () => {}

  beforeEach(async () => {
    unhost()
    __resetDaoForTests()
    __resetWalletPickerForTests()
    __resetWalletDiscoveryForTests()
    localStorage.clear()
    phantomConnect.mockReset()
    posted.length = 0
    const { wallet } = await mount()
    wallet.address.value = null
    wallet.error.value = null
    useState<boolean>('nexow-wallet-installed').value = true
    useState<boolean>('nexow-wallet-mobile').value = false
    unhost = registerWalletPickerHost()
  })

  it('lists the Solana wallets installed, Solflare first, and skips non-Solana twins', () => {
    const picker = useWalletPicker()
    install(
      fakeWallet('Phantom'),
      // MetaMask registers a Bitcoin wallet under the same name.
      fakeWallet('MetaMask', { chains: ['bip122:000000000019d6689c085ae165831e93'] }),
      fakeWallet('MetaMask', { address: METAMASK }),
      fakeWallet('Solflare')
    )

    expect(picker.wallets.value.map(w => w.name)).toEqual(['Solflare', 'Phantom', 'MetaMask'])
  })

  it('joins with the wallet the person picks — it signs, Phantom is never asked', async () => {
    const { dao } = await mount()
    const picker = useWalletPicker()
    const solflare = fakeWallet('Solflare')
    install(fakeWallet('Phantom', { address: METAMASK }), solflare)

    const joined = dao.join()
    await vi.waitFor(() => expect(picker.open.value).toBe(true))
    await picker.choose(picker.wallets.value[0]!)

    expect(await joined).toBeNull()
    expect(picker.open.value).toBe(false)
    expect(picker.active.value).toMatchObject({ name: 'Solflare', address: SOLFLARE })
    const signed = solflare.features['solana:signMessage'].signMessage.mock.calls[0]![0]
    expect(signed.account.address).toBe(SOLFLARE)
    expect(new TextDecoder().decode(signed.message)).toContain(SOLFLARE)
    expect(posted.at(-1)).toMatchObject({ wallet: SOLFLARE, signature: expect.any(String) })
    expect(phantomConnect).not.toHaveBeenCalled()
  })

  it('treats closing the picker as a cancel, not a failure', async () => {
    const { dao } = await mount()
    const picker = useWalletPicker()
    install(fakeWallet('Solflare'))

    const joined = dao.join()
    await vi.waitFor(() => expect(picker.open.value).toBe(true))
    picker.close()

    expect(await joined).toBe('rejected')
    expect(phantomConnect).not.toHaveBeenCalled()
  })

  it('says so when MetaMask has no Solana account, and keeps the picker open', async () => {
    const picker = useWalletPicker()
    const metamask = fakeWallet('MetaMask', { address: null })
    install(metamask)

    void picker.pick()
    await picker.choose(picker.wallets.value[0]!)

    expect(picker.error.value).toMatchObject({ wallet: 'MetaMask', code: 'no_account' })
    expect(picker.open.value).toBe(true)
    picker.close()
  })

  it('signs DAO transactions with the picked wallet, for the DAO’s cluster', async () => {
    const picker = useWalletPicker()
    const solflare = fakeWallet('Solflare')
    install(solflare)
    setWalletCluster('devnet')

    void picker.pick()
    await picker.choose(picker.wallets.value[0]!)
    const [signed] = await signTransactionsWithWallet([btoa(String.fromCharCode(1, 2, 3))])

    const call = solflare.features['solana:signTransaction'].signTransaction.mock.calls[0]![0] as { chain: string; transaction: Uint8Array }
    expect(call.chain).toBe('solana:devnet')
    expect([...call.transaction]).toEqual([1, 2, 3])
    expect(signed).toBe(btoa(String.fromCharCode(1, 2, 3, 9)))
  })

  it('on devnet, lists mainnet-only wallets last, badges them, and signs without a chain', async () => {
    setWalletCluster('devnet')
    const picker = useWalletPicker()
    const trust = fakeWallet('Trust', { chains: ['solana:mainnet'] })
    install(trust, fakeWallet('Phantom', { address: METAMASK }))

    expect(picker.wallets.value.map(w => w.name)).toEqual(['Phantom', 'Trust'])
    expect(picker.mainnetOnly(picker.wallets.value[1]!)).toBe(true)
    expect(picker.mainnetOnly(picker.wallets.value[0]!)).toBe(false)

    void picker.pick()
    await picker.choose(picker.wallets.value[1]!)
    await signTransactionsWithWallet([btoa(String.fromCharCode(4, 5))])

    // Telling Trust "devnet" would be refused; the bytes are the same on any cluster.
    const call = trust.features['solana:signTransaction'].signTransaction.mock.calls[0]![0] as Record<string, unknown>
    expect(call).not.toHaveProperty('chain')
  })

  it('reconnects the wallet picked last time without a prompt', async () => {
    const solflare = fakeWallet('Solflare')
    // The extension still exposes the account the page was given last visit.
    solflare.accounts = [{ address: SOLFLARE, publicKey: new Uint8Array(32), chains: ['solana:devnet'], features: [] }]
    localStorage.setItem('nexow:wallet', `Solflare:${SOLFLARE}`)
    const picker = useWalletPicker()

    install(solflare)

    await vi.waitFor(() => expect(picker.active.value).toMatchObject({ name: 'Solflare', address: SOLFLARE }))
    expect(solflare.features['standard:connect'].connect).not.toHaveBeenCalled()
    expect(useSolanaWallet().address.value).toBe(SOLFLARE)
  })
})
