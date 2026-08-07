import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeList from '~/components/themes/ThemeList.vue'

// The saved-theme lifecycle (apply / dirty / save / revert / rename / duplicate /
// delete / cap) is covered at the composable and store level. Here we cover the
// wiring: the library shows starting-point swatches, the cap indicator, collapse,
// and the New theme action opens the naming dialog.
describe('ThemesThemeList', () => {
  it('renders starting-point swatches and the theme cap', async () => {
    const wrapper = await mountSuspended(ThemeList)
    const text = wrapper.text()
    expect(text).toContain('Starting points')
    expect(text).toContain('/ 7')
    expect(wrapper.find('button[aria-label="Nexow"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Terminal"]').exists()).toBe(true)
  })

  it('collapses the library grid', async () => {
    const wrapper = await mountSuspended(ThemeList)
    const toggle = wrapper.find('button[aria-label="Collapse theme library"]')
    expect(toggle.exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Nexow"]').exists()).toBe(true)
    await toggle.trigger('click')
    expect(wrapper.find('button[aria-label="Nexow"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Expand theme library"]').exists()).toBe(true)
  })

  it('opens the naming dialog when New theme is clicked', async () => {
    const wrapper = await mountSuspended(ThemeList)
    const newBtn = wrapper.find('button[aria-label="New theme"]')
    expect(newBtn.exists()).toBe(true)
    await newBtn.trigger('click')
    // UiModal teleports its body to <body>; the name field carries the placeholder.
    const input = document.body.querySelector('input[placeholder="Theme name"]')
    expect(input).toBeTruthy()
  })
})
