// The Reputation panel shell — the column Account → Reputation graduated into.
// The wall itself is AccountReputationTab (its own suite, and a Supabase fan-out),
// so it is stubbed here: what this file protects is the shell contract every panel
// shares — zero width while closed, the catalogue's default width when open, and a
// close button that actually closes.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ReputationPanel from '~/components/account/ReputationPanel.vue'
import { useReputationPanel } from '~/composables/ui-chrome/useReputationPanel'

const stubs = { AccountReputationTab: true }

const mount = () => mountSuspended(ReputationPanel, { global: { stubs } })

describe('AccountReputationPanel', () => {
  beforeEach(() => {
    useReputationPanel().reputationOpen.value = false
  })

  it('collapses to zero width while closed', async () => {
    const wrapper = await mount()
    expect(wrapper.find('aside').attributes('style')).toContain('width: 0px')
  })

  it('renders the badge wall when open', async () => {
    const { reputationOpen } = useReputationPanel()
    reputationOpen.value = true
    const wrapper = await mount()
    // Width is an inline style (resizable panels), not a fixed Tailwind class.
    expect(wrapper.find('aside').attributes('style')).toContain('width: 380px')
    expect(wrapper.text()).toContain('Reputation')
    expect(wrapper.find('account-reputation-tab-stub').exists()).toBe(true)
  })

  it('carries refresh in the title bar, where every shelf can reach it', async () => {
    const { reputationOpen } = useReputationPanel()
    reputationOpen.value = true
    const wrapper = await mount()
    expect(wrapper.find('header button[aria-label="Refresh"]').exists()).toBe(true)
  })

  it('the close button collapses the panel', async () => {
    const { reputationOpen } = useReputationPanel()
    reputationOpen.value = true
    const wrapper = await mount()
    await wrapper.find('button[aria-label="Close reputation"]').trigger('click')
    expect(reputationOpen.value).toBe(false)
  })

  it('openReputation opens it from anywhere — a badge toast, the profile strip', () => {
    const { reputationOpen, openReputation } = useReputationPanel()
    openReputation()
    expect(reputationOpen.value).toBe(true)
  })
})
