import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AccountPanel from '~/components/account/AccountPanel.vue'
import { useAccount } from '~/composables/ui-chrome/useAccount'

async function openPanel() {
  const { accountOpen } = useAccount()
  accountOpen.value = true
  return mountSuspended(AccountPanel)
}

/** The tab bar's button whose aria-label matches (fill mode renders icon-only tabs). */
function tabButton(wrapper: Awaited<ReturnType<typeof openPanel>>, label: string) {
  const btn = wrapper.find(`button[aria-label="${label}"]`)
  if (!btn.exists()) throw new Error(`tab button "${label}" not found`)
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

  it('switches to the Plans tab and shows the pricing cards', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Plans').trigger('click')
    expect(wrapper.text()).toContain('Choose your plan')
  })

  it('shows the Security tab when signed out', async () => {
    const wrapper = await openPanel()
    expect(tabButton(wrapper, 'Security').exists()).toBe(true)
    await tabButton(wrapper, 'Security').trigger('click')
    expect(wrapper.text()).toContain('Sign in to manage your account.')
  })

  it('the close button collapses the panel', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    await wrapper.find('button[aria-label="Close account"]').trigger('click')
    expect(accountOpen.value).toBe(false)
  })
})
