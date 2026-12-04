import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'
import type { ToolbarPositionApi } from '~/composables/ui-chrome/useToolbarPosition'

type PosApi = ToolbarPositionApi

function resetChromeState() {
  useState('nexow-panels-viewport-w').value = 1200
  useState('nexow-panels-small-screen').value = false
  useState('nexow-workspace-rail-open').value = true
  useState('nexow-workspace-rail-autohide').value = false
  useState('nexow-toolbar-edge').value = 'left'
  useState('nexow-toolbar-pos').value = 0.5
}

function fakeTrayEl(mainAxis: number): HTMLElement {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({
    width: 28,
    height: mainAxis,
    top: 0,
    left: 0,
    right: 28,
    bottom: mainAxis,
    x: 0,
    y: 0,
    toJSON: () => ({})
  })
  return el
}

async function mountPos(seed?: (api: PosApi) => void): Promise<PosApi> {
  let api!: PosApi
  const Harness = defineComponent({
    setup() {
      resetChromeState()
      api = useToolbarPosition()
      // First client init may overwrite edge/pos from localStorage — re-assert after.
      api.setEdge('left')
      api.pos.value = 0.5
      api.reportTrayEl(fakeTrayEl(120))
      seed?.(api)
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  await nextTick()
  return api
}

describe('useToolbarPosition rail inset', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 })
  })

  it('hugs the docked rail on the left edge', async () => {
    const api = await mountPos()
    // barSize falls back to 24 until measured from root font-size.
    expect(api.style.value.left).toBe('24px')
  })

  it('drops the left inset when the workspace rail is auto-hidden', async () => {
    const api = await mountPos()
    useState('nexow-workspace-rail-autohide').value = true
    await nextTick()
    expect(api.style.value.left).toBe('0px')
  })

  it('drops the left inset on phones where the rail is unmounted', async () => {
    const api = await mountPos()
    // Rail still "open" + not auto-hiding — but phones never mount WorkspaceRail.
    useState('nexow-panels-small-screen').value = true
    await nextTick()
    expect(api.style.value.left).toBe('0px')
  })
})

// Theme layout: the ring's header edge follows the header to the bottom, and the
// rail's inset follows the rail to the right.
describe('useToolbarPosition under a moved header / rail', () => {
  let before: string
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 })
    before = JSON.stringify(useAppearance().prefs.value)
  })

  afterEach(() => {
    useAppearance().prefs.value = JSON.parse(before)
  })

  it('sits on top of a bottom header, and runs up to the window top', async () => {
    useAppearance().prefs.value.headerPosition.desktop = 'bottom'
    const bottom = await mountPos(a => a.setEdge('bottom'))
    expect(bottom.style.value.top).toBe('752px') // 800 - header 24 - tray bar 24
    const top = await mountPos(a => a.setEdge('top'))
    expect(top.style.value.top).toBe('0px')
  })

  it('hugs a right-hand rail instead of the left one', async () => {
    useAppearance().prefs.value.railSide = 'right'
    const left = await mountPos()
    expect(left.style.value.left).toBe('0px')
    const right = await mountPos(a => a.setEdge('right'))
    expect(right.style.value.left).toBe('1152px') // 1200 - rail 24 - tray bar 24
  })
})

// CSS `zoom` on <html> (useUiZoom, Ctrl±) scales the px the tray writes without
// touching window.innerWidth — so a ring measured in visual px parks a right-
// docked tray past the window edge, and zoom fires no resize to bring it back.
describe('useToolbarPosition under UI zoom', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    useState('nexow-ui-zoom').value = 1
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1200 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 })
  })

  afterEach(() => {
    useState('nexow-ui-zoom').value = 1
  })

  it('keeps a right-docked tray inside the window when the app zooms in', async () => {
    const api = await mountPos(a => a.setEdge('right'))
    expect(api.style.value.left).toBe('1176px')

    useState('nexow-ui-zoom').value = 1.5
    await nextTick()
    // The ring runs in LAYOUT px: 1200 / 1.5 = 800 wide, so the tray's right
    // edge lands back exactly on the window edge once the zoom scales it.
    expect(api.style.value.left).toBe('776px')
    expect((776 + 24) * 1.5).toBe(1200)
  })

  it('keeps a bottom-docked tray inside the window when the app zooms in', async () => {
    const api = await mountPos(a => a.setEdge('bottom'))
    expect(api.style.value.top).toBe('776px')

    useState('nexow-ui-zoom').value = 1.5
    await nextTick()
    // 800 / 1.5 = 533 tall, minus the 24px bar the tray sits on.
    expect(api.style.value.top).toBe('509px')
  })
})
