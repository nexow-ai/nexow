import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import AccountPanel from '~/components/sidebar/AccountPanel.vue'
import { useAccount } from '~/composables/ui-chrome/useAccount'

describe('AccountPanel', () => {
  it('shows the account placeholder when open', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    expect(wrapper.find('aside').classes()).toContain('w-80')
    expect(wrapper.text()).toContain('Account coming soon.')
  })

  it('the close button collapses the panel', async () => {
    const { accountOpen } = useAccount()
    accountOpen.value = true
    const wrapper = await mountSuspended(AccountPanel)
    await wrapper.find('button[aria-label="Close account"]').trigger('click')
    expect(accountOpen.value).toBe(false)
  })
})
