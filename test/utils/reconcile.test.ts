// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { decideReconcile, type ReconcileInput } from '~/sync/reconcile'
import type { SyncMeta } from '~/sync'

/** A populated server metadata row at the given revision. */
function meta(overrides: Partial<SyncMeta> = {}): SyncMeta {
  return {
    revision: 1,
    updated_at: null,
    device_id: null,
    includes_secrets: false,
    storage_path: 'u/1.json',
    checksum: 'cloud-sum',
    bundle_version: 1,
    ...overrides
  }
}

function decide(overrides: Partial<ReconcileInput>) {
  // localHasSyncableState defaults to mirror localHasContent (real content is always
  // syncable state); the settings-only cases below set it explicitly.
  return decideReconcile({
    localHasContent: false,
    localHasSyncableState: overrides.localHasContent ?? false,
    localChecksum: 'local-sum',
    baselineChecksum: null,
    localRevision: 0,
    meta: null,
    ...overrides
  })
}

describe('decideReconcile — empty cloud', () => {
  it('establishes from a device that has content', () => {
    expect(decide({ meta: null, localHasContent: true })).toBe('establish')
  })
  it('does nothing when both local and cloud are empty', () => {
    expect(decide({ meta: null, localHasContent: false })).toBe('idle')
  })
  it('seeds settings-only state (no widgets) so appearance/language sync', () => {
    // The gap fix: a device that customized settings but made no widget still seeds.
    expect(
      decide({ meta: null, localHasContent: false, localHasSyncableState: true })
    ).toBe('establish')
  })
  it('still idles when there is truly nothing to seed (not even settings)', () => {
    expect(
      decide({ meta: null, localHasContent: false, localHasSyncableState: false })
    ).toBe('idle')
  })
  it('treats revision 0 / missing storage_path as an empty cloud', () => {
    expect(decide({ meta: meta({ revision: 0 }), localHasContent: true })).toBe('establish')
    expect(decide({ meta: meta({ storage_path: null }), localHasContent: true })).toBe('establish')
  })
})

describe('decideReconcile — identical content', () => {
  it('adopts the server revision when checksums match', () => {
    expect(decide({ meta: meta({ checksum: 'same' }), localChecksum: 'same', localHasContent: true })).toBe('adopt')
  })
  it('does not adopt on a null server checksum', () => {
    // Falls through to the has-content divergence path. With a baseline showing local
    // is unchanged but the cloud moved ahead, that's a fast-forward pull.
    expect(
      decide({
        meta: meta({ checksum: null, revision: 3 }),
        localChecksum: 'x',
        baselineChecksum: 'x',
        localHasContent: true,
        localRevision: 1
      })
    ).toBe('pull')
  })
})

describe('decideReconcile — empty local (restore path, the loop guard)', () => {
  it('restores from the cloud when the cloud is AHEAD of the adopted revision', () => {
    expect(decide({ meta: meta({ revision: 5 }), localHasContent: false, localRevision: 0 })).toBe('pull')
  })

  it('does NOT re-pull a revision already adopted — the infinite-reload fix', () => {
    // A content-empty cloud snapshot (per bundleHasContent) at the same revision we
    // already adopted must resolve to idle, not pull. `> 0` here would loop forever.
    expect(decide({ meta: meta({ revision: 5 }), localHasContent: false, localRevision: 5 })).toBe('idle')
  })

  it('does not pull backwards when the cloud is behind us', () => {
    expect(decide({ meta: meta({ revision: 3 }), localHasContent: false, localRevision: 7 })).toBe('idle')
  })

  it('breaks the boot→pull→reload→boot loop after exactly one restore', () => {
    // Simulate two consecutive boots of the claim-username onboarding against a
    // content-empty cloud snapshot at revision 5 (checksum drifts, so `adopt` never
    // fires). Boot 1 restores; applyPull adopts rev 5; boot 2 must be idle.
    const cloud = meta({ revision: 5, checksum: 'cloud-sum' })
    const boot1 = decide({ meta: cloud, localHasContent: false, localChecksum: 'empty-a', localRevision: 0 })
    expect(boot1).toBe('pull')

    // applyPull imported + set localRevision = 5; the import is still content-empty,
    // and the recomputed checksum still differs from the server's.
    const boot2 = decide({ meta: cloud, localHasContent: false, localChecksum: 'empty-b', localRevision: 5 })
    expect(boot2).toBe('idle')
  })
})

describe('decideReconcile — diverging content (baseline-driven)', () => {
  it('prompts on a first link (no baseline) with divergent local data', () => {
    // Fresh device/account that already carries its own data: no common ancestor, so
    // the user must choose which side wins.
    expect(
      decide({ meta: meta({ revision: 4 }), localHasContent: true, baselineChecksum: null, localRevision: 0 })
    ).toBe('prompt')
  })

  it('fast-forward PULLS when only the cloud moved (local unchanged since baseline)', () => {
    // The over-triggering case the fix targets: cloud is simply ahead, local is
    // untouched → adopt the cloud silently, NEVER prompt.
    expect(
      decide({
        meta: meta({ revision: 6, checksum: 'cloud-new' }),
        localChecksum: 'base',
        baselineChecksum: 'base', // local === baseline → local did NOT change
        localHasContent: true,
        localRevision: 3 // cloud (6) is ahead
      })
    ).toBe('pull')
  })

  it('fast-forward PUSHES when only local moved (cloud unchanged since baseline)', () => {
    expect(
      decide({
        meta: meta({ revision: 3, checksum: 'base' }),
        localChecksum: 'local-new',
        baselineChecksum: 'base', // local diverged from baseline
        localHasContent: true,
        localRevision: 3 // cloud === adopted revision → cloud did NOT move
      })
    ).toBe('push')
  })

  it('PROMPTS only on a TRUE conflict — both sides moved since the baseline', () => {
    expect(
      decide({
        meta: meta({ revision: 6, checksum: 'cloud-new' }),
        localChecksum: 'local-new',
        baselineChecksum: 'base', // local diverged from baseline
        localHasContent: true,
        localRevision: 3 // AND the cloud moved ahead (6 > 3)
      })
    ).toBe('prompt')
  })

  it('does NOT prompt a returning device on the same account with a stale-but-unchanged local', () => {
    // Signed out then back in: baseline preserved, local never edited, cloud advanced
    // on another device → silent fast-forward pull, no modal.
    expect(
      decide({
        meta: meta({ revision: 9, checksum: 'cloud-9' }),
        localChecksum: 'base',
        baselineChecksum: 'base',
        localHasContent: true,
        localRevision: 4
      })
    ).toBe('pull')
  })
})
