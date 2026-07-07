import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AccountPanel from '~/components/account/AccountPanel.vue'
import { useAccount } from '~/composables/ui-chrome/useAccount'

async function openPanel() {
  const { accountOpen } = useAccount()
  accountOpen.value = true
  return mountSuspended(AccountPanel)
}

/** The tab bar's button whose label matches (SegmentedControl renders UButtons). */
function tabButton(wrapper: Awaited<ReturnType<typeof openPanel>>, label: string) {
  const btn = wrapper.findAll('button').find((b) => b.text() === label)
  if (!btn) throw new Error(`tab button "${label}" not found`)
  return btn
}

describe('AccountPanel', () => {
  it('opens on the Profile tab with the signed-out upsell', async () => {
    const wrapper = await openPanel()
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 320px')
    expect(wrapper.text()).toContain('Unlock the full Nexow')
  })

  it('switches to the Usage tab and shows the empty usage history', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Usage').trigger('click')
    // Fresh DB -> no events; the IndexedDB load is async, so poll for the result.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No AI usage yet'))
    expect(wrapper.text()).not.toContain('Unlock the full Nexow')
  })

  it('switches to the Plans tab and shows the coming soon placeholder', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Plans').trigger('click')
    expect(wrapper.text()).toContain('Plans coming soon.')
  })

  it('does not show Security in the tab bar when signed out', async () => {
    const wrapper = await openPanel()
    expect(() => tabButton(wrapper, 'Security')).toThrow()
  })

  it('the close button collapses the panel', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    await wrapper.find('button[aria-label="Close account"]').trigger('click')
    expect(accountOpen.value).toBe(false)
  })
})
