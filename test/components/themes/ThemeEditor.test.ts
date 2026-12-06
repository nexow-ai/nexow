// The editor's colour rows: one per registry field of a domain, seeded from that
// domain's per-mode fallback, writing straight into the live theme ("Auto" = null).
import { describe, it, expect } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeEditor from '~/components/themes/ThemeEditor.vue'
import { useAppearance } from '~/composables/settings/useAppearance'

const ColorPopover = {
  props: ['modelValue', 'fallback', 'clearable'],
  emits: ['update:modelValue'],
  template: `<span class="cp" :data-value="modelValue ?? ''" :data-fallback="fallback ?? ''">
    <button class="set" @click="$emit('update:modelValue', '#123456')" />
    <button class="clear" @click="$emit('update:modelValue', null)" />
  </span>`
}

const mount = () => mountSuspended(ThemeEditor, { global: { stubs: { ThemesColorPopover: ColorPopover } } })
const row = (wrapper: Awaited<ReturnType<typeof mount>>, label: string) =>
  wrapper.findAll('.cp').find((cp) => cp.element.previousElementSibling?.textContent?.trim() === label)!

describe('ThemeEditor colour rows', () => {
  it('gives each surface its row, seeded from the mode fallback, and writes the live theme', async () => {
    const { activeTheme, activeKey } = useAppearance()
    const wrapper = await mount()
    for (const label of ['Background', 'Elevated', 'Border']) expect(row(wrapper, label)).toBeTruthy()
    const bg = row(wrapper, 'Background')
    expect(bg.attributes('data-fallback')).toBe(activeKey.value === 'dark' ? '#0a0a0a' : '#ffffff')
    await bg.find('.set').trigger('click')
    expect(activeTheme.value.surfaces.bg).toBe('#123456')
    expect(row(wrapper, 'Background').attributes('data-value')).toBe('#123456')
    await row(wrapper, 'Background').find('.clear').trigger('click')
    expect(activeTheme.value.surfaces.bg).toBeNull()
  })

  it('seeds a widget colour from the widget palette and writes it to the widgets group', async () => {
    const { activeTheme } = useAppearance()
    const wrapper = await mount()
    const tabs = wrapper.findAllComponents({ name: 'UiSegmentedControl' })
      .find((c) => (c.props('items') as { value: string }[]).some((i) => i.value === 'widgets'))!
    tabs.vm.$emit('update:modelValue', 'widgets')
    await nextTick()
    // The surfaces rows are gone; the widgets group has its own Background.
    expect(row(wrapper, 'Elevated')).toBeUndefined()
    const bg = row(wrapper, 'Background')
    expect(bg.attributes('data-fallback')).toMatch(/^#/)
    await bg.find('.set').trigger('click')
    expect(activeTheme.value.widgets.bg).toBe('#123456')
    expect(activeTheme.value.surfaces.bg).not.toBe('#123456')
  })
})
