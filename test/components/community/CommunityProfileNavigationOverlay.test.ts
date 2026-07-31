// The full-screen "Opening profile…" curtain. Opening someone's profile from the
// dashboard is a real page navigation, so the app covers the gap with this
// overlay. Its whole job is to appear while a profile navigation is pending, name
// who is being opened, and — this is the part that strands users when it breaks —
// take itself down once the route actually arrives. A curtain that outlives its
// navigation blocks the entire app behind an opaque layer.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import CommunityProfileNavigationOverlay from '~/components/community/CommunityProfileNavigationOverlay.vue'

enableAutoUnmount(afterEach)

const routeState = reactive({ path: '/', fullPath: '/' })
const navigation = {
  pending: ref(false),
  handle: ref<string | null>(null)
}
const clearProfileNavigation = vi.fn()

mockNuxtImport('useRoute', () => () => routeState)
mockNuxtImport('useCommunity', () => () => ({
  profileNavigation: navigation,
  clearProfileNavigation
}))

const settle = (ms = 220) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  routeState.path = '/'
  routeState.fullPath = '/'
  navigation.pending.value = false
  navigation.handle.value = null
  clearProfileNavigation.mockClear()
})

const mount = (): Promise<VueWrapper> =>
  mountSuspended(CommunityProfileNavigationOverlay) as unknown as Promise<VueWrapper>

describe('CommunityProfileNavigationOverlay', () => {
  it('stays out of the way while nothing is being opened', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('covers the app and announces the profile politely', async () => {
    navigation.pending.value = true
    navigation.handle.value = 'ada'
    const wrapper = await mount()
    const curtain = wrapper.find('[role="status"]')
    expect(curtain.exists()).toBe(true)
    expect(curtain.attributes('aria-live')).toBe('polite')
    expect(curtain.classes()).toContain('fixed')
    expect(wrapper.text()).toContain('Opening profile...')
    expect(wrapper.text()).toContain('@ada')
    // Indeterminate progress: a bar plus a spinner, since there is no percentage.
    expect(wrapper.find('.community-profile-loading-bar').exists()).toBe(true)
    expect(wrapper.find('.animate-spin').exists()).toBe(true)
  })

  it('appears and disappears with the pending flag', async () => {
    const wrapper = await mount()
    navigation.pending.value = true
    await nextTick()
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    navigation.pending.value = false
    await nextTick()
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('omits the handle line when the target is unnamed', async () => {
    navigation.pending.value = true
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Opening profile...')
    expect(wrapper.text()).not.toContain('@')
  })

  it('takes itself down once the route reaches the profile', async () => {
    navigation.pending.value = true
    navigation.handle.value = 'ada'
    await mount()
    routeState.path = '/ada'
    await nextTick()
    await settle()
    expect(clearProfileNavigation).toHaveBeenCalledTimes(1)
  })

  it('stays up when the route lands somewhere that is not the target', async () => {
    navigation.pending.value = true
    navigation.handle.value = 'ada'
    await mount()
    routeState.path = '/grace'
    await nextTick()
    await settle()
    expect(clearProfileNavigation).not.toHaveBeenCalled()
  })

  it('matches the target path with the handle escaped, as the router wrote it', async () => {
    navigation.pending.value = true
    navigation.handle.value = 'ada lovelace'
    await mount()
    routeState.path = '/ada%20lovelace'
    await nextTick()
    await settle()
    expect(clearProfileNavigation).toHaveBeenCalledTimes(1)
  })

  it('ignores ordinary navigation when no profile is pending', async () => {
    navigation.handle.value = 'ada'
    await mount()
    routeState.path = '/ada'
    await nextTick()
    await settle()
    expect(clearProfileNavigation).not.toHaveBeenCalled()
  })
})
