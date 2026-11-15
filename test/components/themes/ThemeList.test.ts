import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThemeList from '~/components/themes/ThemeList.vue'

// The saved-theme lifecycle (apply / dirty / save / revert / rename / duplicate /
// delete / cap) is covered at the composable and store level. Here we cover the
// wiring: My themes come first with a New theme card, the template gallery
// folds and unfolds, collapse, and New theme opens the naming dialog.
describe('ThemesThemeList', () => {
  it('renders My themes first, then the template cards, and the theme cap', async () => {
    const wrapper = await mountSuspended(ThemeList)
    const text = wrapper.text()
    expect(text).toContain('Templates')
    expect(text).toContain('/ 7')
    expect(text.indexOf('My themes')).toBeLessThan(text.indexOf('Templates'))
    expect(wrapper.find('button[aria-label="Nexow"]').exists()).toBe(true)
  })

  it('folds the template gallery and unfolds it on Show all', async () => {
    const wrapper = await mountSuspended(ThemeList)
    // Terminal isn't in the featured first row…
    expect(wrapper.find('button[aria-label="Terminal"]').exists()).toBe(false)
    const showAll = wrapper.findAll('button').find(b => b.text().startsWith('Show all'))
    expect(showAll).toBeTruthy()
    await showAll!.trigger('click')
    // …and is one click away.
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

  it('offers the header New theme button only while the library is collapsed', async () => {
    const wrapper = await mountSuspended(ThemeList)
    // Open: the dashed card is the one New theme control.
    expect(wrapper.findAll('button[aria-label="New theme"]')).toHaveLength(1)
    expect(wrapper.find('button.new-card').exists()).toBe(true)
    await wrapper.find('button[aria-label="Collapse theme library"]').trigger('click')
    // Collapsed: the card is gone, the header button takes over.
    expect(wrapper.find('button.new-card').exists()).toBe(false)
    expect(wrapper.findAll('button[aria-label="New theme"]')).toHaveLength(1)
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
