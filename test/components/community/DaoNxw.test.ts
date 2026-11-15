// The NXW minting panel: what's been minted and how far into the 10M cap, the supply
// over time as a line chart, the mint (what you pay → what you get, one button), the
// devnet faucet — and an honest "not live here" when the deployment has no NXW mint.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { computed } from 'vue'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import Nxw from '~/components/community/dao/Nxw.vue'
import { __resetNxwForTests } from '~/composables/dao/useNxw'

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => '00000000-0000-4000-8000-000000000001')
}))
;(globalThis as unknown as { phantom: unknown }).phantom = {
  solana: { isPhantom: true, isConnected: false, publicKey: null, on() {}, off() {}, removeListener() {}, connect: vi.fn(), disconnect: vi.fn() }
}

enableAutoUnmount(afterEach)
afterEach(() => __resetNxwForTests())

let live = true
let priceSol: number | null = null
const ME = 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE'
const t0 = Date.parse('2026-11-10T00:00:00Z')
registerEndpoint('/api/dao/nxw', () => ({
  live, cluster: 'devnet', mint: live ? 'ECtrHxWeimfuuU11uAStWBbTDcbR1TzYZAzUgteQzNA6' : null,
  priceUsdc: 1, cap: 10_000_000, maxPerMint: 10_000, decimals: 6, faucetUsdc: 100,
  supply: live ? 870 : 0,
  history: live ? [{ t: t0, value: 0 }, { t: t0 + 1, value: 250 }, { t: t0 + 2, value: 370 }, { t: t0 + 3, value: 870 }] : [],
  recent: live ? [{ signature: 's3', t: t0 + 3, amount: 500, wallet: 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE' }] : [],
  mintCount: live ? 3 : 0,
  holders: live
    ? [
        { userId: 'u1', username: 'ada', avatarUrl: null, wallet: 'AdaW1111111111111111111111111111111111111111', amount: 500 },
        { userId: null, username: null, avatarUrl: null, wallet: ME, amount: 370 }
      ]
    : [],
  priceSol
}))

async function mount() {
  const wrapper = await mountSuspended(Nxw)
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
  return wrapper
}

describe('the NXW minting panel', () => {
  afterEach(() => {
    priceSol = null
    useSolanaWallet().address.value = null
  })

  it('shows the biggest holders, by name when they are members, and marks your wallet', async () => {
    live = true
    useSolanaWallet().address.value = ME
    const wrapper = await mount()

    const rows = await vi.waitFor(() => {
      const r = wrapper.findAll('[data-testid="dao-nxw-holders"] li')
      expect(r).toHaveLength(2)
      return r
    })
    expect(rows[0]!.text()).toContain('@ada')
    expect(rows[0]!.text()).toContain('500')
    expect(rows[1]!.text()).toContain('You')
  })

  it('offers paying in SOL only when there is a SOL price, and quotes it', async () => {
    live = true
    let wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-nxw-mint"]').exists()).toBe(true))
    expect(wrapper.find('[data-testid="dao-nxw-currency"]').exists()).toBe(false)
    wrapper.unmount()
    __resetNxwForTests()

    priceSol = 0.0071
    wrapper = await mount()
    const sol = await vi.waitFor(() => {
      const b = wrapper.findAll('[data-testid="dao-nxw-currency"] button').filter(x => !x.element.closest('[aria-hidden="true"]') && x.text() === 'SOL')
      expect(b).toHaveLength(1)
      return b[0]!
    })
    await sol.trigger('click')

    // 100 NXW × 0.0071 SOL each.
    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-nxw-pay"]').text()).toBe('≈ 0.71 SOL'))
    // Devnet SOL comes from the Solana faucet, not ours.
    expect(wrapper.text()).toContain('Get devnet SOL')
  })

  it('leads with what has been minted, charts it over time and offers the mint', async () => {
    live = true
    const wrapper = await mount()

    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-nxw-supply"]').text()).toContain('870'))
    expect(wrapper.find('[data-testid="dao-nxw-history"] svg[role="img"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="dao-nxw-mint"]').text()).toContain('Mint 100 NXW')
    // What you pay and what you get, before you press anything.
    expect(wrapper.text()).toContain('100 USDC')
    // Devnet: the faucet for test USDC.
    expect(wrapper.text()).toContain('Get 100 USDC')
    expect(wrapper.text()).toContain('+500')
  })

  it('says minting is not live when the deployment has no NXW mint', async () => {
    live = false
    const wrapper = await mount()

    expect(wrapper.text()).toContain('NXW minting isn’t live here')
    expect(wrapper.find('[data-testid="dao-nxw-mint"]').exists()).toBe(false)
  })
})
