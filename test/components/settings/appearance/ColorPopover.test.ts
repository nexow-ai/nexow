import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ColorPopover from '~/components/settings/appearance/ColorPopover.vue'

// Render only the popover trigger (the swatch); the picker/hex field live in the
// teleported content slot, which isn't under test here.
const stubs = { UPopover: { template: '<div><slot /></div>' } }

describe('ColorPopover', () => {
  it('shows an unset swatch labelled "Set color" when the value is null', async () => {
    const wrapper = await mountSuspended(ColorPopover, {
      props: { modelValue: null },
      global: { stubs }
    })
    expect(wrapper.find('button[aria-label="Set color"]').exists()).toBe(true)
  })

  it('exposes a clear-to-auto control only when clearable and set, emitting null', async () => {
    const wrapper = await mountSuspended(ColorPopover, {
      props: { modelValue: '#ff0000', clearable: true },
      global: { stubs }
    })
    expect(wrapper.find('button[aria-label="Change color"]').exists()).toBe(true)
    const clear = wrapper.find('button[aria-label="Reset to auto"]')
    expect(clear.exists()).toBe(true)
    await clear.trigger('click')
    expect(wrapper.emitted('update:modelValue')![0]).toEqual([null])
  })

  it('omits the clear control when not clearable', async () => {
    const wrapper = await mountSuspended(ColorPopover, {
      props: { modelValue: '#ff0000' },
      global: { stubs }
    })
    expect(wrapper.find('button[aria-label="Reset to auto"]').exists()).toBe(false)
  })
})
