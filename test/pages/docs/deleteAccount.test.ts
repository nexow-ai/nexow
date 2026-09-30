// /docs/delete-account — the public page Google Play links to as the account
// deletion URL. It must work with no session, explain the process, and hand
// off to the in-app flow; after a deletion it leads with the confirmation.

import { mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DeleteAccountPage from '~/pages/docs/delete-account.vue'
import DocsIndexPage from '~/pages/docs/index.vue'
import { DELETE_ACCOUNT_INTENT_KEY } from '~/composables/account/useAccountDeletion'

afterEach(() => {
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('docs/delete-account page', () => {
  it('explains what is deleted, kept and when, without a session', async () => {
    const wrapper = await mountSuspended(DeleteAccountPage)
    const text = wrapper.text()
    expect(text).toContain('Delete your Nexow account')
    expect(text).toContain('What is deleted')
    expect(text).toContain('What is kept, without your identity')
    expect(text).toContain('Timeline')
    expect(text).toContain('Subscriptions')
    expect(wrapper.find('[data-testid="account-deleted"]').exists()).toBe(false)
  })

  it('hands off to Settings with the delete intent set', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    const wrapper = await mountSuspended(DeleteAccountPage)
    await wrapper.find('[data-testid="start-account-deletion"]').trigger('click')
    expect(sessionStorage.getItem(DELETE_ACCOUNT_INTENT_KEY)).toBe('1')
    expect(assign).toHaveBeenCalledWith('/?settings=general')
  })

  it('confirms a completed deletion', async () => {
    const wrapper = await mountSuspended(DeleteAccountPage, { route: '/docs/delete-account?deleted=1' })
    expect(wrapper.find('[data-testid="account-deleted"]').text()).toContain('Your account has been deleted')
    expect(wrapper.find('[data-testid="start-account-deletion"]').exists()).toBe(false)
  })

  it('is listed in the docs index', async () => {
    const wrapper = await mountSuspended(DocsIndexPage)
    expect(wrapper.find('a[href="/docs/delete-account"]').exists()).toBe(true)
  })
})
