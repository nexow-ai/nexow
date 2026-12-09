// The hook that lets a public /:username page paint in its OWNER's theme.
//
// It works by writing a module-level override the global appearance apply layer
// reads, which makes the teardown the dangerous part: if the override survives
// the page, a stranger's colours stay bolted to the whole app until reload. The
// contract is the thing to protect — `undefined` means the viewer keeps their own
// theme (not on a profile page, or the owner never chose one), and an object is
// the owner's theme source. The
// watcher is `immediate` on purpose so the first paint is never the wrong theme.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { defineComponent, nextTick, ref, type PropType } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import { useProfilePageTheme } from '~/composables/account/useProfilePageTheme'
import { profilePageThemeOverride, type ProfileThemeSource } from '~/utils/profile/theme'

enableAutoUnmount(afterEach)

const ADA: ProfileThemeSource = {
  profile_theme: { themes: { light: { accent: { type: 'palette', name: 'red' } } } },
  profile_theme_preset: null
}
const BOB: ProfileThemeSource = { profile_theme: null, profile_theme_preset: 'midnight' }

/** Render-nothing page stand-in driven by props, so the getter form is exercised. */
const ProfilePage = defineComponent({
  props: {
    src: { type: Object as PropType<ProfileThemeSource | null>, default: null },
    active: { type: Boolean, default: true }
  },
  setup(props) {
    useProfilePageTheme(() => props.src, () => props.active)
    return () => null
  }
})

describe('useProfilePageTheme', () => {
  beforeEach(() => {
    profilePageThemeOverride.value = undefined
  })

  it('publishes the owner theme immediately, so the first paint is never the viewer\'s', async () => {
    await mountSuspended(ProfilePage, { props: { src: ADA } })
    expect(profilePageThemeOverride.value).toEqual(ADA)
  })

  it('leaves the visitor\'s own theme on a profile whose owner chose none', async () => {
    const wrapper = await mountSuspended(ProfilePage, { props: { src: null } })
    expect(profilePageThemeOverride.value).toBeUndefined()

    await wrapper.setProps({ src: { profile_theme: null, profile_theme_preset: null } })
    expect(profilePageThemeOverride.value).toBeUndefined()
    await wrapper.setProps({ src: { profile_theme: null, profile_theme_preset: 'not-a-preset' } })
    expect(profilePageThemeOverride.value).toBeUndefined()

    await wrapper.setProps({ src: BOB })
    expect(profilePageThemeOverride.value).toEqual(BOB)
    await wrapper.setProps({ active: false })
    expect(profilePageThemeOverride.value).toBeUndefined()
  })

  it('follows the source as the page navigates between profiles', async () => {
    const wrapper = await mountSuspended(ProfilePage, { props: { src: ADA } })
    await wrapper.setProps({ src: BOB })
    expect(profilePageThemeOverride.value).toEqual(BOB)

    await wrapper.setProps({ src: null })
    expect(profilePageThemeOverride.value).toBeUndefined()
  })

  it('re-applies the owner theme when the page becomes active again', async () => {
    const wrapper = await mountSuspended(ProfilePage, { props: { src: ADA, active: false } })
    expect(profilePageThemeOverride.value).toBeUndefined()

    await wrapper.setProps({ active: true })
    expect(profilePageThemeOverride.value).toEqual(ADA)
  })

  // The leak that would otherwise outlive the page.
  it('releases the override on unmount', async () => {
    const wrapper = await mountSuspended(ProfilePage, { props: { src: ADA } })
    expect(profilePageThemeOverride.value).toEqual(ADA)
    wrapper.unmount()
    expect(profilePageThemeOverride.value).toBeUndefined()
  })

  it('accepts refs as well as getters', async () => {
    const src = ref<ProfileThemeSource | null>(ADA)
    const active = ref(true)
    const RefPage = defineComponent({
      setup() {
        useProfilePageTheme(src, active)
        return () => null
      }
    })

    await mountSuspended(RefPage)
    expect(profilePageThemeOverride.value).toEqual(ADA)

    active.value = false
    await nextTick()
    expect(profilePageThemeOverride.value).toBeUndefined()
  })

  it('defaults to active, so a page that passes only a source still themes', async () => {
    const DefaultPage = defineComponent({
      setup() {
        useProfilePageTheme(() => BOB)
        return () => null
      }
    })
    await mountSuspended(DefaultPage)
    expect(profilePageThemeOverride.value).toEqual(BOB)
  })
})
