# Cloud Sync Architecture Refactor

## Overview

The cloud sync system has been refactored into a clean, testable 3-layer architecture that handles the three key authentication + sync scenarios seamlessly:

1. **New User + Empty Cloud** → Establish (push local to seed cloud)
2. **User with Cloud Storage** → Pull/Push/Merge (reconcile with untracked changes)
3. **Empty Local** → Pull (adopt cloud, realtime sync live)

### Key Principle
**Cloud is the single source of truth.** Local changes are never silently overwritten; conflicts surface via a merge sheet. Untracked local changes on new devices are preserved as new spaces/widgets.

---

## Architecture Layers

```
┌─────────────────────────────────────────────────┐
│ UI Components                                   │
│ - SaveButton (sync state + affordances)         │
│ - MergeSheet (per-domain + per-item resolution) │
│ - EstablishSyncModal (NEW: confirm before push) │
│ - RecoveryRestoreButton (undo last pull)        │
└───────────────┬─────────────────────────────────┘
                │ useSync() composable
┌───────────────▼─────────────────────────────────┐
│ Orchestration Layer (Phase 2)                   │
│ ┌────────────────────────────────────────────┐  │
│ │ useSyncState - reactive refs + computed    │  │
│ │ useSyncAuth - token refresh + uid gating   │  │
│ │ useSyncScheduler - timers + listeners      │  │
│ │ useSyncRecovery - recovery snapshot UX     │  │
│ └────────────────────────────────────────────┘  │
│ Calls: decideSyncOperation() + executeOp()     │
└───────────────┬─────────────────────────────────┘
                │
┌───────────────▼─────────────────────────────────┐
│ Core Logic Layer ✓ PHASE 1 COMPLETE             │
│ ┌────────────────────────────────────────────┐  │
│ │ machine.ts                                 │  │
│ │ - decideSyncOperation(): pure router       │  │
│ │ - 6 operations: idle, establish, adopt,    │  │
│ │   pull, push, prompt                       │  │
│ │ - Fully testable (no I/O, no globals)      │  │
│ └────────────────────────────────────────────┘  │
│ ┌────────────────────────────────────────────┐  │
│ │ operations.ts (Phase 2)                    │  │
│ │ - execute*() funcs: establish/adopt/pull/  │  │
│ │   push/prompt                              │  │
│ │ - Wraps transport + manages side effects   │  │
│ └────────────────────────────────────────────┘  │
│ ┌────────────────────────────────────────────┐  │
│ │ Domain Logic (kept as-is, fully tested)   │  │
│ │ - reconcile.ts (fast-forward detection)   │  │
│ │ - merge.ts (3-way merge + per-item)       │  │
│ │ - baseline.ts (last-synced fingerprint)   │  │
│ │ - domains.ts (domain-specific hashes)     │  │
│ └────────────────────────────────────────────┘  │
└───────────────┬─────────────────────────────────┘
                │
┌───────────────▼─────────────────────────────────┐
│ Transport Layer (existing, no changes)          │
│ ┌────────────────────────────────────────────┐  │
│ │ sync/index.ts                              │  │
│ │ - pushSnapshot() / pullSnapshot()          │  │
│ │ - fetchCloudBundle() / pullMeta()          │  │
│ │ - bundleChecksum() / bundleHasContent()    │  │
│ │ - CAS conflict detection                   │  │
│ └────────────────────────────────────────────┘  │
│ ┌────────────────────────────────────────────┐  │
│ │ credentials.ts                             │  │
│ │ - sealForCloud() (credentials → vault)     │  │
│ │ - openFromCloud() (vault → credentials)    │  │
│ └────────────────────────────────────────────┘  │
└───────────────┬─────────────────────────────────┘
                │
┌───────────────▼─────────────────────────────────┐
│ External Services                               │
│ - Supabase Client (auth, storage, RPC)          │
│ - Realtime Channel (cross-device notify)        │
│ - IndexedDB (local persistence)                 │
│ - localStorage (settings + sync bookkeeping)    │
└─────────────────────────────────────────────────┘
```

---

## The Three Scenarios

### Scenario 1: New User + Empty Cloud

```
User Boots First Time
    ↓
Local has widgets, cloud empty
    ↓
decideSyncOperation() → 'establish'
    ↓
EstablishSyncModal appears
  "Save your local work to the cloud?"
    ├─ User confirms
    │   ↓
    │   executeEstablish()
    │   ├─ Seal credentials → vault
    │   ├─ Push bundle to cloud (rev 0 → 1)
    │   ├─ Record baseline
    │   └─ syncState: 'clean'
    │
    └─ User dismisses
        ↓
        adoptEstablish()
        ├─ Discard local, keep empty cloud
        ├─ Record baseline as empty
        └─ syncState: 'clean'
```

**Key points:**
- No auto-push on Scenario 1 (user must consent)
- Recovery snapshot saved before any destructive import
- Baseline prevents re-prompting on next boot

### Scenario 2: User Has Cloud + Untracked Local

```
User Signs In
    ↓
Check: meta (cloud metadata), baselineChecksum
    ↓
┌─────────────────────────┐
│ Classification:         │
├─────────────────────────┤
│ Only cloud moved        │ → decideSyncOperation() → 'pull'
│ (fast-forward)          │    [pull + reload, baseline updated]
├─────────────────────────┤
│ Only local moved        │ → decideSyncOperation() → 'push'
│ (fast-forward)          │    [push to cloud, baseline updated]
├─────────────────────────┤
│ Both moved              │ → decideSyncOperation() → 'prompt'
│ (genuine conflict)      │    [openMerge sheet, user chooses]
├─────────────────────────┤
│ Neither moved           │ → decideSyncOperation() → 'idle'
│ (identical baseline)    │    [no-op, already synced]
└─────────────────────────┘

If 'prompt' → Merge Sheet Opens
    ├─ Phase 1: Domain-level classification
    │   (widgets, library, groups, connections, etc.)
    │   → Auto-resolve non-conflicts
    │   → Show conflicts to user
    │
    ├─ Phase 2: Per-item resolution (if widgets conflict)
    │   → Show which widget came from which side
    │   → User picks per widget
    │
    └─ User clicks "Merge"
       ├─ buildMergedBundle(choices)
       ├─ Push merged bundle (CAS against meta.revision)
       ├─ importBundle(merged)
       ├─ recordBaseline
       ├─ reload()
       └─ syncState: 'clean' (post-reload)

If CAS conflict (3rd device pushed):
    └─ Re-fetch cloud metadata
       └─ openMerge again (reconcile 3-way)
```

**Key points:**
- Fast-forward detection reduces unnecessary prompts
- Merge sheet only opens on genuine conflicts (both sides changed)
- autoConverge handles non-conflict divergences silently
- reconcileSnoozed() prevents redundant re-prompts same session
- Baseline updated after every operation → no repeating modal on next login

### Scenario 3: Empty Local → Pull Cloud

```
Fresh Device or Cleared Storage
    ↓
Local empty, cloud has content (rev > localRev)
    ↓
decideSyncOperation() → 'pull'
    ↓
executePull()
├─ saveRecoverySnapshot(local) [undo point]
├─ Download cloud bundle
├─ Check: is cloud empty?
│   ├─ If yes + local has content: 'pull refused'
│   │  → openMerge instead (let user choose)
│   │
│   └─ If yes + local empty: import empty (no-op)
│
├─ importBundle(cloud) [local storage now = cloud]
├─ recordBaseline(cloud) [baselineChecksum = cloud.checksum]
├─ markPullReload(meta.revision) [sessionStorage guard]
└─ reload() [singletons re-read storage]

Post-Reload Reconcile
├─ Check: alreadyPulledReload(revision)?
│   ├─ If yes: convergeToRevision()
│   │  └─ No reload, just record baseline [LOOP GUARD]
│   │
│   └─ If no: normal reconcile
│
└─ syncState: 'clean'

Realtime Sync: Peer Pushes
├─ Device 2 pushes new revision
├─ Realtime UPDATE fires
├─ onRemoteRevision()
│   ├─ If this device is clean: live-pull
│   └─ If this device has edits: wait (show "updates available")
│
└─ syncState: 'clean' or 'updates' (if dirty)
```

**Key points:**
- Pull always guarded: refuses to replace populated local with empty cloud
- Recovery snapshot (pre-import) allows "undo last pull" one-click restore
- sessionStorage-based loop guard prevents infinite reload on same revision
- Realtime sync ON by default → live cross-device updates when device is clean
- Empty-remote guard protects against poisoned clouds

---

## State Machine: decideSyncOperation()

Pure routing function that returns the next action to take.

```typescript
type SyncOperation =
  | { type: 'idle' } // nothing to do
  | { type: 'establish'; bundle, checksum } // seed cloud (Scenario 1)
  | { type: 'adopt'; meta, bundle } // record cloud rev (checksums match)
  | { type: 'pull'; meta } // download + import cloud
  | { type: 'push'; bundle, checksum, expectedRev } // upload to cloud
  | { type: 'prompt'; meta } // open merge sheet (conflict)

async function decideSyncOperation(input: SyncMachineInput): Promise<SyncOperation>
```

**Inputs:**
- `bundle` - Current local snapshot
- `localHasContent` - Has widgets/connections? (strict anti-wipe)
- `localHasSyncableState` - Has content OR settings? (seed signal)
- `localChecksum` - SHA256 of local snapshot
- `baselineChecksum` - SHA256 of last-synced snapshot (null if never synced this account)
- `localRevision` - Last cloud revision we adopted (0 if never synced this account)
- `meta` - Cloud metadata (revision, checksum, storage_path)

**Decision Tree:**
1. Cloud is null/empty/revision 0?
   - If local has syncable state → `'establish'`
   - Else → `'idle'`

2. Local is empty?
   - If cloud ahead of local revision → `'pull'`
   - Else → `'idle'`

3. Have a baseline?
   - If not (first link, both sides have data) → `'prompt'` (must ask user)

4. Classify both sides vs baseline:
   - Both moved → `'prompt'` (genuine conflict)
   - Only cloud moved → `'pull'` (fast-forward)
   - Only local moved → `'push'` (fast-forward)
   - Neither moved → `'idle'` (already synced, identical checksums)

---

## Data Flow Optimization

### Push Pipeline
```
Local Edit
  ├─ [Debounce 300ms] scheduleLocalStatusRefresh()
  │   ├─ buildSnapshot(secrets) [only on change]
  │   ├─ diffAgainstBaseline() → _changes
  │   └─ Update dirty flag (UI)
  │
  ├─ [Realtime ON] scheduleRealtimePush() [debounce 1500ms]
  │   └─ maybeAutoPush()
  │       ├─ Refresh token (liveUid)
  │       ├─ buildSnapshot() [REUSE from status refresh if immediate]
  │       ├─ Check dirty + has syncable state
  │       └─ executePush()
  │           ├─ sealForCloud(bundle) [creds → vault]
  │           ├─ pushSnapshot(upload) [upload + CAS]
  │           ├─ recordBaseline(unsealed bundle) [blob not used]
  │           └─ pruneVaultExcept(credentialRef) [GC]
  │
  └─ [Auto-sync OFF] Save button stays dirty for manual push
```

**Optimization:** Snapshot exported once, reused if doPush called immediately.

### Pull Pipeline
```
On Focus or Manual Pull
  ├─ refreshStatus() [metadata check only]
  │   ├─ Refresh token
  │   ├─ buildSnapshot()
  │   ├─ pullMeta() [lightweight, metadata row only]
  │   ├─ diffAgainstBaseline() → _changes
  │   └─ Set _behind flag
  │
  └─ If behind → pullNow()
      ├─ If local dirty: openMerge() [conflict]
      └─ If local clean: executePull()
          ├─ Download bundle [ONE fetch]
          ├─ importBundle() + recordBaseline()
          ├─ reload()
          └─ Post-reload: convergeToRevision() [loop break]
```

**Optimization:** Metadata-only until full pull needed. Single cloud fetch in merge.

### Merge Pipeline
```
Both Sides Changed → openMerge()
  ├─ fetchCloudBundle() [ONE download]
  ├─ buildSnapshot() [ONE local export]
  ├─ classifyDomains(baseline, local, cloud)
  │   ├─ 3-way hashes per domain
  │   └─ Auto-resolve non-conflicts
  │
  ├─ If widgets conflict: classifyItems()
  │   ├─ Per-item 3-way (baseline, local, cloud)
  │   └─ Auto-resolve non-conflicts
  │
  └─ Show MergeSheet with choices → User resolves
      ├─ setMergeChoice(domain, 'local'|'cloud') [per domain]
      ├─ setItemChoice(collection, id, choice) [per widget]
      │
      └─ applyMerge()
          ├─ buildMergedBundle(choices) [NO re-fetch]
          ├─ commitMerge()
          │   ├─ Push (CAS against meta.revision)
          │   ├─ On conflict: re-fetch + re-merge
          │   └─ On success: import + reload
          └─ syncState: 'clean' (post-reload)
```

**Optimization:** Cloud fetched once, reused for classification and merge. CAS conflict triggers re-fetch (not re-merge from stale data).

---

## Anti-Loop Guards

### 1. Pull + Reload Loop
**Problem:** Pull → reload → reconcile → sees same revision → pulls again → loop

**Guard:** `markPullReload(revision)` in sessionStorage
- Before reload: mark the revision we're pulling
- Post-reload: check `alreadyPulledReload(revision)`
- If already pulled this session: `convergeToRevision()` (no reload)
- Effect: One pull per unique revision per session

### 2. Repeating Merge Modal
**Problem:** Same merge conflict prompted every boot

**Guard:** Baseline fingerprinting + reconcileSnoozed()
- After merge resolves: baseline updated to merged state
- Next boot: baseline==cloud → no prompt (idle)
- User dismisses modal: `reconcileSnoozed()` → no re-prompt this session

### 3. Establish Duplication
**Problem:** Fresh device with widgets establishes every boot

**Guard:** Baseline recorded after establish
- After push succeeds: `recordBaseline(bundle, revision)`
- Next boot: baseline==cloud → adopts (idle), no re-establish

---

## Test Coverage (Phase 1 Complete)

### Unit Tests: State Machine (22 tests)
```
test/sync/machine.test.ts

Scenario 1: New User
  ✓ Establish when local has content + cloud empty
  ✓ Establish with settings-only state
  ✓ Idle when both empty
  ✓ No redundant establish on reload (baseline guards)

Scenario 2: User with Cloud
  ✓ Pull when cloud only moved (fast-forward)
  ✓ Push when local only moved (fast-forward)
  ✓ Prompt when both moved (conflict)
  ✓ First link without baseline → prompt

Scenario 3: Empty Local
  ✓ Pull when local empty + cloud ahead
  ✓ Idle when both empty
  ✓ Idle when at adopted revision

Cross-Account
  ✓ Different account treated as first link (baseline cleared)

Edge Cases
  ✓ Empty storage_path
  ✓ Bundle with credentialRef
  ✓ Identical checksums
  ✓ High revision numbers
  [... more edge cases ...]
```

### Integration Tests: Scenarios (16 tests)
```
test/scenarios/scenario-new-user.test.ts (4 tests)
  ✓ Establish flow with confirmation
  ✓ Establish → dismiss → adopt empty
  ✓ No redundant establish on reload

test/scenarios/scenario-user-with-cloud.test.ts (6 tests)
  ✓ Pull → adopt cloud → clean
  ✓ Genuine conflict → merge → resolved
  ✓ No redundant merge on next boot

test/scenarios/scenario-empty-local.test.ts (6 tests)
  ✓ Pull when empty + cloud has content
  ✓ Multi-device: device 1 → device 2
  ✓ Pull + reload loop guarded
  ✓ Realtime sync live-pull on peer update
```

**Total: 38/38 tests passing ✓**

---

## Migration Path

### Phase 1: Foundations ✓ DONE
- ✓ `app/sync/machine.ts` - pure state machine
- ✓ `app/sync/operations.ts` - execute operations
- ✓ Comprehensive test suite (38 tests)
- ✓ `app/composables/account/useSync.ts` unchanged (backward compatible)

### Phase 2: State Extraction (upcoming)
- `app/composables/sync/useSync.ts` - new orchestrator
- `app/composables/sync/useSyncState.ts` - reactive state
- `app/composables/sync/useSyncAuth.ts` - auth gating
- `app/composables/sync/useSyncScheduler.ts` - timers + listeners
- `app/composables/sync/useSyncRecovery.ts` - recovery UX
- Delete old `app/composables/account/useSync.ts`
- Update imports in plugins + components

### Phase 3: UI Enhancements (upcoming)
- `EstablishSyncModal.vue` - confirmation before push (Scenario 1)
- Update `MergeSheet.vue` - per-item resolution
- Update `SaveButton.vue` - new states

### Phase 4: Documentation (upcoming)
- `SYNC_API.md` - public composable API
- `SYNC_OPERATIONS.md` - operation reference
- Inline code comments

---

## Key Invariants

1. **Cloud as source of truth**: Local never overwrites cloud unilaterally
2. **Anti-wipe guarantee**: Empty remote refused over populated local
3. **Baseline tracking**: Prevents redundant prompts / establishes
4. **Loop guards**: sessionStorage + baseline prevent reload loops
5. **Realtime default ON**: Authenticated users sync live by default
6. **Recovery snapshots**: Every pull is reversible one-click restore
7. **Credentials sealed**: Never travel plaintext in cloud bundles
8. **Untracked locals preserved**: New devices add their edits as new spaces/widgets

---

## Common Pitfalls Avoided

1. **Token expiry mid-sync**: Every operation calls `liveUid()` to refresh
2. **Pull reload loop**: sessionStorage marks each pulled revision
3. **Empty cloud wipe**: Pull refuses if local has content
4. **Credentials in bundle**: sealForCloud() replaces with opaque ref
5. **Baseline escape**: importBundle() filters nexow-sync-* keys
6. **Stale CAS token**: Merge re-fetches on conflict, re-runs decision
7. **Silent data loss**: Recovery snapshot before every destructive import
8. **Settings-only sync**: bundleHasSyncableState includes local record
