// @vitest-environment nuxt
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import CameraEmbed from '~/components/widgets/CameraEmbed.vue'
import { listCameraRoll } from '~/capture/cameraRoll'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import { __resetCameraRollForTests } from '~/composables/capture/useCameraRoll'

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
})
