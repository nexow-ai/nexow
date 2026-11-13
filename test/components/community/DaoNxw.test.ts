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
const t0 = Date.parse('2026-11-10T00:00:00Z')
registerEndpoint('/api/dao/nxw', () => ({
  live, cluster: 'devnet', mint: live ? 'ECtrHxWeimfuuU11uAStWBbTDcbR1TzYZAzUgteQzNA6' : null,
  priceUsdc: 1, cap: 10_000_000, maxPerMint: 10_000, decimals: 6, faucetUsdc: 100,
  supply: live ? 870 : 0,
  history: live ? [{ t: t0, value: 0 }, { t: t0 + 1, value: 250 }, { t: t0 + 2, value: 370 }, { t: t0 + 3, value: 870 }] : [],
  recent: live ? [{ signature: 's3', t: t0 + 3, amount: 500, wallet: 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE' }] : [],
  mintCount: live ? 3 : 0
}))

async function mount() {
  const wrapper = await mountSuspended(Nxw)
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
  return wrapper
}

describe('the NXW minting panel', () => {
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
