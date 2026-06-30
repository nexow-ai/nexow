import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import {
  getVersionLogs,
  saveVersionLogs,
  clearVersionLogs,
  type WidgetLogEntry
} from '~/utils/widgetDb'
import { useWidgetLogs } from '~/composables/widgets/useWidgetLogs'

// Assert persistence calls and control hydration without real IndexedDB.
vi.mock('~/utils/widgetDb', () => ({
  getVersionLogs: vi.fn(),
  saveVersionLogs: vi.fn(),
  clearVersionLogs: vi.fn()
}))

const mockGet = vi.mocked(getVersionLogs)
const mockSave = vi.mocked(saveVersionLogs)
const mockClear = vi.mocked(clearVersionLogs)

const entry = (message: string): WidgetLogEntry => ({ level: 'log', message, time: 0 })

// useWidgetLogs registers onBeforeUnmount, so it must run inside a component setup.
// Mount a tiny host that exposes the composable API for the test to drive.
async function mountLogs() {
  let api!: ReturnType<typeof useWidgetLogs>
  const wrapper = await mountSuspended({
    setup() {
      api = useWidgetLogs()
      return () => h('div')
    }
  })
  return { wrapper, api: () => api }
}

describe('useWidgetLogs', () => {
  beforeEach(() => {
    mockGet.mockReset().mockResolvedValue([])
    mockSave.mockReset().mockResolvedValue(undefined)
    mockClear.mockReset().mockResolvedValue(undefined)
  })

  // Safety net: if a test enables fake timers, always restore real ones so a
  // later `mountSuspended` (which awaits real microtasks/timers) can't deadlock.
  afterEach(() => {
    vi.useRealTimers()
  })

  it('onLog appends entries and caps retained history at 500', async () => {
    const { api } = await mountLogs()
    const { logs, onLog } = api()
    for (let i = 0; i < 520; i++) onLog(entry(`m${i}`))

    expect(logs.value.length).toBe(500)
    // Oldest dropped, newest kept.
    expect(logs.value[0]!.message).toBe('m20')
    expect(logs.value.at(-1)!.message).toBe('m519')
  })

  it('hydrateFor sets the active version and loads its recent logs (limit 100)', async () => {
    mockGet.mockResolvedValue([entry('persisted')])
    const { api } = await mountLogs()
    const { logs, activeVersionId, hydrateFor } = api()

    await hydrateFor('v-9')

    expect(activeVersionId.value).toBe('v-9')
    expect(mockGet).toHaveBeenCalledWith('v-9', 100)
    expect(logs.value).toEqual([entry('persisted')])
  })

  it('hydrateFor(null) clears the active version and empties logs without a DB read', async () => {
    const { api } = await mountLogs()
    const { logs, activeVersionId, hydrateFor } = api()

    await hydrateFor(null)

    expect(activeVersionId.value).toBeNull()
    expect(logs.value).toEqual([])
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('clearLogs empties the buffer and clears the persisted logs for the active version', async () => {
    const { api } = await mountLogs()
    const { logs, onLog, clearLogs, hydrateFor } = api()
    await hydrateFor('v-3')
    onLog(entry('a'))
    expect(logs.value.length).toBe(1)

    await clearLogs()

    expect(logs.value).toEqual([])
    expect(mockClear).toHaveBeenCalledWith('v-3')
  })

  it('debounced onLog persists once after 800ms when a version is active', async () => {
    // Mount + hydrate under REAL timers: mountSuspended awaits real
    // microtasks/timers, so fake timers active during the mount would deadlock.
    const { api } = await mountLogs()
    const { onLog, hydrateFor } = api()
    await hydrateFor('v-7')

    // Switch to fake timers only for the debounce window itself.
    vi.useFakeTimers()
    onLog(entry('a'))
    onLog(entry('b'))
    expect(mockSave).not.toHaveBeenCalled()

    // advanceTimersByTimeAsync fires the setTimeout AND flushes the microtasks
    // the async flushLogs awaits (the resolved saveVersionLogs mock).
    await vi.advanceTimersByTimeAsync(800)

    expect(mockSave).toHaveBeenCalledTimes(1)
    expect(mockSave).toHaveBeenCalledWith('v-7', expect.arrayContaining([entry('a'), entry('b')]))
  })

  it('flushLogs persists immediately for the active version', async () => {
    // No fake timers needed: flushLogs awaits the (mocked, resolved)
    // saveVersionLogs directly, so a plain await is deterministic.
    const { api } = await mountLogs()
    const { onLog, flushLogs, hydrateFor } = api()
    await hydrateFor('v-2')
    onLog(entry('x'))

    await flushLogs()

    expect(mockSave).toHaveBeenCalledWith('v-2', expect.arrayContaining([entry('x')]))
  })
})
