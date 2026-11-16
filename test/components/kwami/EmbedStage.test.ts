// The embed's stage. This DOM has no WebGL2, which is exactly the path a phone without it
// takes: the CPU blob, or — when even a 2D canvas is missing — a failure the app can read
// (it then shows its own native orb).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import EmbedStage from '~/components/kwami/EmbedStage.vue'
import { embedConfig } from '~/kwami/embedBridge'

const software = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }))
vi.mock('~/kwami/softwareBlob', () => ({ startSoftwareBlob: software.start }))

enableAutoUnmount(afterEach)
afterEach(() => vi.clearAllMocks())

const props = () => ({ ...embedConfig(undefined, undefined), state: 'idle' as const, level: 0 })

describe('KwamiEmbedStage', () => {
  it('draws the CPU blob without WebGL2 and says so', async () => {
    software.start.mockReturnValue(software.stop)
    const wrapper = await mountSuspended(EmbedStage, { props: props() })
    await flushPromises()
    expect(software.start).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('ready')?.[0]).toEqual(['blob-xyz', 'cpu'])
    expect(wrapper.attributes('data-status')).toBe('ready')
    expect(wrapper.attributes('data-path')).toBe('cpu')
    wrapper.unmount()
    expect(software.stop).toHaveBeenCalledTimes(1)
  })

  it('reads the live config on every frame of the CPU blob', async () => {
    software.start.mockReturnValue(software.stop)
    const wrapper = await mountSuspended(EmbedStage, { props: props() })
    await flushPromises()
    const read = software.start.mock.calls[0]![1] as () => { skin: string }
    const next = embedConfig({ ...props().blob, skin: 'chrome' }, undefined)
    await wrapper.setProps({ blob: next.blob })
    expect(read().skin).toBe('chrome')
  })

  it('reports a failure when nothing can draw', async () => {
    software.start.mockImplementation(() => {
      throw new Error('2d context unavailable')
    })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wrapper = await mountSuspended(EmbedStage, { props: props() })
    await flushPromises()
    expect(wrapper.emitted('failed')?.[0]).toEqual(['unsupported'])
    expect(wrapper.attributes('data-status')).toBe('failed')
    spy.mockRestore()
  })

  it('turns two quick touches into one tap', async () => {
    software.start.mockReturnValue(software.stop)
    const wrapper = await mountSuspended(EmbedStage, { props: props() })
    await flushPromises()
    await wrapper.trigger('pointerup', { clientX: 100, clientY: 100 })
    expect(wrapper.emitted('tap')).toBeUndefined()
    await wrapper.trigger('pointerup', { clientX: 104, clientY: 98 })
    expect(wrapper.emitted('tap')).toHaveLength(1)
    // A third touch starts over.
    await wrapper.trigger('pointerup', { clientX: 104, clientY: 98 })
    expect(wrapper.emitted('tap')).toHaveLength(1)
  })

  it('does not take two touches far apart for a double tap', async () => {
    software.start.mockReturnValue(software.stop)
    const wrapper = await mountSuspended(EmbedStage, { props: props() })
    await flushPromises()
    await wrapper.trigger('pointerup', { clientX: 10, clientY: 10 })
    await wrapper.trigger('pointerup', { clientX: 240, clientY: 300 })
    expect(wrapper.emitted('tap')).toBeUndefined()
  })
})
