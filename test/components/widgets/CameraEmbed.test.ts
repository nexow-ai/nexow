// @vitest-environment nuxt
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import CameraEmbed from '~/components/widgets/CameraEmbed.vue'
import { listCameraRoll } from '~/capture/cameraRoll'
import { __resetScreenClipForTests, rememberScreenClip } from '~/capture/cameraScreenClip'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import { __resetCameraRollForTests } from '~/composables/capture/useCameraRoll'
import {
  __resetScreenRecorderForTests,
  screenRecorderPhase,
  screenRecorderResult
} from '~/composables/ui-chrome/useScreenRecorder'

const added: { target: object; key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

function makeStream() {
  const tracks = [{ stop: vi.fn(), kind: 'video' }]
  return { getTracks: () => tracks } as unknown as MediaStream
}

async function flush() {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  __resetPersistedStateBindingsForTests()
  __resetCameraRollForTests()
  __resetScreenRecorderForTests()
  __resetScreenClipForTests()
  localStorage.removeItem('nexow-camera-filter')
  stub(navigator, 'mediaDevices', {
    getUserMedia: vi.fn(async () => makeStream())
  })
  stub(HTMLVideoElement.prototype, 'play', () => Promise.resolve())
  stub(HTMLVideoElement.prototype, 'srcObject', null)
})

afterEach(() => {
  while (added.length) {
    const entry = added.pop()!
    delete (entry.target as Record<string, unknown>)[entry.key]
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function start(wrapper: Awaited<ReturnType<typeof mountSuspended>>) {
  await wrapper.get('button[aria-label="Start camera"]').trigger('click')
  await flush()
  const video = wrapper.get('video').element as HTMLVideoElement
  Object.defineProperty(video, 'videoWidth', { value: 320, configurable: true })
  Object.defineProperty(video, 'videoHeight', { value: 240, configurable: true })
}

describe('CameraEmbed', () => {
  it('starts on a local preview and an empty roll', async () => {
    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    expect(wrapper.text()).toContain('Camera stays local to this browser.')
    expect(wrapper.text()).toContain('Start camera')

    await wrapper.get('button[aria-label="Pictures and videos"]').trigger('click')
    await flush()
    expect(wrapper.text()).toContain('No pictures or videos yet.')
  })

  it('asks whether to record the camera, this screen, or the whole window', async () => {
    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    await start(wrapper)

    await wrapper.get('button[aria-label="Record"]').trigger('click')
    await flush()
    expect(wrapper.text()).toContain('What should this recording show?')
    expect(wrapper.text()).toContain('This camera')
    expect(wrapper.text()).toContain('This screen')
    expect(wrapper.text()).toContain('Whole app window')
    expect(wrapper.text()).toContain('Just the dashboard')
    expect(wrapper.text()).toContain('The full Nexow window')
  })

  it('applies a filter to the live preview', async () => {
    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    await start(wrapper)
    await wrapper.get('button[aria-label="Filters"]').trigger('click')
    await wrapper.get('button[aria-label="Noir"]').trigger('click')
    expect(wrapper.get('video').attributes('style')).toContain('grayscale(1)')
  })

  it('saves a filtered photo into the roll', async () => {
    const realCreate = document.createElement.bind(document)
    const toBlob = vi.fn((cb: (blob: Blob | null) => void) => {
      cb(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }))
    })
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'canvas') return realCreate(tag)
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn(), filter: '' }),
        toBlob
      } as unknown as HTMLCanvasElement
    }) as typeof document.createElement)

    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    await start(wrapper)
    await wrapper.get('button[aria-label="Filters"]').trigger('click')
    await wrapper.get('button[aria-label="Sepia"]').trigger('click')
    await wrapper.get('button[aria-label="Take photo"]').trigger('click')
    await vi.waitFor(async () => {
      expect(toBlob).toHaveBeenCalled()
      expect(await listCameraRoll()).toHaveLength(1)
    })

    await wrapper.get('button[aria-label="Pictures and videos"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.text()).not.toContain('No pictures or videos yet.')
    })
    expect(wrapper.text()).toContain('Photo')
    vi.restoreAllMocks()
  })

  it('stops a screen recording that survived a screen switch', async () => {
    const stop = vi.spyOn(
      await import('~/composables/ui-chrome/useScreenRecorder'),
      'requestScreenRecordingStop'
    ).mockImplementation(() => {})
    screenRecorderPhase().value = 'recording'

    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    await start(wrapper)

    const button = wrapper.get('button[aria-label="Stop recording"]')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Recording the app')
    await button.trigger('click')
    expect(stop).toHaveBeenCalled()
    stop.mockRestore()
  })

  it('files a screen clip into the gallery after the widget has unmounted', async () => {
    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    rememberScreenClip({ source: 'canvas', filterId: 'none' })
    screenRecorderResult().value = {
      file: new File([new Uint8Array(8)], 'take.webm', { type: 'video/webm' }),
      objectUrl: '',
      durationMs: 1500,
      bytes: 8,
      needsDurationFix: false
    }
    wrapper.unmount()
    screenRecorderPhase().value = 'reviewing'

    await vi.waitFor(async () => {
      expect(await listCameraRoll()).toHaveLength(1)
    })
    const [clip] = await listCameraRoll()
    expect(clip?.kind).toBe('video')
    expect(clip?.source).toBe('canvas')
  })

  it('saves the camera clip when the widget is torn down mid-recording', async () => {
    class FakeRecorder {
      state: 'inactive' | 'recording' = 'inactive'
      mimeType: string
      ondataavailable: ((event: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(_stream: MediaStream, options?: { mimeType?: string }) {
        this.mimeType = options?.mimeType ?? 'video/webm'
      }
      start() { this.state = 'recording' }
      requestData() {}
      stop() {
        this.ondataavailable?.({ data: new Blob(['clip-bytes'], { type: 'video/webm' }) })
        this.state = 'inactive'
        this.onstop?.()
      }
    }
    vi.stubGlobal('MediaRecorder', Object.assign(FakeRecorder, { isTypeSupported: () => true }))
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    const realCreate = Document.prototype.createElement
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      if (tag !== 'canvas') return realCreate.call(document, tag, options)
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn(), filter: '' }),
        captureStream: () => ({ getTracks: () => [{ stop: vi.fn() }] }),
        toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob(['poster'], { type: 'image/jpeg' }))
      } as unknown as HTMLCanvasElement
    }) as typeof document.createElement)

    const wrapper = await mountSuspended(CameraEmbed, { props: { title: 'Camera' } })
    await start(wrapper)
    await wrapper.get('button[aria-label="Record"]').trigger('click')
    const option = wrapper.findAll('button').find((button) => button.text().includes('This camera'))
    await option!.trigger('click')
    await flush()
    expect(wrapper.find('button[aria-label="Stop recording"]').exists()).toBe(true)

    wrapper.unmount()
    await vi.waitFor(async () => {
      expect(await listCameraRoll()).toHaveLength(1)
    })
    expect((await listCameraRoll())[0]?.kind).toBe('video')
  })
})
