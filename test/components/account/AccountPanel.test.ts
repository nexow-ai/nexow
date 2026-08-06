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
  it('opens on the Profile tab first, with Reputation still available', async () => {
    const wrapper = await openPanel()
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 320px')
    expect(wrapper.find('button[aria-label="Profile"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Reputation"]').exists()).toBe(true)
    // Signed-out Profile is a sign-in prompt (the panel is usually behind the auth wall).
    expect(wrapper.text()).toContain('Your profile')
  })

  it('switches to the Reputation tab and shows the signed-out upsell', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Reputation').trigger('click')
    expect(wrapper.text()).toContain('Unlock the full Nexow')
  })

  it('switches to the Plans tab and shows the pricing cards', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Plans').trigger('click')
    expect(wrapper.text()).toContain('Choose your plan')
  })

  it('switches to the Packs tab and shows token pack cards', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Packs').trigger('click')
    expect(wrapper.text()).toContain('Token Packs')
    expect(wrapper.text()).toContain('Power Chest')
  })

  it('switches to the Usage tab and shows the empty usage history', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Usage').trigger('click')
    // Fresh DB -> no events; the IndexedDB load is async, so poll for the result.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No AI usage yet'))
  })

  it('has no Messages tab — DMs moved to Community → Messages', async () => {
    const wrapper = await openPanel()
    expect(wrapper.find('button[aria-label="Messages"]').exists()).toBe(false)
  })

  it('the close button collapses the panel', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    await wrapper.find('button[aria-label="Close account"]').trigger('click')
    expect(accountOpen.value).toBe(false)
  })
})
