import { describe, expect, it, beforeEach } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import {
  UI_ZOOM_DEFAULT,
  UI_ZOOM_KEY,
  UI_ZOOM_MAX,
  UI_ZOOM_MIN,
  __resetUiZoomForTests,
  useUiZoom
} from '~/composables/settings/useUiZoom'

describe('useUiZoom', () => {
  beforeEach(() => {
    __resetPersistedStateBindingsForTests()
    __resetUiZoomForTests()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('defaults to 100%', () => {
    expect(useUiZoom().zoom.value).toBe(UI_ZOOM_DEFAULT)
    expect(useUiZoom().label.value).toBe('100%')
  })

  it('steps ±10%, applies document zoom, and resets to 100%', async () => {
    const Probe = defineComponent({
      setup() {
        return useUiZoom()
      },
      template: '<span>{{ label }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    const { zoomIn, zoomOut, resetZoom, zoom } = useUiZoom()

    zoomIn()
    await nextTick()
    expect(zoom.value).toBe(1.1)
    expect(wrapper.text()).toBe('110%')
    expect(document.documentElement.style.zoom).toBe('1.1')
    expect(document.documentElement.style.getPropertyValue('--nexow-ui-zoom')).toBe('1.1')

    zoomOut()
    await nextTick()
    expect(zoom.value).toBe(1)
    expect(document.documentElement.style.zoom).toBe('')
    expect(document.documentElement.style.getPropertyValue('--nexow-ui-zoom')).toBe('')

    zoomOut()
    await nextTick()
    expect(zoom.value).toBe(0.9)

    resetZoom()
    await nextTick()
    expect(zoom.value).toBe(1)
  })

  it('persists the scale to localStorage', async () => {
    const Probe = defineComponent({
      setup() {
        const { zoomIn } = useUiZoom()
        return { zoomIn }
      },
      template: '<button @click="zoomIn">in</button>'
    })

    const wrapper = await mountSuspended(Probe)
    await wrapper.find('button').trigger('click')
    await nextTick()
    await nextTick()

    expect(localStorage.getItem(UI_ZOOM_KEY)).toBe('1.1')
    expect(sessionStorage.getItem(UI_ZOOM_KEY)).toBeNull()
  })

  it('restores a saved scale on mount', async () => {
    localStorage.setItem(UI_ZOOM_KEY, '1.5')

    const Probe = defineComponent({
      setup: () => useUiZoom(),
      template: '<span>{{ label }}</span>'
    })

    const wrapper = await mountSuspended(Probe)
    expect(wrapper.text()).toBe('150%')
    expect(document.documentElement.style.zoom).toBe('1.5')
  })

  it('disables further steps at the min and max', () => {
    const api = useUiZoom()
    api.zoom.value = UI_ZOOM_MIN
    expect(api.canZoomOut.value).toBe(false)
    expect(api.canZoomIn.value).toBe(true)

    api.zoom.value = UI_ZOOM_MAX
    expect(api.canZoomIn.value).toBe(false)
    expect(api.canZoomOut.value).toBe(true)
  })
})
