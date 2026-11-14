// The "Home screen widget" sheet: the home screen widget keeps its real shape and
// size, and is shown where it will live — on a 9:16 phone home screen, among
// placeholder apps, over a wallpaper of its own picture. The size tabs move it
// around the icon grid.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, afterEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import HomeWidgetModal from '~/components/native/HomeWidgetModal.vue'
import type { Glance } from '~/native/glanceContract'

enableAutoUnmount(afterEach)

const target = ref<{ widgetId: string, title: string } | null>(null)
const glance = ref<Glance | null>(null)
const picture = ref<string | null>(null)

mockNuxtImport('useHomeWidgetPreview', () => () => ({
  target,
  close: () => { target.value = null },
  loadGlance: async () => glance.value
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({ pictureFor: () => picture.value ?? undefined }))

afterEach(() => {
  target.value = null
  glance.value = null
  picture.value = null
})

const screen = () => document.body.querySelector<HTMLElement>('[data-testid="home-screen"]')
const widget = () => screen()?.querySelector<HTMLElement>('[role="img"][aria-label="Day Planner"]') ?? null
const apps = () => screen()?.querySelectorAll('[data-testid="home-screen-app"]') ?? []

async function openSheet() {
  const wrapper = await mountSuspended(HomeWidgetModal)
  target.value = { widgetId: 'w1', title: 'Day Planner' }
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('NativeHomeWidgetModal', () => {
  it('puts the widget, at its real size, on a 9:16 phone home screen', async () => {
    await openSheet()
    const phone = screen()
    expect(phone).not.toBeNull()
    expect(phone!.className).toContain('phone-card')
    expect(phone!.dataset.size).toBe('small')
    // A small widget is 158 × 158 points: a square, not a 9:16 card.
    expect(widget()?.getAttribute('style')).toContain('width: 158px')
    expect(widget()?.getAttribute('style')).toContain('height: 158px')
    // Placeholder apps beside it and one row under it, and four in the dock.
    expect(apps()).toHaveLength(8)
    expect(phone!.querySelectorAll('.home-phone__app--dock')).toHaveLength(4)
    expect(phone!.textContent).toContain('9:41')
  })

  it('blurs the widget\'s own picture into the wallpaper', async () => {
    picture.value = 'data:image/png;base64,AAAA'
    await openSheet()
    const wallpaper = screen()?.querySelector('[data-testid="home-screen-wallpaper"]')
    expect(wallpaper?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(wallpaper?.className).toContain('phone-backdrop')
  })

  it('moves the widget around the grid when the size changes', async () => {
    await openSheet()
    const medium = [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.trim() === 'Medium')
    expect(medium).toBeTruthy()
    medium!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    await flushPromises()

    expect(screen()!.dataset.size).toBe('medium')
    expect(widget()?.getAttribute('style')).toContain('width: 338px')
    expect(apps()).toHaveLength(4)
  })

  it('draws the live glance when the widget publishes one', async () => {
    glance.value = { v: 1, template: 'metric', title: 'Bitcoin', value: '91,240', updatedAt: Date.now() } as Glance
    await openSheet()
    expect(screen()?.textContent).toContain('91,240')
    expect(document.body.textContent).toContain('With its live data')
  })
})
