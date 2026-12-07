import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ThumbnailStage from '~/components/widgets/ThumbnailStage.vue'

// The builder's dry run (~/widgets/draftCheck) mounts code nobody has looked at yet, so the one
// thing that must never regress is HOW it is mounted: as a spectator, with inert embeds. The
// other is WHEN it is judged: from its first paint, never from a fixed delay after mounting.

const seen: Record<string, unknown>[] = []
let logs: { level: string, message: string, time: number }[] = []
/** What each successive probe answers. */
let probes: { rendered: boolean }[] = []
/** When the stub reports its first paint (ms after mount), or never. */
let revealAfter: number | null = 0

const Runtime = defineComponent({
  props: ['code', 'files', 'widgetId', 'zoom', 'spectator', 'embedsInert', 'stats'],
  emits: ['log', 'revealed'],
  setup(props, { emit, expose }) {
    seen.push({ ...props })
    for (const l of logs) emit('log', l)
    if (revealAfter != null) setTimeout(() => emit('revealed'), revealAfter)
    let n = 0
    expose({ probe: async () => probes[Math.min(n++, probes.length - 1)] ?? { rendered: true }, auditTheme() {}, auditPause() {}, auditResume() {} })
    return () => h('div', { class: 'runtime' })
  }
})

afterEach(() => {
  vi.useRealTimers()
  seen.length = 0
  logs = []
  probes = []
  revealAfter = 0
})

async function runCheck(advanceMs: number) {
  const wrapper = await mountSuspended(ThumbnailStage, { global: { stubs: { WidgetsRuntime: Runtime } } })
  vi.useFakeTimers()
  const stage = wrapper.vm as unknown as { checkDraft: (files: { path: string, code: string }[]) => Promise<string[]> }
  const run = stage.checkDraft([{ path: 'index.js', code: 'export const render = () => {}' }])
  await vi.advanceTimersByTimeAsync(advanceMs)
  return { wrapper, findings: await run }
}

describe('ThumbnailStage.checkDraft', () => {
  it('runs the draft unable to act, reports the crash and takes the frame down', async () => {
    logs = [{ level: 'error', message: 'totals is not defined', time: 1 }]
    const { wrapper, findings } = await runCheck(4_000)
    expect(findings).toEqual([expect.stringContaining('totals is not defined')])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ spectator: true, embedsInert: true, stats: 'off' })
    expect(String(seen[0]!.widgetId)).toMatch(/^thumb-stage:/)
    vi.useRealTimers()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.runtime').exists()).toBe(false)
  })

  // Seen on x-dev: a one-line colour change was reported as "showed nothing at all" while
  // the draft was still booting, and the model rewrote a working widget to answer it.
  it('says nothing about the pixels of a draft that never finished booting', async () => {
    revealAfter = null
    probes = [{ rendered: false }]
    expect((await runCheck(8_000)).findings).toEqual([])
  })

  it('judges a slow boot from its first paint, not from when it was mounted', async () => {
    revealAfter = 4_000
    probes = [{ rendered: true }]
    expect((await runCheck(8_000)).findings).toEqual([])
  })

  it('takes a blank reading twice before calling it a finding', async () => {
    probes = [{ rendered: false }, { rendered: true }]
    expect((await runCheck(5_000)).findings).toEqual([])
  })

  it('still reports a draft that stays blank once it has painted', async () => {
    probes = [{ rendered: false }, { rendered: false }]
    expect((await runCheck(5_000)).findings).toEqual([expect.stringContaining('showed nothing at all')])
  })
})
