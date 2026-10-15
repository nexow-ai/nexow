// The catalog's two secondary filter groups — Connectivity and Region. They cut
// across every venue kind, so they are offered on any tab where they can actually
// split the list, and hidden where they cannot.

import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsCatalog from '~/components/connections/ConnectionsCatalog.vue'
import { filterCatalog, type ConnectionsTab } from '~/connections/connectionCatalog'

// VueWrapper, not `Awaited<ReturnType<typeof mountSuspended>>`: mountSuspended is
// generic, so naming it without a type argument resolves the wrapper to `any` and
// every findAll callback below silently becomes an implicit-any parameter.
type Wrapper = VueWrapper

async function mount(tab: ConnectionsTab): Promise<Wrapper> {
  const wrapper = await mountSuspended(ConnectionsCatalog, { props: { tab } })
  await flushPromises()
  await nextTick()
  await settled(wrapper)
  return wrapper
}

/** Facet group titles, in render order. */
const groupTitles = (w: Wrapper) => w.findAll('details summary').map((s) => s.text().trim())

function group(w: Wrapper, title: string) {
  return w.findAll('details').find((d) => d.find('summary').text().includes(title))
}

/** Click a chip inside a named facet group. */
async function clickFacetChip(w: Wrapper, groupTitle: string, label: string) {
  const g = group(w, groupTitle)
  expect(g, `no ${groupTitle} group`).toBeTruthy()
  const chip = g!.findAll('button').find((b) => b.text().trim() === label)
  expect(chip, `no ${label} chip in ${groupTitle}`).toBeTruthy()
  await chip!.trigger('click')
  await nextTick()
  await settled(w)
}

const venueCount = (w: Wrapper) => w.findAll('.venue-card').length

// The cards mount in idle batches (a slice apart, 80ms deadline each); a count means
// the whole result set, so let the batches land first.
async function settled(w: Wrapper) {
  for (let i = 0; i < 40; i++) {
    const n = venueCount(w)
    await new Promise((r) => setTimeout(r, 100))
    await nextTick()
    if (venueCount(w) === n) return
  }
}

describe('catalog secondary facets', () => {
  it('offers Connectivity and Region on the Markets tab', async () => {
    const wrapper = await mount('finance')
    const titles = groupTitles(wrapper)
    expect(titles.some((t) => t.includes('Connectivity'))).toBe(true)
    expect(titles.some((t) => t.includes('Region'))).toBe(true)
    // The existing primary groups are untouched.
    expect(titles.some((t) => t.includes('Provider type'))).toBe(true)
    expect(titles.some((t) => t.includes('Capability'))).toBe(true)
  })

  it('hides Region on the Databases tab, where every venue is global', async () => {
    const wrapper = await mount('data')
    const titles = groupTitles(wrapper)
    expect(titles.some((t) => t.includes('Region'))).toBe(false)
    // Databases still differ by transport, so that group stays.
    expect(titles.some((t) => t.includes('Connectivity'))).toBe(true)
  })

  it('narrows the venue list by transport', async () => {
    const wrapper = await mount('finance')
    const before = venueCount(wrapper)
    expect(before).toBeGreaterThan(0)

    await clickFacetChip(wrapper, 'Connectivity', 'WebSocket')
    const after = venueCount(wrapper)
    expect(after).toBeGreaterThan(0)
    expect(after).toBeLessThan(before)
    expect(after).toBe(filterCatalog({ tab: 'finance', connectivity: ['websocket'] }).length)
  })

  it('stacks region on top of transport', async () => {
    const wrapper = await mount('finance')
    await clickFacetChip(wrapper, 'Connectivity', 'WebSocket')
    const wsOnly = venueCount(wrapper)

    await clickFacetChip(wrapper, 'Region', 'US')
    expect(venueCount(wrapper)).toBe(
      filterCatalog({ tab: 'finance', connectivity: ['websocket'], regions: ['US'] }).length
    )
    expect(venueCount(wrapper)).toBeLessThan(wsOnly)
  })

  it('unions multiple values within one group', async () => {
    const wrapper = await mount('finance')
    await clickFacetChip(wrapper, 'Connectivity', 'WebSocket')
    await clickFacetChip(wrapper, 'Connectivity', 'FIX')
    // ANY-match: a venue speaking either transport qualifies, so adding a second
    // chip can only widen the result — never narrow it.
    expect(venueCount(wrapper)).toBe(
      filterCatalog({ tab: 'finance', connectivity: ['websocket', 'fix'] }).length
    )
    expect(venueCount(wrapper)).toBeGreaterThanOrEqual(
      filterCatalog({ tab: 'finance', connectivity: ['websocket'] }).length
    )
  })

  it('drops the capability group on Wallets, where it is a single dead chip', async () => {
    // Every wallet has `wallet_tracking` and nothing else — one chip that filters
    // nothing. Other tabs have two or more capabilities and keep the group.
    const wallets = await mount('wallets')
    expect(groupTitles(wallets).some((t) => t.includes('Capability'))).toBe(false)

    const data = await mount('data')
    expect(groupTitles(data).some((t) => t.includes('Capability'))).toBe(true)
  })

  it('offers Network and Wallet type on the Wallets tab', async () => {
    const wrapper = await mount('wallets')
    const titles = groupTitles(wrapper)
    expect(titles.some((t) => t.includes('Network'))).toBe(true)
    expect(titles.some((t) => t.includes('Wallet type'))).toBe(true)
  })

  it('narrows wallets to the Solana one by network', async () => {
    const wrapper = await mount('wallets')
    const before = venueCount(wrapper)
    expect(before).toBeGreaterThan(1)

    await clickFacetChip(wrapper, 'Network', 'Solana')
    expect(venueCount(wrapper)).toBe(filterCatalog({ tab: 'wallets', chains: ['solana'] }).length)
    expect(wrapper.text()).toContain('Phantom')
  })

  it('narrows wallets to the hardware ones by type', async () => {
    const wrapper = await mount('wallets')
    await clickFacetChip(wrapper, 'Wallet type', 'Hardware')
    expect(venueCount(wrapper)).toBe(2)
    expect(wrapper.text()).toContain('Ledger')
    expect(wrapper.text()).toContain('Trezor')
  })

  it('disables the chips an impossible combination would leave empty', async () => {
    const wrapper = await mount('wallets')
    await clickFacetChip(wrapper, 'Wallet type', 'Hardware')
    // No hardware wallet reaches Cosmos, so that chip must go disabled rather
    // than letting the user click into an empty list.
    const network = group(wrapper, 'Network')!
    const cosmos = network.findAll('button').find((b) => b.text().trim() === 'Cosmos')
    expect(cosmos!.attributes('disabled')).toBeDefined()
    const ethereum = network.findAll('button').find((b) => b.text().trim() === 'Ethereum')
    expect(ethereum!.attributes('disabled')).toBeUndefined()
  })

  it('clears the secondary selections with the rest of the filters', async () => {
    const wrapper = await mount('finance')
    const all = venueCount(wrapper)
    await clickFacetChip(wrapper, 'Region', 'US')
    expect(venueCount(wrapper)).toBeLessThan(all)

    const clear = wrapper.findAll('button').find((b) => b.text().trim() === 'Clear')
    await clear!.trigger('click')
    await nextTick()
    await settled(wrapper)
    expect(venueCount(wrapper)).toBe(all)
  })
})
