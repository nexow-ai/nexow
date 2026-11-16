// /embed/kwami: the avatar page the mobile app drives. No session — everything it draws
// arrives over the bridge, and what it has to say goes back through the app's handler.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import KwamiPage from '~/pages/embed/kwami.vue'
import { DEFAULT_BLOB_CONFIG } from '~/kwami/blobConfig'

type Bridge = { post(message: unknown): boolean }
type Host = Window & { nexowKwami?: Bridge, flutter_inappwebview?: { callHandler: ReturnType<typeof vi.fn> } }
const host = () => window as unknown as Host

enableAutoUnmount(afterEach)

const Stage = {
  name: 'KwamiEmbedStage',
  props: ['blob', 'avatar', 'state', 'level'],
  emits: ['ready', 'failed', 'tap', 'catalog'],
  template: '<div data-stage />'
}

async function mountPage() {
  const page = await mountSuspended(KwamiPage, {
    route: '/embed/kwami',
    global: { stubs: { ClientOnly: { template: '<slot />' }, KwamiEmbedStage: Stage } }
  })
  await flushPromises()
  return page
}

beforeEach(() => {
  host().flutter_inappwebview = { callHandler: vi.fn() }
})
afterEach(() => {
  delete host().flutter_inappwebview
})

describe('/embed/kwami', () => {
  it('starts on the default Kwami, at rest', async () => {
    const stage = (await mountPage()).findComponent(Stage)
    expect(stage.props('state')).toBe('idle')
    expect(stage.props('level')).toBe(0)
    expect(stage.props('avatar').renderer).toBe('blob-xyz')
    expect(stage.props('blob').skin).toBe(DEFAULT_BLOB_CONFIG.skin)
  })

  it('draws what the app posts', async () => {
    const page = await mountPage()
    const bridge = host().nexowKwami!
    expect(bridge.post({ type: 'state', state: 'speaking' })).toBe(true)
    expect(bridge.post(JSON.stringify({ type: 'level', level: 0.6 }))).toBe(true)
    expect(bridge.post({ type: 'config', blob: { ...DEFAULT_BLOB_CONFIG, skin: 'chrome' }, avatar: { renderer: 'jarvis' } })).toBe(true)
    await flushPromises()
    const stage = page.findComponent(Stage)
    expect(stage.props('state')).toBe('speaking')
    expect(stage.props('level')).toBe(0.6)
    expect(stage.props('blob').skin).toBe('chrome')
    expect(stage.props('avatar').renderer).toBe('jarvis')
  })

  it('ignores a message it does not know', async () => {
    const page = await mountPage()
    expect(host().nexowKwami!.post({ type: 'navigate', url: 'https://example.com' })).toBe(false)
    await flushPromises()
    expect(page.findComponent(Stage).props('state')).toBe('idle')
  })

  it('tells the app when the avatar is ready, failed or tapped', async () => {
    const page = await mountPage()
    const stage = page.findComponent(Stage)
    const call = host().flutter_inappwebview!.callHandler
    stage.vm.$emit('ready', 'blob-xyz', 'gl')
    expect(call).toHaveBeenLastCalledWith('nexowKwami', { type: 'ready', renderer: 'blob-xyz', path: 'gl' })
    stage.vm.$emit('tap')
    expect(call).toHaveBeenLastCalledWith('nexowKwami', { type: 'tap' })
    stage.vm.$emit('failed', 'unsupported')
    expect(call).toHaveBeenLastCalledWith('nexowKwami', { type: 'error', reason: 'unsupported' })
  })

  it('hands the app the library\'s presets', async () => {
    const page = await mountPage()
    const presets = [{ id: 'lava-flow', name: 'Lava', look: {} }]
    page.findComponent(Stage).vm.$emit('catalog', presets)
    expect(host().flutter_inappwebview!.callHandler).toHaveBeenLastCalledWith('nexowKwami', { type: 'catalog', presets })
  })

  it('repeats its status when the app\'s bridge comes up late', async () => {
    const call = host().flutter_inappwebview!.callHandler
    delete host().flutter_inappwebview
    const page = await mountPage()
    page.findComponent(Stage).vm.$emit('ready', 'jarvis', 'gl')
    expect(call).not.toHaveBeenCalled()
    host().flutter_inappwebview = { callHandler: call }
    window.dispatchEvent(new Event('flutterInAppWebViewPlatformReady'))
    expect(call).toHaveBeenCalledWith('nexowKwami', { type: 'ready', renderer: 'jarvis', path: 'gl' })
  })

  it('takes its bridge away with the page', async () => {
    const page = await mountPage()
    expect(host().nexowKwami).toBeDefined()
    page.unmount()
    expect(host().nexowKwami).toBeUndefined()
  })
})
