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

  it('switches to the Plans tab and shows Plans / Packs / Billing subtabs', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Plans').trigger('click')
    expect(wrapper.find('button[aria-label="Plans"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Packs"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Billing"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Choose your plan')
  })

  it('opens Packs from the Plans subtab and shows token pack cards', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Plans').trigger('click')
    await tabButton(wrapper, 'Packs').trigger('click')
    expect(wrapper.text()).toContain('Token Packs')
    expect(wrapper.text()).toContain('Power Chest')
  })

  it('has no top-level Packs tab — packs live under Plans now', async () => {
    useAccount().accountTab.value = 'profile'
    const wrapper = await openPanel()
    expect(wrapper.find('button[aria-label="Packs"]').exists()).toBe(false)
  })

  it('switches to the Usage tab and shows the empty usage history', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Usage').trigger('click')
    // Fresh DB -> no events; the IndexedDB load is async, so poll for the result.
    await vi.waitFor(() => expect(wrapper.text()).toContain('No AI usage yet'))
  })

  it('switches to the Inbox tab and offers its Requests and Saved subtabs', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Inbox').trigger('click')
    expect(wrapper.find('button[aria-label="Requests"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Saved"]').exists()).toBe(true)
    // Default subtab is the answer inbox.
    expect(wrapper.text()).toContain('Comments, replies and mentions land here')
  })

  it('switches to the Contacts tab and shows the empty invite surface', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Contacts').trigger('click')
    expect(wrapper.text()).toContain('Your circle starts here')
    expect(wrapper.text()).toContain('Add contact')
  })

  it('keeps Requests and Saved out of the default Profile tab — they live in Inbox now', async () => {
    // accountTab is shared state — an earlier test may have left it on Inbox.
    useAccount().accountTab.value = 'profile'
    const wrapper = await openPanel()
    expect(wrapper.find('button[aria-label="Requests"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Saved"]').exists()).toBe(false)
  })

  it('has no Messages tab — DMs moved to Community → Messages', async () => {
    const wrapper = await openPanel()
    expect(wrapper.find('button[aria-label="Messages"]').exists()).toBe(false)
  })

  it('switches to the Store tab and shows listings / purchases / royalties', async () => {
    const wrapper = await openPanel()
    await tabButton(wrapper, 'Store').trigger('click')
    expect(wrapper.find('button[aria-label="Listings"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Purchases"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Royalties"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    await wrapper.find('button[aria-label="Close account"]').trigger('click')
    expect(accountOpen.value).toBe(false)
  })
})
