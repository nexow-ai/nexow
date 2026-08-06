import { describe, expect, it, beforeEach } from 'vitest'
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
