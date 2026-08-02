// Point the phone at a QR code and go where it says.
//
// The security property is the whole component: a QR code is an untrusted input
// that the user pointed a camera at. Same-origin codes are followed as in-app
// routes; ANYTHING else is shown in full and never followed, because silently
// navigating to whatever a code encodes is how a sticker on a lamppost becomes a
// phishing page.
//
// The other invariant is the camera: it must stop the instant the sheet closes.
// A live capture indicator over a dismissed modal is indistinguishable from an
// app that is watching you.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ScanModal from '~/components/native/ScanModal.vue'

interface ScanState {
  scannerSupported: boolean
  cameraError: Ref<string | null>
  scanning: Ref<boolean>
  onScanned: ((v: string) => boolean) | null
  startScan: ReturnType<typeof vi.fn>
  stopScan: ReturnType<typeof vi.fn>
}

// `ref` cannot be called inside vi.hoisted — the vue import is not initialized
// yet. Hoist the holder, fill the refs at module scope.
const { state } = vi.hoisted(() => ({
  state: {
    scannerSupported: true,
    onScanned: null,
    startScan: vi.fn(),
    stopScan: vi.fn()
  } as unknown as ScanState
}))
state.cameraError = ref<string | null>(null)
state.scanning = ref(false)

// The REAL router — Nuxt's own init calls beforeEach/afterEach on it, so a stub
// would take the whole app down. Spy on the instance the component will use.
const push = vi.fn()

mockNuxtImport('useBarcodeScanner', () => () => ({
  videoEl: ref(null),
  cameraError: state.cameraError,
  scannerSupported: state.scannerSupported,
  scanning: state.scanning,
  startScan: state.startScan,
  stopScan: state.stopScan
}))

beforeEach(() => {
  state.scannerSupported = true
  state.cameraError.value = null
  state.scanning.value = false
  state.onScanned = null
  vi.clearAllMocks()
  state.startScan.mockImplementation(async (cb: (v: string) => boolean) => {
    state.onScanned = cb
  })
})

/** UModal teleports its body, so assertions read document.body, not the wrapper. */
const body = () => document.body

const mounted: { unmount: () => void }[] = []

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    try {
      wrapper.unmount()
    } catch {
      // Already unmounted by the case itself.
    }
  }
  document.body.innerHTML = ''
})

async function mount(props: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(ScanModal, { props: { modelValue: true, ...props }, attachTo: document.body })
  mounted.push(wrapper)
  // Swap push on the live router instance; the component resolved it at setup but
  // calls the method at scan time, so replacing it here still intercepts.
  const router = useRouter()
  router.push = push as unknown as typeof router.push
  return wrapper
}

/** Click a teleported button by its visible label. */
function clickButton(label: string) {
  const button = [...body().querySelectorAll('button')].find(b => b.textContent?.includes(label))
  button!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

/** Open the sheet and wait for the scanner to be handed its callback. */
async function opened() {
  const wrapper = await mount({ modelValue: false })
  await wrapper.setProps({ modelValue: true })
  await vi.waitFor(() => expect(state.onScanned).toBeTruthy())
  return wrapper
}

describe('ScanModal', () => {
  describe('the camera', () => {
    it('starts scanning when the sheet opens', async () => {
      await opened()

      expect(state.startScan).toHaveBeenCalled()
    })

    // A camera left running behind a dismissed sheet is indistinguishable from an
    // app that is watching you.
    it('stops the camera the moment the sheet closes', async () => {
      const wrapper = await opened()
      await wrapper.setProps({ modelValue: false })

      expect(state.stopScan).toHaveBeenCalled()
    })

    it('stops the camera when the modal is torn down', async () => {
      const wrapper = await opened()
      wrapper.unmount()

      expect(state.stopScan).toHaveBeenCalled()
    })

    it('says so, and starts nothing, where scanning is impossible', async () => {
      state.scannerSupported = false
      await mount()

      expect(body().textContent).toContain("This browser can't scan codes")
      expect(body().querySelector('video')).toBeNull()
    })

    // Without the reticle people hold the phone too far back and the detector
    // never resolves a code.
    it('frames the shot only while actually scanning', async () => {
      await mount()
      expect(body().querySelector('.pointer-events-none.absolute')).toBeNull()

      document.body.innerHTML = ''
      state.scanning.value = true
      await mount()
      expect(body().querySelector('.pointer-events-none.absolute')).toBeTruthy()
    })

    it.each([
      ['denied', 'Camera access was denied.'],
      ['notFound', 'No camera was found on this device.'],
      ['inUse', 'The camera is being used by another app.']
    ])('explains a %s camera', async (err, text) => {
      state.cameraError.value = err
      await mount()

      expect(body().textContent).toContain(text)
      expect(body().textContent).not.toContain('Hold the code inside the frame.')
    })

    it('coaches the aim when the camera is fine', async () => {
      await mount()

      expect(body().textContent).toContain('Hold the code inside the frame.')
    })
  })

  describe('following a code', () => {
    it('routes a same-origin code in-app and closes the sheet', async () => {
      const wrapper = await opened()

      state.onScanned!(`${window.location.origin}/?w=abc&screen=2#top`)

      expect(push).toHaveBeenCalledWith('/?w=abc&screen=2#top')
      expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
    })

    it('treats a bare path as one of ours', async () => {
      await opened()

      state.onScanned!('/?market=asset-1')
      expect(push).toHaveBeenCalledWith('/?market=asset-1')
    })

    // The point of the handoff: the deep-link params already drive panels,
    // workspaces and screens, so the phone lands exactly where the laptop was.
    it('keeps the query and hash the code carried', async () => {
      await opened()

      state.onScanned!(`${window.location.origin}/x?a=1&b=2#frag`)
      expect(push).toHaveBeenCalledWith('/x?a=1&b=2#frag')
    })
  })

  describe('refusing a code', () => {
    // The whole security property: a scanned URL is an untrusted input.
    it('shows a foreign URL instead of navigating to it', async () => {
      const wrapper = await opened()

      state.onScanned!('https://evil.example/login')
      await wrapper.vm.$nextTick()

      expect(push).not.toHaveBeenCalled()
      expect(body().textContent).toContain('https://evil.example/login')
      expect(body().textContent).toContain("points somewhere outside Nexow")
    })

    it('keeps the sheet open so the user can read what it found', async () => {
      const wrapper = await opened()

      state.onScanned!('https://evil.example/login')
      await wrapper.vm.$nextTick()

      expect(wrapper.emitted('update:modelValue')?.at(-1)).not.toEqual([false])
    })

    // A wifi:, mailto: or payment code is not a URL we can route; it is still
    // worth showing rather than swallowing.
    it.each([
      'WIFI:S:cafe;T:WPA;P:hunter2;;',
      'mailto:someone@example.com',
      'bitcoin:bc1qexample?amount=1'
    ])('shows a non-route code (%s) rather than swallowing it', async (code) => {
      const wrapper = await opened()

      state.onScanned!(code)
      await wrapper.vm.$nextTick()

      expect(push).not.toHaveBeenCalled()
      expect(body().textContent).toContain(code)
    })

    // Plain text with no scheme resolves against our own origin, so it is treated
    // as an in-app path. Harmless — it cannot leave the app — but worth pinning:
    // a text code navigates rather than being displayed.
    it('treats scheme-less text as a relative in-app path', async () => {
      await opened()

      state.onScanned!('just some text')
      expect(push).toHaveBeenCalledWith('/just%20some%20text')
    })

    it('copies a refused code so it can be pasted somewhere trusted', async () => {
      const writeText = vi.fn(async () => {})
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
      const wrapper = await opened()

      state.onScanned!('https://evil.example/login')
      await wrapper.vm.$nextTick()
      clickButton('Copy')

      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('https://evil.example/login'))
      vi.unstubAllGlobals()
    })

    it('survives a clipboard that refuses', async () => {
      vi.stubGlobal('navigator', {
        ...navigator,
        clipboard: { writeText: vi.fn(async () => { throw new Error('denied') }) }
      })
      const wrapper = await opened()

      state.onScanned!('https://evil.example/login')
      await wrapper.vm.$nextTick()
      clickButton('Copy')
      await wrapper.vm.$nextTick()

      expect(body().textContent).toContain('https://evil.example/login')
      vi.unstubAllGlobals()
    })

    // Rescanning has to clear the previous refusal, or the old code sits under
    // the viewfinder claiming to be what was just scanned.
    it('clears the refused code when scanning again', async () => {
      const wrapper = await opened()

      state.onScanned!('https://evil.example/login')
      await wrapper.vm.$nextTick()
      clickButton('Scan again')
      await vi.waitFor(() => expect(body().textContent).not.toContain('evil.example'))

      expect(state.startScan).toHaveBeenCalledTimes(2)
    })
  })
})
