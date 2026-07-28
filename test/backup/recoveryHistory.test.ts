// @vitest-environment happy-dom
//
// The recovery store is the ONLY thing standing between a destructive replace (a cloud pull,
// a merge, an account switch away from signed-out work, a backup restore) and permanent data
// loss. It used to keep exactly one snapshot under a fixed key, which meant the copy
// protecting one action was silently destroyed by the next: stash your signed-out work during
// an account switch, let a routine cloud pull happen, and the undo for that work was gone.
//
// It is now a bounded history. These tests lock that in.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { BackupBundle } from '~/backup'
import {
  saveRecoverySnapshot,
  listRecoverySnapshots,
  getRecoverySnapshot,
  clearRecoverySnapshot,
  openRecoveryBundle,
  summarize
} from '~/backup/recovery'

// The device vault is a WebCrypto/IndexedDB affair — irrelevant here, and its non-extractable
// key doesn't exist in happy-dom. Seal/open as identity so the credential path is exercised.
vi.mock('~/utils/security/deviceVault', () => ({
  sealSecret: vi.fn(async (s: string) => ({ _nxsealed: 1, ct: s, iv: '' })),
  openSecret: vi.fn(async (v: { ct: string }) => v.ct),
  isSealed: vi.fn((v: unknown) => !!v && typeof v === 'object' && (v as { _nxsealed?: number })._nxsealed === 1),
  resealToActive: vi.fn(async (v: unknown) => v)
}))

function bundleWith(widgetIds: string[], connections: { id: string }[] = []): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: true,
    local: {},
    widgets: {
      widgets: widgetIds.map((id) => ({ widgetId: id })),
      logs: [],
      library: [],
      links: [],
      state: [],
      groups: [],
      usage: []
    },
    connections,
    secrets: []
  } as unknown as BackupBundle
}

beforeEach(async () => {
  await clearRecoverySnapshot() // wipe the whole history between tests
})

describe('recovery history', () => {
  it('keeps a snapshot per destructive action instead of one shared slot', async () => {
    await saveRecoverySnapshot(bundleWith(['anon-work']), 'switch')
    await saveRecoverySnapshot(bundleWith(['pre-pull']), 'pull')

    const all = await listRecoverySnapshots()
    expect(all).toHaveLength(2)
    // Newest first.
    expect(all[0]!.reason).toBe('pull')
    expect(all[1]!.reason).toBe('switch')
    // THE REGRESSION: the signed-out work stashed by the switch must still be restorable
    // after an unrelated pull. Under the old single-slot store it was gone.
    const anon = all.find((s) => s.reason === 'switch')!
    expect(anon.bundle.widgets!.widgets).toHaveLength(1)
    expect((anon.bundle.widgets!.widgets[0] as { widgetId: string }).widgetId).toBe('anon-work')
  })

  it('getRecoverySnapshot returns the newest', async () => {
    await saveRecoverySnapshot(bundleWith(['old']), 'switch')
    await saveRecoverySnapshot(bundleWith(['new']), 'import')
    expect((await getRecoverySnapshot())!.reason).toBe('import')
  })

  it('records what each snapshot would give back', async () => {
    const snap = await saveRecoverySnapshot(bundleWith(['a', 'b'], [{ id: 'c1' }]), 'import')
    expect(snap!.summary).toEqual({ widgets: 2, library: 0, groups: 0, connections: 1 })
  })

  it('prunes to a bounded history rather than growing without limit', async () => {
    for (let i = 0; i < 14; i++) await saveRecoverySnapshot(bundleWith([`w${i}`]), 'pull')
    const all = await listRecoverySnapshots()
    expect(all).toHaveLength(10) // MAX_SNAPSHOTS
    // The 10 kept are the NEWEST 10 — w13 survives, w0 does not.
    const ids = all.flatMap((s) => s.bundle.widgets!.widgets.map((w) => (w as { widgetId: string }).widgetId))
    expect(ids).toContain('w13')
    expect(ids).not.toContain('w0')
  })

  it('restoring one snapshot does not consume the others', async () => {
    await saveRecoverySnapshot(bundleWith(['keep']), 'switch')
    const target = await saveRecoverySnapshot(bundleWith(['restore-me']), 'pull')

    await clearRecoverySnapshot(target!.id) // what restoreRecovery does

    const left = await listRecoverySnapshots()
    expect(left).toHaveLength(1)
    expect(left[0]!.reason).toBe('switch')
  })

  it('never stores plaintext credentials, but gives them back on open', async () => {
    const snap = await saveRecoverySnapshot(bundleWith(['w'], [{ id: 'binance' }]), 'pull')
    // At rest: credentials stripped out of the bundle.
    expect(snap!.bundle.connections).toEqual([])
    expect(snap!.credentialsSealed).toBeDefined()
    // On restore: handed back.
    const reopened = await openRecoveryBundle(snap!)
    expect(reopened.connections).toEqual([{ id: 'binance' }])
  })

  it('clearRecoverySnapshot() with no id wipes the whole history (device wipe)', async () => {
    await saveRecoverySnapshot(bundleWith(['a']), 'pull')
    await saveRecoverySnapshot(bundleWith(['b']), 'import')
    await clearRecoverySnapshot()
    expect(await listRecoverySnapshots()).toEqual([])
  })
})

describe('summarize', () => {
  it('counts an empty bundle as nothing', () => {
    expect(summarize(bundleWith([]))).toEqual({ widgets: 0, library: 0, groups: 0, connections: 0 })
  })
})
