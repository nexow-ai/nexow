// The live deps of the automations migration: the drain that has to get the
// converted records to the cloud BEFORE the migrate route deploys them (the route
// reads the widget doc there), and the one-run-at-a-time guard for the two boot
// paths that can both start it.
//
// The outbox is single-flight: a flush already in the air when the records were
// queued resolves WITHOUT them — the first-boot "Widget not found" this guards.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const { queue, flushOutbox, records, migrateAutomationsIfNeeded } = vi.hoisted(() => {
  const queue = new Set<string>()
  return {
    queue,
    flushOutbox: vi.fn(async () => true),
    records: new Map<string, { versions: { id: string }[] }>(),
    migrateAutomationsIfNeeded: vi.fn()
  }
})

vi.mock('~/sync/outbox', () => ({
  enqueueDoc: vi.fn(),
  flushOutbox,
  hasPendingWrite: (collection: string, docId: string) => queue.has(`${collection}/${docId}`)
}))
vi.mock('~/widgets/db', () => ({
  createWidgetRecord: vi.fn(),
  getWidgetRecord: vi.fn(async (id: string) => records.get(id) ?? null),
  newId: () => 'id',
  setWidgetChat: vi.fn()
}))
vi.mock('~/widgets/apps/convert/migrateAutomations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/apps/convert/migrateAutomations')>()),
  migrateAutomationsIfNeeded
}))
vi.mock('~/composables/widgets/useDashboards', () => ({ useDashboards: () => ({ createScreenWithWidgets: vi.fn(), setActive: vi.fn() }) }))
vi.mock('~/composables/ui-chrome/useNoticeHistory', () => ({ useNoticeHistory: () => ({ record: vi.fn() }) }))
mockNuxtImport('useAuth', () => () => ({ userId: { value: 'u1' }, profile: { value: { username: 'alex' } } }))
mockNuxtImport('useSupabaseClient', () => () => ({}))

import { drainWidgetWrites, runAutomationsMigration } from '~/composables/widgets/useAutomationsMigration'

beforeEach(() => {
  queue.clear()
  records.clear()
  flushOutbox.mockReset()
  migrateAutomationsIfNeeded.mockReset()
})

describe('drainWidgetWrites', () => {
  it('flushes again when a stale in-flight flush resolved without the records', async () => {
    records.set('w1', { versions: [{ id: 'v1' }, { id: 'v2' }] })
    queue.add('widget/w1').add('widget-version/w1:v1').add('widget-version/w1:v2')
    // First call: the flush that was already running — drains nothing of ours.
    flushOutbox.mockImplementationOnce(async () => false)
    flushOutbox.mockImplementationOnce(async () => { queue.clear(); return true })
    await expect(drainWidgetWrites(['w1'])).resolves.toBe(true)
    expect(flushOutbox).toHaveBeenCalledTimes(2)
  })

  it('watches the version docs too, not just the head', async () => {
    records.set('w1', { versions: [{ id: 'v1' }] })
    queue.add('widget-version/w1:v1')
    flushOutbox.mockImplementationOnce(async () => true) // head already gone, version still queued
    flushOutbox.mockImplementationOnce(async () => { queue.delete('widget-version/w1:v1'); return true })
    await expect(drainWidgetWrites(['w1'])).resolves.toBe(true)
    expect(flushOutbox).toHaveBeenCalledTimes(2)
  })

  it('one flush when nothing of ours is queued; unrelated writes do not hold it', async () => {
    records.set('w1', { versions: [{ id: 'v1' }] })
    queue.add('screen/s1')
    flushOutbox.mockImplementation(async () => false)
    await expect(drainWidgetWrites(['w1'])).resolves.toBe(true)
    expect(flushOutbox).toHaveBeenCalledTimes(1)
  })

  it('gives up after its budget and reports false', async () => {
    vi.useFakeTimers()
    try {
      queue.add('widget/w1')
      flushOutbox.mockImplementation(async () => false)
      const done = drainWidgetWrites(['w1'])
      await vi.advanceTimersByTimeAsync(16_000)
      await expect(done).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('runAutomationsMigration', () => {
  it('one run at a time: a second call while the first is running shares it', async () => {
    let finish!: (v: unknown) => void
    migrateAutomationsIfNeeded.mockImplementation(() => new Promise((r) => { finish = r }))
    const a = runAutomationsMigration()
    const b = runAutomationsMigration()
    expect(b).toBe(a)
    expect(migrateAutomationsIfNeeded).toHaveBeenCalledTimes(1)
    finish({ skipped: true })
    await expect(a).resolves.toEqual({ skipped: true })
    // Once settled, the next call runs again (its gate makes it a no-op in practice).
    migrateAutomationsIfNeeded.mockResolvedValue({ skipped: true })
    await runAutomationsMigration()
    expect(migrateAutomationsIfNeeded).toHaveBeenCalledTimes(2)
  })

  it('hands the drain to the runner as its flush dep', async () => {
    migrateAutomationsIfNeeded.mockResolvedValue({ skipped: true })
    await runAutomationsMigration()
    const deps = migrateAutomationsIfNeeded.mock.calls[0]![0]
    expect(deps.flush).toBe(drainWidgetWrites)
  })
})
