// @vitest-environment nuxt
//
// The crop overlay's "Use full screenshot" and "Use selection" buttons used to do
// nothing at all.
//
// `startCapture()` returns a promise it deliberately leaves pending until the user
// confirms, and the resolve/reject handles were kept in a `let` inside
// `useScreenCapture()`. But the button that starts a capture (HeaderToolbar) and
// the overlay that confirms it (ScreenCaptureCropOverlay, mounted from app.vue)
// each call the composable from their own setup — two closures, two empty slots.
// The overlay's confirm handlers saw `pendingResolve === null`, returned early,
// and the toolbar's promise hung forever with the overlay stuck open. Only Escape
// worked, which is why it presented as "the crop screen won't close" rather than
// as a broken save.
//
// So the test that matters is the cross-instance one: a confirm called on a
// SECOND composable instance must resolve the FIRST instance's promise. The
// `cropSession` frame has always been shared `useState`; it was only the promise
// handles that were per-call, which is exactly the kind of bug a single-instance
// test would sail straight past.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import {
  useScreenCapture,
  __resetCaptureSessionForTests,
  type ScreenCaptureResult
} from '~/composables/ui-chrome/useScreenCapture'

type Api = ReturnType<typeof useScreenCapture>

// The compositing pipeline behind a real capture (postMessage into every widget
// iframe) has its own tests; here it only has to yield a canvas.
const renderDashboardShot = vi.fn(async () => makeCanvas(800, 600))
mockNuxtImport('useWidgetCapture', () => () => ({ renderDashboardShot }))
mockNuxtImport('useDashboards', () => () => ({
  activeDashboard: { value: { id: 'dash-1' } }
}))

function makeCanvas(width: number, height: number) {
  return {
    width,
    height,
    toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['jpeg'], { type: 'image/jpeg' }))
  } as unknown as HTMLCanvasElement
}

let wrapper: VueWrapper | null = null
const revoked: string[] = []
let canvasEl: HTMLElement | null = null

/** Mount N independent callers, mirroring the toolbar + overlay split. */
async function mountCallers(count: number): Promise<Api[]> {
  const apis: Api[] = []
  wrapper = await mountSuspended(defineComponent({
    setup() {
      for (let i = 0; i < count; i++) apis.push(useScreenCapture())
      return () => null
    }
  }))
  return apis
}

/** The element captureDashboardFrame looks for, with a non-zero rect. */
function installDashboardCanvas() {
  canvasEl = document.createElement('div')
  canvasEl.setAttribute('data-nexow-dashboard-canvas', '')
  canvasEl.setAttribute('data-dashboard-id', 'dash-1')
  canvasEl.getBoundingClientRect = () => ({ width: 800, height: 600, left: 0, top: 0 }) as DOMRect
  document.body.appendChild(canvasEl)
}

// Patch the two statics rather than stubbing the whole global: `URL` is also a
// constructor, and Nuxt's own internals call `new URL(...)` during a mount.
const realCreateObjectURL = URL.createObjectURL
const realRevokeObjectURL = URL.revokeObjectURL

beforeEach(() => {
  revoked.length = 0
  renderDashboardShot.mockClear()
  installDashboardCanvas()
  URL.createObjectURL = vi.fn(() => 'blob:nexow/frame')
  URL.revokeObjectURL = vi.fn((url: string) => { revoked.push(url) })
})

afterEach(() => {
  __resetCaptureSessionForTests()
  wrapper?.unmount()
  wrapper = null
  canvasEl?.remove()
  canvasEl = null
  URL.createObjectURL = realCreateObjectURL
  URL.revokeObjectURL = realRevokeObjectURL
  vi.restoreAllMocks()
})

describe('the capture session is shared across composable instances', () => {
  it('resolves the starter’s promise when a DIFFERENT instance confirms', async () => {
    const [toolbar, overlay] = await mountCallers(2)

    const pending = toolbar!.startCapture()
    // The frame is in shared state, so the overlay sees it from its own instance.
    await vi.waitFor(() => expect(overlay!.cropSession.value).not.toBeNull())

    await overlay!.confirmFullCapture()
    const shot: ScreenCaptureResult = await pending

    expect(shot.file.type).toBe('image/jpeg')
    expect(shot.width).toBe(800)
    expect(shot.height).toBe(600)
    // The overlay must also close and free the frame.
    expect(toolbar!.cropSession.value).toBeNull()
    expect(revoked).toContain('blob:nexow/frame')
  })

  it('rejects the starter’s promise when a different instance cancels', async () => {
    const [toolbar, overlay] = await mountCallers(2)

    const pending = toolbar!.startCapture()
    await vi.waitFor(() => expect(overlay!.cropSession.value).not.toBeNull())

    overlay!.cancelCapture()

    await expect(pending).rejects.toThrow('cancelled')
    expect(toolbar!.cropSession.value).toBeNull()
    expect(revoked).toContain('blob:nexow/frame')
  })

  it('refuses to open a second capture while one is awaiting confirmation', async () => {
    const [toolbar] = await mountCallers(1)

    const pending = toolbar!.startCapture()
    await vi.waitFor(() => expect(toolbar!.cropSession.value).not.toBeNull())

    // Otherwise the second call would overwrite the frame and orphan the first
    // promise — the same class of bug in a different disguise.
    await expect(toolbar!.startCapture()).rejects.toThrow('failed')

    toolbar!.cancelCapture()
    await expect(pending).rejects.toThrow('cancelled')
  })

  it('leaves nothing pending after a confirm, so a stale overlay is inert', async () => {
    const [toolbar, overlay] = await mountCallers(2)

    const pending = toolbar!.startCapture()
    await vi.waitFor(() => expect(overlay!.cropSession.value).not.toBeNull())
    await overlay!.confirmFullCapture()
    await pending

    // A second confirm with no session and no handles must not throw.
    await expect(overlay!.confirmFullCapture()).resolves.toBeUndefined()
    expect(overlay!.cropSession.value).toBeNull()
  })
})
