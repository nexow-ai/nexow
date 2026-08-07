// The public-profile live bar is the only thing on a shared profile page a
// stranger can touch. Everything it promises is a gate: a signed-out tap must
// never emit a reaction (it would be dropped server-side anyway) and must lead
// somewhere useful instead — the auth modal. The one subtlety is deliberate and
// documented in the source: auth claims can lag the live session, so a viewer
// with no resolved userId but an authenticated session is NOT bounced to sign
// in; the tap is simply swallowed.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ProfileLiveBar from '~/components/account/ProfileLiveBar.vue'
import { PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'
import { PROFILE_STICKERS } from '~/utils/profile/stickers'

const { authMock, openAuthMock } = vi.hoisted(() => ({
  authMock: {
    userId: { value: null as string | null },
    isAuthenticated: { value: false }
  },
  openAuthMock: vi.fn((_kind: string) => {})
}))

mockNuxtImport('useAuth', () => () => authMock)
mockNuxtImport('useAuthModal', () => () => ({ openAuth: openAuthMock }))

function mount(viewerCount: number): Promise<VueWrapper> {
  return mountSuspended(ProfileLiveBar, { props: { viewerCount } }) as unknown as Promise<VueWrapper>
}

function statusButton(wrapper: VueWrapper) {
  return wrapper.findAll('button')[0]!
}

function signIn(id = 'viewer-1') {
  authMock.userId.value = id
  authMock.isAuthenticated.value = true
}

beforeEach(() => {
  authMock.userId.value = null
  authMock.isAuthenticated.value = false
  vi.clearAllMocks()
})

describe('AccountProfileLiveBar — the status pill', () => {
  it('invites a signed-out visitor to sign in', async () => {
    const wrapper = await mount(0)
    expect(wrapper.text()).toContain('Sign in to react')
  })

  it('invites a signed-in visitor to react when nobody else is here', async () => {
    signIn()
    const wrapper = await mount(0)
    expect(wrapper.text()).toContain('React here')
    expect(wrapper.text()).not.toContain('Sign in to react')
  })

  it('reports the live audience once anyone is present, signed in or not', async () => {
    const guest = await mount(3)
    expect(guest.text()).toContain('3 here')
    signIn()
    const member = await mount(1)
    expect(member.text()).toContain('1 here')
  })

  it('routes a signed-out tap on the status pill to the auth modal', async () => {
    const wrapper = await mount(0)
    await statusButton(wrapper).trigger('click')
    expect(openAuthMock).toHaveBeenCalledWith('email')
  })

  it('does nothing when a signed-in viewer taps the status pill', async () => {
    signIn()
    const wrapper = await mount(0)
    await statusButton(wrapper).trigger('click')
    expect(openAuthMock).not.toHaveBeenCalled()
  })
})

describe('AccountProfileLiveBar — reactions and stickers', () => {
  it('offers every reaction emoji and every sticker, each labelled', async () => {
    const wrapper = await mount(0)
    for (const emoji of PROFILE_REACTION_EMOJIS) {
      expect(wrapper.find(`button[aria-label="React with ${emoji}"]`).exists()).toBe(true)
    }
    for (const sticker of PROFILE_STICKERS) {
      const button = wrapper.find(`button[aria-label="Send ${sticker.label} sticker"]`)
      expect(button.exists()).toBe(true)
      expect(button.find('img').attributes('src')).toBe(sticker.src)
    }
  })

  it('emits the reaction a signed-in viewer picked', async () => {
    signIn()
    const wrapper = await mount(2)
    await wrapper.find('button[aria-label="React with 🔥"]').trigger('click')
    expect(wrapper.emitted('reaction')).toEqual([['🔥']])
  })

  it('emits the sticker id a signed-in viewer picked', async () => {
    signIn()
    const wrapper = await mount(2)
    await wrapper.find('button[aria-label="Send Rocket sticker"]').trigger('click')
    expect(wrapper.emitted('sticker')).toEqual([['rocket']])
  })

  it('swallows a signed-out reaction and asks for sign-in instead', async () => {
    const wrapper = await mount(0)
    await wrapper.find('button[aria-label="React with ❤️"]').trigger('click')
    expect(wrapper.emitted('reaction')).toBeUndefined()
    expect(openAuthMock).toHaveBeenCalledWith('email')
  })

  it('swallows a signed-out sticker and asks for sign-in instead', async () => {
    const wrapper = await mount(0)
    await wrapper.find('button[aria-label="Send Star sticker"]').trigger('click')
    expect(wrapper.emitted('sticker')).toBeUndefined()
    expect(openAuthMock).toHaveBeenCalledWith('email')
  })

  it('stays quiet — no emit, no modal — while the session is authenticated but the id has not landed', async () => {
    authMock.userId.value = null
    authMock.isAuthenticated.value = true
    const wrapper = await mount(0)
    await wrapper.find('button[aria-label="React with 🎉"]').trigger('click')
    await wrapper.find('button[aria-label="Send Heart sticker"]').trigger('click')
    await statusButton(wrapper).trigger('click')
    expect(wrapper.emitted('reaction')).toBeUndefined()
    expect(wrapper.emitted('sticker')).toBeUndefined()
    expect(openAuthMock).not.toHaveBeenCalled()
  })
})
