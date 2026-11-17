// The "Home screen widget" sheet: the home screen widget keeps its real shape and
// size, and is shown where it will live — on a 9:16 phone home screen, among
// placeholder apps, over a wallpaper of its own picture. The size tabs move it
// around the icon grid.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises, enableAutoUnmount } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import HomeWidgetModal from '~/components/native/HomeWidgetModal.vue'
import type { Glance } from '~/native/glanceContract'

enableAutoUnmount(afterEach)

const target = ref<{ widgetId: string, title: string } | null>(null)
const glance = ref<Glance | null>(null)
const picture = ref<string | null>(null)
const contextVersion = ref(0)
const unavailableReason = ref<'local' | 'signedOut' | null>(null)
const loadGlance = vi.fn(async (_widgetId: string): Promise<Glance | null> => glance.value)

mockNuxtImport('useHomeWidgetPreview', () => () => ({
  target,
  close: () => { target.value = null },
  loadGlance,
  contextVersion,
  unavailableReason
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({ pictureFor: () => picture.value ?? undefined }))

beforeEach(() => {
  loadGlance.mockReset().mockImplementation(async () => glance.value)
})

afterEach(() => {
  target.value = null
  glance.value = null
  picture.value = null
  contextVersion.value = 0
  unavailableReason.value = null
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
    expect(wallpaper?.getAttribute('aria-hidden')).toBe('true')
    // The picture remains decorative wallpaper; it is no longer promised native content.
    expect(widget()?.querySelector('img')).toBeNull()
    expect(widget()?.textContent).toContain('Native data not ready')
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
    // This previews a published native summary; it does not promise continuous live refresh.
    expect(document.body.textContent).toContain('Published data preview')
  })

  it('prepares and saves inside Nexow before opening the iOS system picker', async () => {
    await openSheet()
    const steps = [...document.body.querySelectorAll('[data-testid="home-widget-steps"] li')].map((li) => li.textContent)
    expect(steps).toHaveLength(4)
    expect(steps[0]).toContain('Press and hold this widget inside Nexow')
    expect(steps[1]).toContain('actual data')
    expect(steps[1]).toContain('then save')
    expect(steps[1]).toContain('Only prepared widgets')
    expect(steps[2]).toContain('Edit → Add Widget')
    expect(steps[3]).toContain('select the widget you prepared')
    expect(document.body.textContent).toContain('Your phone controls background refresh')
  })

  it('shows loading and a read error without turning either into a picture preview', async () => {
    let reject!: (error: Error) => void
    loadGlance.mockReturnValue(new Promise((_resolve, fail) => { reject = fail }))
    await openSheet()
    expect(screen()?.querySelector('[data-testid="home-widget-loading"]')).not.toBeNull()
    expect(document.body.textContent).toContain('Loading native data')
    reject(new Error('Backend unavailable'))
    await flushPromises()
    expect(document.body.textContent).toContain('Couldn’t load the native data')
    expect(widget()?.querySelector('img')).toBeNull()
    expect(document.body.textContent).not.toContain('Published data preview')
  })

  it.each([
    ['local', 'Native data preview is unavailable in local storage mode.'],
    ['signedOut', 'Sign in to preview your native data.']
  ] as const)('explains %s unavailability without attempting a read', async (reason, message) => {
    unavailableReason.value = reason
    await openSheet()
    expect(document.body.textContent).toContain(message)
    expect(loadGlance).not.toHaveBeenCalled()
  })

  it('keeps only the latest request across rapid target changes, including A → B → A', async () => {
    const pending: ((value: Glance | null) => void)[] = []
    loadGlance.mockImplementation(() => new Promise((resolve) => { pending.push(resolve) }))
    await openSheet()
    target.value = { widgetId: 'w2', title: 'Second' }
    target.value = { widgetId: 'w1', title: 'Day Planner' }
    expect(loadGlance.mock.calls.map(([id]) => id)).toEqual(['w1', 'w2', 'w1'])
    pending[2]!({ v: 1, template: 'metric', value: 'latest', updatedAt: Date.now() })
    await flushPromises()
    pending[0]!({ v: 1, template: 'metric', value: 'old first', updatedAt: Date.now() })
    pending[1]!({ v: 1, template: 'metric', value: 'old second', updatedAt: Date.now() })
    await flushPromises()
    expect(screen()?.textContent).toContain('latest')
    expect(screen()?.textContent).not.toContain('old first')
    expect(screen()?.textContent).not.toContain('old second')
  })

  it('clears the old account data immediately and rejects responses after closing', async () => {
    glance.value = { v: 1, template: 'metric', value: 'old account', updatedAt: Date.now() }
    await openSheet()
    const pending: ((value: Glance | null) => void)[] = []
    loadGlance.mockImplementation(() => new Promise((resolve) => { pending.push(resolve) }))
    contextVersion.value++
    contextVersion.value++ // Account A → B → A starts a fresh read each time.
    await flushPromises()
    expect(screen()?.textContent).not.toContain('old account')
    pending[0]!({ v: 1, template: 'metric', value: 'obsolete account', updatedAt: Date.now() })
    await flushPromises()
    expect(screen()?.textContent).not.toContain('obsolete account')
    target.value = null
    pending[1]!({ v: 1, template: 'metric', value: 'closed response', updatedAt: Date.now() })
    await flushPromises()
    expect(screen()).toBeNull()
    // Reopening cannot reuse a response that completed after the previous sheet closed.
    loadGlance.mockResolvedValue(null)
    target.value = { widgetId: 'w1', title: 'Day Planner' }
    await flushPromises()
    expect(screen()?.textContent).not.toContain('closed response')
    expect(screen()?.textContent).toContain('Native data not ready')
  })
})
