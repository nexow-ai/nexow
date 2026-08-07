// The profile accent picker is a one-line promise: seventeen palette swatches
// plus a free-form colour popover, all writing one nullable hex into the model.
// What is worth pinning is that a swatch reports the palette it stands for
// (aria-pressed / aria-label), that picking one commits that palette's exact
// hex, and that "no accent" is reachable — the clear affordance has to survive,
// because a profile with a stuck accent colour cannot be un-stuck any other way.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ProfileAccentPicker from '~/components/account/ProfileAccentPicker.vue'
import { PALETTES, PALETTE_HEX } from '~/composables/settings/useAppearance'

// The popover CONTENT (colour area + hex field) is ColorPopover's own suite;
// here only its trigger and clear button matter.
const stubs = { UPopover: { template: '<div><slot /></div>' } }

function mount(modelValue: string | null): Promise<VueWrapper> {
  return mountSuspended(ProfileAccentPicker, {
    props: { modelValue },
    global: { stubs }
  }) as unknown as Promise<VueWrapper>
}

describe('AccountProfileAccentPicker', () => {
  it('offers every palette as a labelled swatch tinted with its own hex', async () => {
    const wrapper = await mount(null)
    for (const name of PALETTES) {
      const swatch = wrapper.find(`button[aria-label="${name}"]`)
      expect(swatch.exists()).toBe(true)
      expect(swatch.attributes('style')).toContain(PALETTE_HEX[name])
    }
  })

  it('commits the palette hex — not the palette name — when a swatch is picked', async () => {
    const wrapper = await mount(null)
    await wrapper.find('button[aria-label="violet"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[PALETTE_HEX.violet]])
  })

  it('marks exactly the palette the current value equals', async () => {
    const wrapper = await mount(PALETTE_HEX.rose)
    expect(wrapper.find('button[aria-label="rose"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('button[aria-label="teal"]').attributes('aria-pressed')).toBe('false')
  })

  it('marks nothing when the value is a custom colour outside the palette set', async () => {
    const wrapper = await mount('#123456')
    const pressed = wrapper.findAll('button[aria-pressed="true"]')
    expect(pressed).toHaveLength(0)
  })

  it('offers the free-form colour trigger, unset when there is no accent', async () => {
    const unset = await mount(null)
    expect(unset.find('button[aria-label="Set color"]').exists()).toBe(true)
    const set = await mount(PALETTE_HEX.amber)
    expect(set.find('button[aria-label="Change color"]').exists()).toBe(true)
  })

  it('lets an accent be cleared back to none', async () => {
    const wrapper = await mount(PALETTE_HEX.amber)
    const clear = wrapper.find('button[aria-label="Reset to auto"]')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('hides the clear control while no accent is set', async () => {
    const wrapper = await mount(null)
    expect(wrapper.find('button[aria-label="Reset to auto"]').exists()).toBe(false)
  })
})
