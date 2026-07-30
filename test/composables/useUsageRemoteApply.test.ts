// Token usage across devices.
//
// Usage events have always replicated as `usage` docs, but nothing re-read them, so
// an open Account → Usage tab showed a total that stopped moving while the other
// device (or a background build) kept spending. This drives the real path: cloud
// mode, the real cloudDb store, a peer's row arriving through applyRemoteRows, and
// the applier useUsage registers.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { DocRow } from '~/sync/docTypes'
import type { UsageEvent } from '~/account/usageDb'
// NOT __resetReplicator: it clears the applier useUsage registers on first call, and
// re-registering is guarded by a module flag — a reset here would silently disarm the
// very wiring under test.
import { applyRemoteRows } from '~/sync/replicator'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import { setStorageMode } from '~/sync/mode'
import { useUsage } from '~/composables/account/useUsage'
import { zeroUsage } from '~/codegen/usage'

let clock = 0

function usageEvent(id: string, label: string, inputTokens: number): UsageEvent {
  clock += 1
  return {
    id,
    time: Date.parse('2026-07-29T00:00:00.000Z') + clock * 1000,
    kind: 'widget',
    mode: 'platform',
    model: 'claude-opus-5',
    label,
    usage: { ...zeroUsage(), inputTokens, outputTokens: 10 }
  }
}

/** A usage row as another device's generation left it. */
function usageRow(event: UsageEvent): DocRow {
  return {
    collection: 'usage',
    docId: event.id,
    data: event,
    deleted: false,
    origin: 'peer-dev:1',
    updatedAt: new Date(event.time).toISOString()
  }
}

/** The applier calls load() without awaiting (it must never block a pull). */
function flush() {
  return new Promise((r) => setTimeout(r, 10))
}

beforeEach(() => {
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  setStorageMode('cloud')
  clock = 0
})

afterEach(() => {
  setStorageMode('local')
})

// ORDER MATTERS: useUsage's list + `loaded` flag are module singletons (shared with
// the Account panel by design), and nothing resets `loaded` back to false — so the
// "never opened" case has to run while it still is.
describe('usage sync across devices', () => {
  it('does not fetch for a tab that was never opened', async () => {
    const { events, loaded } = useUsage()
    // A fresh tab: nothing has loaded the history, so a remote row must not spend a
    // read — the tab's own load() will see it whenever it opens.
    expect(loaded.value).toBe(false)
    applyRemoteRows([usageRow(usageEvent('u3', 'unseen', 10))])
    await flush()
    expect(events.value).toEqual([])
    expect(loaded.value).toBe(false)
  })

  it('a peer\'s generation lands in an already-loaded Usage tab, totals included', async () => {
    const { events, totals, load } = useUsage()
    applyRemoteRows([usageRow(usageEvent('u1', 'first', 100))])
    // The tab is open: this is what UsageTab.vue does on mount.
    await load()
    expect(events.value.map((e) => e.label)).toEqual(['first'])
    expect(totals.value.inputTokens).toBe(100)

    // The phone generates something while the desktop sits on the tab.
    applyRemoteRows([usageRow(usageEvent('u2', 'from the phone', 250))])
    await flush()

    expect(events.value.map((e) => e.label)).toEqual(['from the phone', 'first'])
    expect(totals.value.inputTokens).toBe(350)
  })
})
