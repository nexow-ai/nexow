import { describe, it, expect, beforeEach } from 'vitest'
import { ref, nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import HeaderPanels from '~/components/header/HeaderPanels.vue'

// The Account toggle is the one button on the strip that is about a PERSON:
// it holds the right corner, cannot be dragged out of it, and shows the
// signed-in account's picture instead of the generic user icon.

const isAuthenticated = ref(false)
const profile = ref<{ avatar_url: string | null; display_name: string | null; username: string | null } | null>(null)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated, profile, userId: ref('uid-1') }))

function toggleIds(wrapper: { findAll: (sel: string) => { attributes: (n: string) => string | undefined }[] }): string[] {
  return wrapper.findAll('[data-panel-toggle]').map(el => el.attributes('data-panel-toggle') ?? '')
}

describe('HeaderPanels — the Account toggle', () => {
  beforeEach(() => {
    useState<string[]>('nexow-panels-order').value = []
    useState<Record<string, boolean>>('nexow-panels-hidden').value = {}
    isAuthenticated.value = false
    profile.value = null
  })

  it('sits at the right end of the strip, even under a saved order that put it first', async () => {
    useState<string[]>('nexow-panels-order').value = ['account', 'settings', 'library']
    const wrapper = await mountSuspended(HeaderPanels)
    const ids = toggleIds(wrapper)
    expect(ids.at(-1)).toBe('account')
    expect(ids.slice(0, 2)).toEqual(['settings', 'library'])
  })

  it('shows the generic user icon while signed out', async () => {
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    expect(account.find('img').exists()).toBe(false)
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(true)
  })

  it('wears the signed-in account’s picture instead of the icon', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/me.png', display_name: 'Alex', username: 'alex' }
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    const img = account.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('https://cdn.test/me.png')
    expect(img.attributes('alt')).toBe('Alex')
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(false)
  })

  it('falls back to initials when the account has no picture yet', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: null, display_name: 'Alex Colls', username: 'alex' }
    const wrapper = await mountSuspended(HeaderPanels)
    const account = wrapper.find('[data-panel-toggle="account"]')
    expect(account.find('img').exists()).toBe(false)
    expect(account.text()).toContain('AC')
    expect(account.find('[name="i-lucide-circle-user"]').exists()).toBe(false)
  })

  it('follows an account switch live', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/a.png', display_name: 'A', username: 'a' }
    const wrapper = await mountSuspended(HeaderPanels)
    profile.value = { avatar_url: 'https://cdn.test/b.png', display_name: 'B', username: 'b' }
    await nextTick()
    expect(wrapper.find('[data-panel-toggle="account"] img').attributes('src')).toBe('https://cdn.test/b.png')
  })

  it('still opens the account panel on click', async () => {
    isAuthenticated.value = true
    profile.value = { avatar_url: 'https://cdn.test/me.png', display_name: 'Alex', username: 'alex' }
    const { accountOpen } = useAccount()
    accountOpen.value = false
    const wrapper = await mountSuspended(HeaderPanels)
    await wrapper.find('[data-panel-toggle="account"] button').trigger('click')
    expect(accountOpen.value).toBe(true)
    accountOpen.value = false
  })
})
