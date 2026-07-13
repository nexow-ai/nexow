// @vitest-environment node
//
// The sync IDENTITY (bundleChecksum) must ignore exactly what the CHANGE-DETECTION
// layer (domainHashes) ignores: widget logs, runtime state, token usage and rendered
// thumbnails. All four churn at runtime with zero user edits.
//
// When the checksum tracked them, a device that the user never touched still hashed
// differently on every boot, which made `localChanged` permanently true in
// decideReconcile. A clean device whose cloud had moved then routed to 'prompt' (the
// merge sheet + a full cloud download) instead of a silent fast-forward 'pull', and
// maybeAutoPush re-uploaded the whole bundle every 20s forever.

import { describe, it, expect } from 'vitest'
import type { BackupBundle } from '~/backup'
import { bundleChecksum } from '~/sync'
import { domainHashes } from '~/sync/domains'
import { decideReconcile } from '~/sync/reconcile'

/** A settled device: one widget the user made, plus runtime telemetry. */
function bundle(telemetry: { logs?: unknown[]; state?: unknown[]; usage?: unknown[]; thumbnails?: unknown[] } = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: { 'nexow-theme': 'dark' },
    widgets: {
      widgets: [{ widgetId: 'w1', versions: [], activeVersionId: null }],
      library: [],
      links: [],
      groups: [],
      logs: telemetry.logs ?? [],
      state: telemetry.state ?? [],
      usage: telemetry.usage ?? [],
      thumbnails: telemetry.thumbnails ?? []
    },
    connections: [],
    secrets: []
  } as unknown as BackupBundle
}

/** Same user content, but the widget ran: it logged, persisted ctx.state, burned
 *  tokens and re-rendered its preview. The user edited nothing. */
const IDLE = bundle()
const AFTER_A_RUN = bundle({
  logs: [{ level: 'log', message: 'tick', time: 1 }],
  state: [{ widgetId: 'w1', state: { lastPrice: 42 } }],
  usage: [{ id: 'u1', tokens: 120 }],
  thumbnails: [{ widgetId: 'w1', dataUrl: 'data:image/png;base64,AAAA' }]
})

describe('bundleChecksum ignores runtime telemetry', () => {
  it('domainHashes already ignore it (the reference behaviour)', () => {
    expect(domainHashes(AFTER_A_RUN)).toEqual(domainHashes(IDLE))
  })

  it('the checksum must ignore it too — otherwise an untouched device is never "clean"', async () => {
    expect(await bundleChecksum(AFTER_A_RUN)).toBe(await bundleChecksum(IDLE))
  })

  it('a real user edit still changes the checksum', async () => {
    const edited = bundle()
    edited.widgets!.widgets = [{ widgetId: 'w1', versions: [{ id: 'v2' }], activeVersionId: 'v2' }] as never
    expect(await bundleChecksum(edited)).not.toBe(await bundleChecksum(IDLE))
  })
})

describe('bundleChecksum ignores ephemeral device chrome', () => {
  it('dismissing a splash / flipping a panel is not an edit', async () => {
    const chrome = bundle()
    // classifyLocalKey() files these as 'ephemeral' — they ride the bundle but must not
    // make an otherwise-idle device look dirty.
    chrome.local = { ...chrome.local, 'nexow-welcome-dismissed': '1', 'nexow-selection': '["w1"]' }
    expect(await bundleChecksum(chrome)).toBe(await bundleChecksum(IDLE))
  })

  it('but a durable settings key still counts', async () => {
    const themed = bundle()
    themed.local = { ...themed.local, 'nexow-theme': 'light' } // was 'dark'
    expect(await bundleChecksum(themed)).not.toBe(await bundleChecksum(IDLE))
  })

  it('and a durable layout key still counts', async () => {
    const laid = bundle()
    laid.local = { ...laid.local, 'nexow:dashboards:v2': '[{"id":"s2"}]' }
    expect(await bundleChecksum(laid)).not.toBe(await bundleChecksum(IDLE))
  })
})

describe('bundleChecksum ignores the ORDER of the id-keyed collections', () => {
  // Where a collection comes from decides its order: IndexedDB hands widgets back in
  // primary-key order, a merge hands them back in union order (ours, then theirs). Those are
  // two views of the same set. While the checksum hashed them as sequences, a device came out
  // of every sign-in merge with a checksum that didn't match its own storage — so it read as
  // dirty and pushed a redundant snapshot on the very next reconcile, for no edit at all.
  function twoWidgets(order: string[]): BackupBundle {
    const b = bundle()
    b.widgets!.widgets = order.map((id) => ({ widgetId: id, versions: [], activeVersionId: null })) as never
    b.widgets!.library = order.map((id) => ({ id: `lib-${id}` })) as never
    return b
  }

  it('reordering the same widgets is not an edit', async () => {
    expect(await bundleChecksum(twoWidgets(['a', 'b']))).toBe(await bundleChecksum(twoWidgets(['b', 'a'])))
  })

  it('domainHashes agree — the two layers must draw the same line', () => {
    expect(domainHashes(twoWidgets(['a', 'b']))).toEqual(domainHashes(twoWidgets(['b', 'a'])))
  })

  it('but ADDING a widget still changes the checksum', async () => {
    expect(await bundleChecksum(twoWidgets(['a', 'b', 'c']))).not.toBe(await bundleChecksum(twoWidgets(['a', 'b'])))
  })
})

describe('telemetry churn must not fabricate a conflict', () => {
  it('a clean device whose cloud moved fast-forward PULLS (it must not prompt)', async () => {
    // Baseline was fingerprinted at rev 4. Since then this device only RAN widgets —
    // no user edit — while another device pushed rev 5.
    const baselineChecksum = await bundleChecksum(IDLE)
    const localChecksum = await bundleChecksum(AFTER_A_RUN)

    const action = decideReconcile({
      localHasContent: true,
      localHasSyncableState: true,
      localChecksum,
      baselineChecksum,
      localRevision: 4,
      meta: {
        revision: 5,
        checksum: 'whatever-the-peer-pushed',
        updated_at: null,
        device_id: 'peer',
        includes_secrets: false,
        storage_path: 'u/5.json',
        bundle_version: 1
      } as never
    })

    // 'prompt' here is the bug: it opens the merge sheet and downloads the whole
    // cloud bundle because telemetry made us look locally-edited.
    expect(action).toBe('pull')
  })
})
