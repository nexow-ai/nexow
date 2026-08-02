// The honest inventory of what THIS browser does. It exists because the same
// account on an iPhone, an Android phone and a laptop gets three different
// feature sets, and without the matrix that difference reads as bugs.
//
// The distinction it has to keep straight is support vs permission: "Available"
// means the API exists, "Blocked" means the user said no, "Install first" means
// iOS will expose it once the app is on the home screen. Collapsing those into
// one "unsupported" would tell an iPhone user their phone can't do something it
// can.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import CapabilityList from '~/components/native/CapabilityList.vue'
import { NATIVE_GROUP_ORDER, nativeCapabilitiesByGroup, type NativeCapabilityId } from '~/native/capabilities'

const { state } = vi.hoisted(() => ({
  state: {
    supported: new Set<string>(),
    permissions: new Map<string, string>(),
    reasons: new Map<string, string | null>()
  }
}))

mockNuxtImport('useNativeCapabilities', () => () => ({
  isSupported: (id: string) => state.supported.has(id),
  permission: (id: string) => state.permissions.get(id) ?? null,
  unavailableReason: (id: string) => state.reasons.get(id) ?? null
}))

const ALL_IDS = NATIVE_GROUP_ORDER.flatMap(g => nativeCapabilitiesByGroup(g).map(c => c.id))
const FIRST = ALL_IDS[0]!

beforeEach(() => {
  state.supported = new Set(ALL_IDS)
  state.permissions = new Map()
  state.reasons = new Map()
})

const mount = () => mountSuspended(CapabilityList)

/** The status text rendered for one capability id. */
function statusOf(wrapper: Awaited<ReturnType<typeof mount>>, id: NativeCapabilityId): string {
  const rows = wrapper.findAll('.odd\\:bg-elevated\\/40, div.flex.items-center.justify-between')
  const index = ALL_IDS.indexOf(id)
  return rows[index]!.findAll('span').at(-1)!.text()
}

describe('CapabilityList', () => {
  it('lists every capability, grouped in the registry\'s order', async () => {
    const wrapper = await mount()

    for (const group of NATIVE_GROUP_ORDER) {
      for (const cap of nativeCapabilitiesByGroup(group)) {
        expect(wrapper.find(`[name="${cap.icon}"]`).exists()).toBe(true)
      }
    }
    expect(wrapper.findAll('.uppercase')).toHaveLength(NATIVE_GROUP_ORDER.length)
  })

  describe('the status of one capability', () => {
    it('is Available when the API exists and needs no permission', async () => {
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Available')
    })

    it('is Allowed once the user has granted it', async () => {
      state.permissions.set(FIRST, 'granted')
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Allowed')
    })

    // "Will ask" is the honest answer for something that works but hasn't been
    // consented to — it is neither available yet nor blocked.
    it('is Will ask when the prompt has not happened', async () => {
      state.permissions.set(FIRST, 'prompt')
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Will ask')
    })

    it('is Not available when the API is missing', async () => {
      state.supported.delete(FIRST)
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Not available')
    })

    // A blocked capability IS supported — telling the user their browser can't do
    // it would send them looking for the wrong fix.
    it('is Blocked when the user said no, even though the API exists', async () => {
      state.reasons.set(FIRST, 'denied')
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Blocked')
    })

    // iOS exposes push and badging only to an installed PWA; "Not available" here
    // would be wrong and unactionable.
    it('is Install first when the home-screen app would expose it', async () => {
      state.reasons.set(FIRST, 'install')
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Install first')
    })

    // The reason is the more specific answer; an unsupported-looking capability
    // that is really just uninstalled must say so.
    it('lets the reason win over a missing API', async () => {
      state.supported.delete(FIRST)
      state.reasons.set(FIRST, 'install')
      const wrapper = await mount()

      expect(statusOf(wrapper, FIRST)).toBe('Install first')
    })
  })

  describe('the tone', () => {
    it('marks a blocked capability as an error and an install-only one as a warning', async () => {
      const second = ALL_IDS[1]!
      state.reasons.set(FIRST, 'denied')
      state.reasons.set(second, 'install')
      const wrapper = await mount()

      expect(wrapper.find('.text-error').text()).toBe('Blocked')
      expect(wrapper.find('.text-warning').text()).toBe('Install first')
    })

    it('dims an unsupported row entirely, icon and label', async () => {
      state.supported = new Set()
      const wrapper = await mount()

      expect(wrapper.findAll('.text-dimmed').length).toBeGreaterThan(ALL_IDS.length)
    })

    it('greens what actually works', async () => {
      const wrapper = await mount()

      expect(wrapper.findAll('.text-success')).toHaveLength(ALL_IDS.length)
    })
  })
})
