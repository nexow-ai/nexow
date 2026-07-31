// Search reaches across every tab: the panel-level query also surfaces matches
// living on the other tabs, grouped under "In other tabs".

import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConnectionsCatalog from '~/components/connections/ConnectionsCatalog.vue'
import { getVenue, type ConnectionsTab } from '~/connections/connectionCatalog'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'

type Wrapper = Awaited<ReturnType<typeof mountSuspended>>

async function mount(tab: ConnectionsTab): Promise<Wrapper> {
  const wrapper = await mountSuspended(ConnectionsCatalog, { props: { tab } })
  await flushPromises()
  await nextTick()
  return wrapper
}

// The search input lives in the panel header (it spans every tab); the catalog
// consumes the shared panel state, so tests drive that state directly.
async function setSearch(value: string) {
  useConnectionsPanel().connectionsSearch.value = value
  await nextTick()
}

describe('catalog cross-tab search', () => {
  beforeEach(() => {
    useConnectionsPanel().connectionsSearch.value = ''
  })

  it('surfaces a wallet match while browsing the Markets tab', async () => {
    const metamask = getVenue('metamask')
    expect(metamask).toBeTruthy()

    const wrapper = await mount('finance')
    await setSearch('metamask')

    expect(wrapper.text()).toContain('In other tabs')
    expect(wrapper.text()).toContain('Wallets')
    expect(wrapper.text()).toContain(metamask!.name)
    // Nothing on Markets matches, so the in-tab list explains itself without
    // showing the full empty state (the cross-tab results ARE the results).
    expect(wrapper.text()).toContain('No connectors match in this tab.')
    expect(wrapper.text()).not.toContain('loosen them or clear')
  })

  it('shows no cross-tab section without a search query', async () => {
    const wrapper = await mount('finance')
    expect(wrapper.text()).not.toContain('In other tabs')
  })

  it('keeps the full empty state when nothing matches anywhere', async () => {
    const wrapper = await mount('finance')
    await setSearch('zzzzz-nothing-matches-this')
    expect(wrapper.text()).not.toContain('In other tabs')
    expect(wrapper.text()).toContain('No connectors match')
  })
})
