import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsTerminal from '~/components/widgets/Terminal.vue'

// The bridge owns the postMessage protocol and registers a window listener; stub
// it so the mount stays inert. These cases are about how the Terminal host
// CONFIGURES the bridge — the repl gating itself is covered in the bridge tests.
const evaluate = vi.fn(async () => ({ ok: true, value: '2', kind: 'number' as const }))
const dispose = vi.fn()
vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({
    onMessage: vi.fn(),
    clearSubs: vi.fn(),
    pauseData: vi.fn(),
    resumeData: vi.fn(),
    postTheme: vi.fn(),
    capture: vi.fn(),
    evaluate,
    dispose
  }))
}))

const unregister = vi.fn()
vi.mock('~/widgets/hostMessageRouter', () => ({
  registerFrameHandler: vi.fn(() => unregister)
}))

describe('WidgetsTerminal', () => {
  it('renders one sandboxed iframe, hidden from layout and assistive tech', async () => {
    const wrapper = await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    // Scripts and nothing else: no allow-same-origin, so the document's origin
    // stays opaque and it cannot reach app storage or cookies.
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(iframe.attributes('aria-hidden')).toBe('true')
    expect(iframe.attributes('srcdoc')).toContain('<!doctype html>')
  })

  it('is positioned off-screen but keeps a real size', async () => {
    // ctx.mount is this frame's #root; a zero-sized document makes any layout
    // maths a pasted snippet does return nonsense.
    const wrapper = await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    const cls = wrapper.find('iframe').attributes('class') ?? ''
    expect(cls).toContain('-translate-x-full')
    expect(cls).toContain('h-[360px]')
    expect(cls).toContain('w-[480px]')
  })

  it('builds the bridge in repl mode, with no widget code and embeds inert', async () => {
    const { useWidgetBridge } = await import('~/composables/widgets/useWidgetBridge')
    await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    const opts = vi.mocked(useWidgetBridge).mock.calls.at(-1)![0]
    expect(opts.mode?.()).toBe('repl')
    // A repl frame imports nothing, so there is no module code to hand it.
    expect(opts.code()).toBe('')
    expect(opts.inertEmbeds?.()).toBe(true)
    expect(opts.widgetId()).toBe('w1')
  })

  it('runs a command through the bridge', async () => {
    const wrapper = await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    // mountSuspended nests the subject, so the exposed API lives on the child.
    const api = wrapper.findComponent(WidgetsTerminal).vm as unknown as { run: (s: string) => Promise<unknown> }
    await expect(api.run('1 + 1')).resolves.toMatchObject({ ok: true, value: '2' })
    expect(evaluate).toHaveBeenCalledWith('1 + 1')
  })

  it('swaps the document on restart, which is the only way out of a wedged session', async () => {
    const wrapper = await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    const before = wrapper.find('iframe').attributes('srcdoc')
    ;(wrapper.findComponent(WidgetsTerminal).vm as unknown as { restart: () => void }).restart()
    await wrapper.vm.$nextTick()
    // Same document, but a new key forces Vue to recreate the element.
    expect(wrapper.find('iframe').attributes('srcdoc')).toBe(before)
    expect(wrapper.findAll('iframe')).toHaveLength(1)
  })

  it('tears the bridge and the message handler down on unmount', async () => {
    const wrapper = await mountSuspended(WidgetsTerminal, { props: { widgetId: 'w1' } })
    dispose.mockClear()
    unregister.mockClear()
    wrapper.unmount()
    expect(dispose).toHaveBeenCalled()
    expect(unregister).toHaveBeenCalled()
  })
})
