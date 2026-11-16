// @vitest-environment nuxt
//
// The camera control in a widget's header. What matters here is not the popover
// markup but the claims the button makes about the world:
//
//  - the stills rows are EMITTED, so WidgetBox's existing (bridge-based, already
//    error-handled) download/share paths stay the only copy of that logic;
//  - recording drops out where Region Capture does not exist, while the button
//    itself stays — a screenshot has no such dependency;
//  - it hands `start()` a widget target carrying THIS widget's id, which is what
//    decides the crop and therefore the whole recording.
//
// The recorder itself is covered in test/composables/ui-chrome — this file only
// asks whether the button reaches it correctly.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CaptureButton from '~/components/dashboard/DashboardWidgetCaptureButton.vue'
import {
  useScreenRecorder,
  __resetScreenRecorderForTests,
  type RecordTarget
} from '~/composables/ui-chrome/useScreenRecorder'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Cancelled by default: the button's job ends once the picker is open. */
const getDisplayMedia = vi.fn(async () => {
  throw new DOMException('cancelled', 'NotAllowedError')
})

/** The two globals the control gates itself on: a recorder, and a way to crop. */
function installSupport({ regionCapture = true, displayCapture = true } = {}) {
  stub(navigator, 'mediaDevices', {
    ...(displayCapture ? { getDisplayMedia } : {}),
    getUserMedia: vi.fn(),
    enumerateDevices: async () => []
  })
  stub(window, 'MediaRecorder', class {
    static isTypeSupported() { return true }
  })
  if (regionCapture) stub(window, 'CropTarget', { fromElement: async (el: Element) => ({ el }) })
}

type Api = ReturnType<typeof useScreenRecorder>

let wrapper: VueWrapper | null = null
/** What the button asked its host to do. */
const emitted: string[] = []
/** The same module-level machine the button drives — read, never re-created. */
let api!: Api

async function mount(props: { widgetId?: string, title?: string, disabled?: boolean } = {}) {
  const resolved = { widgetId: 'w-7', title: 'BTC Order Book', disabled: false, ...props }
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useScreenRecorder()
      return () => h(CaptureButton, { ...resolved, onScreenshot: () => emitted.push('screenshot'), onShareImage: () => emitted.push('shareImage'), onCopyImage: () => emitted.push('copyImage'), onUpdateThumbnail: () => emitted.push('updateThumbnail') })
    }
  }))
  return wrapper
}

/** Buttons anywhere, including the popover panel Nuxt UI teleports to body. */
function buttonsInDocument(): HTMLButtonElement[] {
  return [...document.querySelectorAll('button')] as HTMLButtonElement[]
}

beforeEach(() => {
  __resetScreenRecorderForTests()
  getDisplayMedia.mockClear()
  emitted.length = 0
})

afterEach(() => {
  __resetScreenRecorderForTests()
  wrapper?.unmount()
  wrapper = null
  vi.restoreAllMocks()
  while (added.length) {
    const entry = added.pop()!
    delete entry.target[entry.key]
  }
})

describe('availability', () => {
  it('still offers stills where recording is impossible', async () => {
    // Firefox, Safari, a phone: no Region Capture and/or no getDisplayMedia.
    // A screenshot rasterizes inside the sandbox and needs neither, so taking
    // the whole button away would remove a feature that works.
    installSupport({ regionCapture: false, displayCapture: false })
    const w = await mount()
    expect(w.find('button').exists()).toBe(true)

    await w.find('button').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))
    const record = buttonsInDocument().find(b => /record/i.test(b.textContent ?? ''))
    expect(record?.disabled).toBe(true)
  })

  it('offers the control where both exist', async () => {
    installSupport()
    const w = await mount()

    expect(w.find('button').exists()).toBe(true)
  })

  // WidgetBox owns the download and the post already, for its context menu. A
  // second copy here is a second place for the sandbox-rasterize error handling
  // to drift, so the button only asks.
  it.each([
    ['download', 'screenshot'],
    ['copy image', 'copyImage'],
    ['update thumbnail', 'updateThumbnail'],
    ['new post', 'shareImage']
  ])('asks its host to handle %s rather than doing it itself', async (label, event) => {
    installSupport()
    const w = await mount()
    await w.find('button').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))

    // The image actions sit behind the "Capture image" row.
    buttonsInDocument().find(b => /capture image/i.test(b.textContent ?? ''))?.click()
    await new Promise(resolve => setTimeout(resolve, 0))

    const row = buttonsInDocument().find(b => new RegExp(label, 'i').test(b.textContent ?? ''))
    expect(row, `the popover should offer a ${label} row`).toBeTruthy()
    row!.click()

    expect(emitted).toEqual([event])
  })

  it('is disabled while the widget is showing its prompt instead of a widget', async () => {
    installSupport()
    const w = await mount({ disabled: true })

    expect(w.find('button').attributes('disabled')).toBeDefined()
  })
})

describe('starting a take', () => {
  it('points the recorder at this widget, not at the dashboard', async () => {
    installSupport()
    // Captured at the moment the picker opens: `target` is the flag that decides
    // the crop, and teardown resets it as soon as the picker is cancelled.
    let targetAtPicker: RecordTarget | null = null
    getDisplayMedia.mockImplementation(async () => {
      targetAtPicker = { ...api.target.value }
      throw new DOMException('cancelled', 'NotAllowedError')
    })

    const w = await mount({ widgetId: 'w-42', title: 'Fear & Greed' })
    await w.find('button').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))

    const record = buttonsInDocument().find(b => /record/i.test(b.textContent ?? ''))
    expect(record, 'the popover should offer a Record button').toBeTruthy()
    record!.click()
    await vi.waitFor(() => expect(getDisplayMedia).toHaveBeenCalled())

    expect(targetAtPicker).toEqual({ kind: 'widget', widgetId: 'w-42', title: 'Fear & Greed' })
  })

  it('leaves nothing running when the picker is cancelled', async () => {
    installSupport()
    const w = await mount()
    await w.find('button').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 0))

    buttonsInDocument().find(b => /record/i.test(b.textContent ?? ''))?.click()
    await vi.waitFor(() => expect(getDisplayMedia).toHaveBeenCalled())
    await vi.waitFor(() => expect(api.state.value).toBe('idle'))

    expect(api.target.value).toEqual({ kind: 'dashboard' })
  })
})
