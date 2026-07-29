// Where a build step's code comes from. The conversation deliberately does NOT
// store the source (it would double every module in IndexedDB and in the thread's
// cloud replication), so the window has to resolve it: the live stream while the
// build runs, the widget's saved version once it doesn't.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import CopilotBuildStream from '~/components/copilot/CopilotBuildStream.vue'
import { useWidgetGeneration, clearWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'

const db = vi.hoisted(() => ({ getActiveVersion: vi.fn(async () => ({ id: 'v1', code: 'saved()' })) }))
vi.mock('~/widgets/db', () => db)

const stubs = { UIcon: true }

describe('CopilotBuildStream', () => {
  beforeEach(() => {
    db.getActiveVersion.mockClear()
    clearWidgetGeneration('w9')
  })

  it('renders the live stream while the widget is being written', async () => {
    const gen = useWidgetGeneration('w9')
    gen.streamedCode.value = 'export function render() {}'
    gen.generating.value = true

    const wrapper = await mountSuspended(CopilotBuildStream, {
      props: { build: { widgetId: 'w9', mode: 'create' }, running: true },
      global: { stubs }
    })
    const view = wrapper.findComponent({ name: 'CodeStreamView' })
    expect(view.props('code')).toBe('export function render() {}')
    expect(view.props('busy')).toBe(true)
    // The saved version is irrelevant while something is streaming.
    expect(db.getActiveVersion).not.toHaveBeenCalled()
  })

  it('falls back to the saved version for a settled step (reload / History)', async () => {
    const wrapper = await mountSuspended(CopilotBuildStream, {
      props: { build: { widgetId: 'w9', mode: 'create' } },
      global: { stubs }
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(db.getActiveVersion).toHaveBeenCalledWith('w9')
    expect(wrapper.findComponent({ name: 'CodeStreamView' }).props('code')).toBe('saved()')
  })

  it('survives a widget whose version can no longer be read', async () => {
    db.getActiveVersion.mockRejectedValueOnce(new Error('gone'))
    const wrapper = await mountSuspended(CopilotBuildStream, {
      props: { build: { widgetId: 'w9', mode: 'refine' } },
      global: { stubs }
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(wrapper.findComponent({ name: 'CodeStreamView' }).props('code')).toBe('')
  })
})
