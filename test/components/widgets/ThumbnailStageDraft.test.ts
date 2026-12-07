import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThumbnailStage from '~/components/widgets/ThumbnailStage.vue'

// The builder's dry run (~/widgets/draftCheck) mounts code nobody has looked at yet, so the one
// thing that must never regress is HOW it is mounted: as a spectator, with inert embeds.

const seen: Record<string, unknown>[] = []
const Runtime = defineComponent({
  props: ['code', 'files', 'widgetId', 'zoom', 'spectator', 'embedsInert', 'stats'],
  emits: ['log'],
  setup(props, { emit, expose }) {
    seen.push({ ...props })
    emit('log', { level: 'error', message: 'totals is not defined', time: 1 })
    expose({ probe: async () => ({ rendered: true }), auditTheme() {}, auditPause() {}, auditResume() {} })
    return () => h('div', { class: 'runtime' })
  }
})

afterEach(() => { vi.useRealTimers(); seen.length = 0 })

describe('ThumbnailStage.checkDraft', () => {
  it('runs the draft unable to act, reports the crash and takes the frame down', async () => {
    const wrapper = await mountSuspended(ThumbnailStage, { global: { stubs: { WidgetsRuntime: Runtime } } })
    vi.useFakeTimers()
    const stage = wrapper.vm as unknown as { checkDraft: (files: { path: string, code: string }[]) => Promise<string[]> }
    const run = stage.checkDraft([{ path: 'index.js', code: 'export const render = () => totals' }])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await run).toEqual([expect.stringContaining('totals is not defined')])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ spectator: true, embedsInert: true, stats: 'off' })
    expect(String(seen[0]!.widgetId)).toMatch(/^thumb-stage:/)
    vi.useRealTimers()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.runtime').exists()).toBe(false)
  })
})
