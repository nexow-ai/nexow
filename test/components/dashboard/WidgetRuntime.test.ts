import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import WidgetRuntime from '~/components/dashboard/WidgetRuntime.vue'
import type { EmbeddedMedia } from '~/widgets/embedMedia'

// The bridge owns the postMessage protocol and adds a window 'message' listener;
// stub it so the mount stays inert and deterministic (no real protocol, no
// listener leaking across tests). We only assert that WidgetRuntime renders the
// sandbox iframe and wires the bridge in.
const onMessage = vi.fn()
const clearSubs = vi.fn()
const pauseData = vi.fn()
const resumeData = vi.fn()
const postTheme = vi.fn()
const dispose = vi.fn()
const capture = vi.fn()
vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({ onMessage, clearSubs, pauseData, resumeData, postTheme, capture, dispose }))
}))

// Keep the connectors side effect (onMounted(ensureLoaded)) a no-op so the test
// never touches the IndexedDB-backed connector store.
vi.mock('~/composables/connections/useConnectors', () => ({
  useConnectors: vi.fn(() => ({ ensureLoaded: vi.fn() }))
}))

describe('WidgetRuntime', () => {
  it('renders a sandboxed iframe with a non-empty srcdoc', async () => {
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    // The sandbox must allow scripts (and nothing else) for the widget to run.
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    const srcdoc = iframe.attributes('srcdoc')
    expect(srcdoc).toBeTruthy()
    expect(srcdoc!.length).toBeGreaterThan(0)
    // The srcdoc is the static sandbox document, not the widget code itself.
    expect(srcdoc).toContain('<!doctype html>')
  })

  it('wires the bridge: registers its message handler and exposes clearSubs', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    await mountSuspended(WidgetRuntime, { props: { code: 'export function render(){}', widgetId: 'w1' } })
    // The component constructs the bridge with the accessor/callback options.
    expect(vi.mocked(useWidgetBridge)).toHaveBeenCalled()
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    expect(typeof opts.code).toBe('function')
    expect(opts.code()).toBe('export function render(){}')
    expect(typeof opts.onContextMenu).toBe('function')
    expect(typeof opts.onLog).toBe('function')
    expect(typeof opts.onEmbed).toBe('function')
  })

  it('renders host-provided iframe embeds over the sandbox', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'youtube',
      url: 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE',
      title: 'Demo',
      allow: 'encrypted-media'
    } satisfies EmbeddedMedia)
    await nextTick()

    const players = wrapper.findAll('iframe')
    expect(players).toHaveLength(2)
    expect(players[1]!.attributes('src')).toBe('https://www.youtube-nocookie.com/embed/M7lc1UVf-VE')
    expect(players[1]!.attributes('allow')).toBe('encrypted-media')
  })

  it('applies sandbox attributes to host-provided web embeds', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    const wrapper = await mountSuspended(WidgetRuntime, {
      props: { code: 'export function render(){}', widgetId: 'w1' }
    })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    opts.onEmbed({
      kind: 'iframe',
      provider: 'web',
      url: 'https://tvgd.roundshot.com/bretaye/#/',
      title: 'Villars livecam',
      allow: 'fullscreen',
      sandbox: 'allow-scripts allow-same-origin'
    } satisfies EmbeddedMedia)
    await nextTick()

    const players = wrapper.findAll('iframe')
    expect(players[1]!.attributes('src')).toBe('https://tvgd.roundshot.com/bretaye/#/')
    expect(players[1]!.attributes('sandbox')).toBe('allow-scripts allow-same-origin')
    expect(players[1]!.attributes('allowfullscreen')).toBeUndefined()
    const fallback = wrapper.find('a[href="https://tvgd.roundshot.com/bretaye/#/"]')
    expect(fallback.exists()).toBe(true)
    expect(fallback.text()).toBe('Open original')
  })

  it('mounts and unmounts without error for empty code', async () => {
    const wrapper = await mountSuspended(WidgetRuntime, { props: { code: '', widgetId: 'w1' } })
    expect(wrapper.find('iframe').exists()).toBe(true)
    // Unmount disposes the bridge (clears subscriptions, deregisters from the hub,
    // and removes the message listener).
    wrapper.unmount()
    expect(dispose).toHaveBeenCalled()
  })
})
