// @vitest-environment nuxt
//
// The camera control in a widget's header. What matters here is not the popover
// markup but the claims the button makes about the world:
//
//  - it does not exist where Region Capture does not, because "record this
//    widget" is a promise this app cannot keep without it;
//  - it hands `start()` a widget target carrying THIS widget's id, which is what
//    decides the crop and therefore the whole recording.
//
// The recorder itself is covered in test/composables/ui-chrome — this file only
// asks whether the button reaches it correctly.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import RecordButton from '~/components/dashboard/DashboardWidgetRecordButton.vue'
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
/** The same module-level machine the button drives — read, never re-created. */
let api!: Api

async function mount(props: { widgetId?: string, title?: string, disabled?: boolean } = {}) {
  const resolved = { widgetId: 'w-7', title: 'BTC Order Book', disabled: false, ...props }
  wrapper = await mountSuspended(defineComponent({
    setup() {
      // Re-probe so the shared capability cache reflects this test's stubs.
      useNativeCapabilities().refresh()
      api = useScreenRecorder()
      return () => h(RecordButton, resolved)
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
  it('renders nothing where Region Capture is missing', async () => {
    // Firefox and Safari. A button here would open the picker and then have to
    // apologise, so there isn't one.
    installSupport({ regionCapture: false })
    const w = await mount()

    expect(w.find('button').exists()).toBe(false)
  })

  it('renders nothing where the browser cannot record at all', async () => {
    // A phone: no getDisplayMedia, so `displayCapture` is unsupported.
    installSupport({ displayCapture: false })
    const w = await mount()

    expect(w.find('button').exists()).toBe(false)
  })

  it('offers the control where both exist', async () => {
    installSupport()
    const w = await mount()

    expect(w.find('button').exists()).toBe(true)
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
