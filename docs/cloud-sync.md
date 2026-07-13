# Cloud sync

How a device's local state gets to the cloud and back, and why the boring cases stay
silent.

Nexow is local-first: everything works signed out, in IndexedDB and `localStorage`.
Signing in adds an optional cloud copy. This doc covers what happens at that seam.

---

## The model

Sync moves **whole snapshots**, not diffs. A snapshot *is* a `BackupBundle` — the same
object the manual Export/Import produces (`app/backup/index.ts`), so there's one
serializer, not two.

Each snapshot lands in two places:

| Where | What |
|---|---|
| Storage bucket `sync`, at `<uid>/<revision>.json` | the bundle blob (widget code included) |
| Table `user_sync` (one row per user) | `revision`, `checksum`, `storage_path`, `device_id` |

`revision` is a monotonic counter used as a **compare-and-swap token**: a push declares
the revision it believes is current, and the server rejects it if someone else got there
first. That rejection is the *only* way a genuine conflict is discovered — there is no
polling for divergence.

Import is **replace** semantics, so any pull reloads the page afterwards (same contract
as the manual restore).

### The baseline

The piece that makes this more than last-write-wins. After every successful sync, the
device stores a compact **fingerprint** of the snapshot both sides just agreed on
(`app/sync/baseline.ts`): per-domain and per-item content hashes, no data.

That fingerprint is the **common ancestor**. With it, a divergence can be classified:

- local moved, cloud didn't → **fast-forward push**
- cloud moved, local didn't → **fast-forward pull**
- *both* moved → a **real conflict**, and only this asks the user

Without a baseline you can't tell those apart, and everything looks like a conflict.
That is why the baseline deliberately **survives sign-out** (`nexow-sync-base`,
account-scoped): re-signing into the same account fast-forwards silently. A *different*
account's baseline is ignored, so a cross-account sign-in is treated as an unlinked
first link and can never silently clobber.

---

## What counts as an edit

**The single most important invariant in this system.**

A bundle carries more than the user's work. It also carries widget `logs`, persisted
`ctx.state`, token `usage`, rendered `thumbnails`, and ephemeral device chrome
(dismissed splashes, selection state, panel toggles). **All of it churns on its own** — a
widget polling a price feed writes logs, persists state, burns tokens and re-renders its
preview while the user does nothing at all.

So two hashes exist, and **they must draw the same line**:

- `bundleChecksum` (`app/sync/index.ts`) — the device's sync **identity**. Drives the
  dirty flag, the `adopt` fast-path, and the baseline compare.
- `domainHashes` (`app/sync/domains.ts`) — the **change-detection** layer behind the Save
  popover and the merge sheet.

Both exclude telemetry and ephemeral chrome. Both defer to `classifyLocalKey()` for the
`local` map, so there's one definition of "durable" rather than two that can drift.

> **This is not a micro-optimization.** When the two disagreed (the checksum tracked
> telemetry, the domain hashes didn't), an idle device hashed differently on every boot.
> It was therefore permanently "unsaved": it re-uploaded the entire bundle every 20
> seconds forever, it never hit the `adopt` fast-path against a peer, and — because it
> looked locally-edited — a *clean* device whose cloud had moved routed to `prompt`
> instead of `pull`. That was the merge sheet appearing on **every login**, plus a
> self-sustaining revision storm between tabs. Regression test:
> `test/sync/checksumStability.test.ts`.

Telemetry still **rides** the bundle to other devices. It just doesn't count as an edit.

Neither does **the order of the id-keyed collections** (widgets, library, groups, links,
connections, secrets). Those are sets; their array order is an artifact of where the array
came from. IndexedDB returns them in primary-key order, a merge returns them in union order
(ours, then theirs) — the same content, two orders. Both hashes therefore run them through
`canonicalList()` before hashing. Without it a device came out of every sign-in merge with a
checksum that didn't match its own storage: it read as dirty and pushed a redundant snapshot
on the next reconcile, having changed nothing. Order *inside* a record — a widget's
`versions` list — is real content and is left alone.

---

## The decision core

All branch policy lives in one pure function — `decideReconcile()` in
`app/sync/reconcile.ts`. No I/O, no globals; every input is a primitive or the plain
metadata row, so it unit-tests in a node env (`test/utils/reconcile.test.ts`).

```
                cloud empty / never synced?
                   ├─ yes → local has anything?  ─ yes → establish
                   │                             └ no  → idle
                   └─ no
                        checksums identical?     ─ yes → adopt
                        local empty?             ─ yes → cloud ahead? → pull : idle
                        no baseline?             ─ yes → prompt        (first link)
                        local moved && cloud moved → prompt            (real conflict)
                        cloud moved              → pull                (fast-forward)
                        local moved              → push                (fast-forward)
                        neither                  → adopt
```

`useSync` (`app/composables/account/useSync.ts`) is the orchestrator: it performs the I/O
for whichever action comes back. **Do not add a second decision core beside this one.**
A parallel `machine.ts` was once written, tested in isolation, never imported by
anything, and drifted into returning `prompt` where the live code returned `adopt` — it
reintroduced the exact bug it was meant to fix. Change `decideReconcile` in place.

---

## The three scenarios

### 1. Signed-out work, empty cloud → *establish*

You built something before signing in, and the account has no snapshot yet.

Seeding the cloud from this device makes it the source of truth every *other* device will
pull, so if the device holds real **work** (widgets / library / groups / connections) we
**ask first** — `SyncEstablishModal.vue`. Settings-only state (theme, language, layout)
seeds silently: nothing meaningful is at stake and a modal for "your theme" is friction.

Declining is remembered **durably, per account** (`nexow-sync-establish-declined`), so we
never nag again. Pressing Save in the header later counts as consent and clears it.

### 2. Existing cloud + local changes → *merge, silently*

**Signing in never asks you about your own data.** Fast-forwards are silent, and so is a
divergence: `autoConverge` merges and moves on, then says "Synced" in a 2-second toast. No
modal stands between the user and their workspace.

That is only defensible because the merge genuinely **adds** rather than picking a winner:

| Layer | How it resolves |
|---|---|
| widgets / library / groups | per **item**, by id |
| settings + layout map | per **key** |
| the workspace tree | unioned by id: workspace → screen → widget |
| logs / usage / thumbnails | unioned (telemetry, append-only) |

Only the *same item*, edited on *both* sides since the last sync, needs a tiebreak — and it
goes to **this device**, the one the user is looking at. Nothing is destroyed either way: the
cloud's version stays in its snapshot, and the pre-merge local state goes to the recovery
history.

> This is why the domain-level "pick a side" was not safe to run unattended. Taking the layout
> blob whole from one side — all a domain-level choice *can* do — silently deletes every screen
> and workspace the other side had. Two devices that each made a screen would lose one of them,
> permanently, and no conflict would ever be reported. `mergeWorkspacesBlob` unions the tree
> instead, so a merge can only ever add.

`autoConverge` still takes the cheapest correct path:

- merged == local == cloud → adopt the revision (no upload)
- merged == local → push (no import)
- merged == cloud → pull
- otherwise → commit the merge, then **rehydrate in place** (no page reload)

Deletions survive by construction: with a common ancestor, "present in base, gone on one side"
reads as a change on that side rather than an absence to be re-filled from the other.

**The merge sheet still exists — as an escape hatch, not a gate.** It opens only when the user
asks for it (the header's "Review changes") or from the action button on a failed-sync toast.
A routine sync should never surface it.

### When a sync genuinely fails

Two toasts, deliberately different:

- **Success** — "Synced", 2s. Routine and correct; say so and get out of the way.
- **Failure** — "Could not sync with the cloud", 12s, carrying the real error text and a
  **"See what happened"** button that opens the merge sheet so the divergence can be settled by
  hand, git-style. If the automatic merge is doing its job, nobody should ever see this.

### 3. Empty local, populated cloud → *pull*

A fresh device, a cleared browser, a second machine. Download, import, reload.

---

## Guards

Each of these exists because it broke in production once.

**Anti-loop (pull → reload).** A pull imports and reloads; the auth plugin re-runs
reconcile on every boot. If `pull` keeps getting re-selected for the same revision, the
app reloads forever (the "splash → 92% → reload" loop). Before reloading we stamp the
revision into `sessionStorage`; the post-reload reconcile sees it and **converges**
(records the baseline, no reload) instead of pulling again. A genuinely newer revision
has a different stamp, so catch-up pulls are unaffected. — `app/sync/guards.ts`

**Anti-wipe (empty cloud over real data).** A device that is transiently empty (fresh
reload, cleared storage, a second profile) must never push its emptiness up. Layered:
`maybeAutoPush` refuses a content-less auto-push; the server refuses any `p_has_content =
false` push over a populated snapshot; and a pull refuses an **empty remote** over
populated local, opening the merge instead. A cleared-out device gets a conflict and pulls
its data *back*.

**Reversibility.** Every destructive import (pull, merge, revert) first stashes this
device's full state — secrets included, sealed under the device key, never uploaded — as a
**recovery snapshot** (`app/backup/recovery.ts`). That's what makes "take everything from
the cloud" safe to force: it's one click to undo.

**Anti-nag.** Dismissing the merge sheet snoozes re-prompts for the tab session.
Declining to establish is remembered durably. Neither survives an explicit user action —
clicking "Sync now" or "Review changes" clears the snooze, because the user just asked.

**Stale tokens.** `useSupabaseUser()` stays populated after the access token expires, so a
naive gate builds a valid `<uid>/…` path and fires it *unauthenticated* — Storage RLS then
returns a 403 on upload and "Object not found" on download (RLS hides the object rather
than admitting it exists). In practice this hit the 20s auto-push in a backgrounded tab
whose refresh timer was throttled, spamming an error toast every tick. Every network call
therefore gates on `liveUid()` (`app/sync/session.ts`), which refreshes the token first and
returns `null` — *skip quietly* — when there's no recoverable session. Never on `uid()`.

---

## Multi-account switching

Nexow holds **one** live Supabase session and **one** local workspace, so switching accounts
is a coordinated swap (`app/composables/account/useAccounts.ts`) — no page reload:

1. bank the outgoing account: workspace bundle + its `nexow-sync-*` baseline + its live tokens
2. **activate the target's session**
3. swap the workspace in, and rehydrate every in-memory singleton (`rehydrateWorkspace.ts`)
4. run exactly one reconcile

Four things make this smooth rather than a minefield, each of which was a real bug:

**Authenticate before swapping.** Step 2 comes before step 3 on purpose. If the session is
activated *after* the workspace swap, a rejected sign-in strands the **target's** widgets
under the **outgoing** account's login — and the next reconcile, finding no baseline for that
pairing, cheerfully offers to merge one account's widgets into the other's cloud. Authenticate
first; on failure nothing local has been touched.

**Never seal a stale refresh token.** Supabase refresh tokens are single-use with reuse
detection: replaying a consumed one revokes the entire session family, which is a forced
re-login. So the sealed copy on disk must never lag the live session. It's re-sealed from the
session that `SIGNED_IN` / `TOKEN_REFRESHED` **carried**, not by re-reading
`useSupabaseUser()` — on boot Supabase refreshes the restored session *before* that ref
populates, so a re-seal keyed off the ref reads `null`, bails, and leaves a stale token
sealed. That was "it asks me to sign in again every time I switch".

**Rehydrate the sync bookkeeping.** The swap rewrites the `nexow-sync-*` keys, but useSync's
module-level mirrors (`accountId` / `localRevision` / `lastChecksum`) still hold the outgoing
account's. Left stale, `baselineFor(incoming)` sees `accountId !== incoming`, discards the
baseline as cross-account, and a perfectly in-sync account classifies as an unlinked first
link → the merge sheet, on **every** switch. `rehydrateWorkspace()` calls
`rehydrateBookkeeping()` + `resetRuntimeState()` to close that.

**Re-bind the realtime channels.** A switch moves the user from A straight to B — it never
passes through `null`. Channels filtered on `user_id=eq.<A>` therefore survive a naive
`if (channel) return` guard, and the account you switched *into* silently receives no live
updates at all. Both bridges (`useSyncRealtime`, `useBotSignals`) track the id their channel
is bound to and re-subscribe when it changes.

Reconcile and auto-push are suppressed for the whole swap via `isAccountSwitchInProgress()`,
which is why step 4 is explicit — otherwise the incoming account wouldn't pull until the next
boot or tab focus.

### Nothing is destroyed by a swap

Every flow that replaces the workspace banks what it is about to overwrite:

| Flow | Where the outgoing work goes |
|---|---|
| switch, signed in | full snapshot under the outgoing user id (`putSnapshot`) — bundle + `nexow-sync-*` baseline + tokens |
| switch, **signed out** | the **recovery history** (`bankSignedOutWork`) |
| add account, from signed in | `beginAddAccount` snapshots the current account first |
| add account, **from signed out** | the recovery history, taken in `finishAdd` before the reload |
| pull / merge / revert | the recovery history (`applyPull`, `commitMerge`) |
| restore a backup file | the recovery history (`SettingsBackup.vue`) |

Signed-out work is the case that used to fall through. The switcher is reachable while signed
out — it shows whenever the device has stored accounts — but anonymous work belongs to no
account, so there was nothing to file it under and it was simply overwritten, with no undo.

Two related sharp edges, both fixed:

- **"Remove from this device"** used to resurrect what it removed: `removeAccount` deletes the
  account, then switches to another — and the switch banks the *outgoing* account on its way
  out, which is the one just deleted. It is deleted again after the switch completes.
- **Sibling tabs.** The Supabase session is shared across tabs, so after a switch every *other*
  tab is authenticated as the NEW account while still displaying the OLD one's widgets from
  memory. The next edit there would write one account's work into the other's stores and push
  it to the wrong cloud. The switching tab now announces the swap on a `BroadcastChannel` and
  siblings reload. A BroadcastChannel never delivers to its sender, which is what we want —
  the switching tab rehydrated in place and must not reload itself mid-swap.

---

## Snapshots & backups

Three separate stores, deliberately in three separate IndexedDB databases so that one's
clean-replace can never erase another:

| Store | DB | Holds |
|---|---|---|
| workspace | `nexow-widgets`, `nexow-connectors`, settings + `localStorage` | the live device state |
| account snapshots | `nexow-accounts` | one banked workspace **per stored account**, for silent switching |
| recovery history | `nexow-recovery` | the last 10 **pre-import** snapshots, for undo |

### The recovery history

Anything that replaces this device's data stashes it here first, tagged with *why*
(`pull` / `merge` / `revert` / `switch` / `import`) and a summary of what it holds, so
**Account → Security** can list them and let the user pick.

It is a **bounded history, not one slot**. It used to keep only the newest snapshot under a
fixed key, which meant the copy protecting one action was silently destroyed by the next:
stash your signed-out work during an account switch, let a routine cloud pull happen, and the
undo for that work was gone. Restoring one snapshot consumes only that one, and takes a fresh
snapshot of what it replaces — so restoring the *wrong* one is itself undoable.

Credentials are sealed under the non-extractable device key before they land here, so a copy
of the browser profile yields ciphertext, not keys. `wipeLocalData()` ("remove my data from
this device") clears this DB too — otherwise the action that exists to leave a shared computer
clean would leave full workspace bundles behind.

### A failed safety copy aborts the destructive action

`saveRecoverySnapshot` returns `null` when it can't write (quota, a dead DB). **Callers treat
that as fatal and abandon the operation.** This used to be documented as "best-effort: a failed
save must never block the sync it's protecting", which had it exactly backwards — it meant a
device with a full quota sailed straight past the failed safety copy and destroyed the data
anyway. A pull that didn't happen is an annoyance; an irreversible one is not.

### importBundle is not atomic — so it validates first, and admits when it tears

`importBundle` clean-replaces three IndexedDB databases *and* localStorage. No transaction
spans them, and there is no honest way to make it atomic. So safety comes from both ends:

- **Reject before the first write.** `assertImportable()` structurally validates the whole
  bundle up front. `parseBundle` used to *cast* the widget dump rather than check it, so a
  corrupt file reached `importWidgetDb` with any shape at all and blew up partway through —
  widgets replaced, layout still pointing at the old ones, no rollback.
- **Make a tear detectable.** A marker is stamped before the first write and cleared after the
  last. If the import dies anyway (quota, tab close, crash), the next boot sees the marker,
  warns the user, and points them at the recovery history — rather than silently serving
  half-replaced state.

One thing deliberately **not** added: an anti-wipe guard on `putSnapshot` (refusing to
overwrite a populated account snapshot with an empty one). It sounds protective, but a user who
genuinely deleted everything and switched away would find the stale snapshot restored on the
way back, and the next reconcile would push those resurrected widgets to the cloud as a local
edit. Resurrecting deleted data is a worse failure than the transient-empty export it would
guard against — and `exportBundle` throws rather than returning empty when a store is
unhealthy, so that case doesn't arise.

---

## Network cost

Steady state for an idle signed-in device is **zero requests**. The 20s tick hashes
locally and returns; it only reaches the network when the checksum actually moved. This
is only true because the checksum ignores telemetry — see the invariant above.

| Trigger | Cost |
|---|---|
| 20s auto-push tick, nothing changed | none (local hash only) |
| Edit (realtime on) | one push, trailing-debounced 1.5s so a drag/generate burst collapses into one |
| Tab focus | one metadata row read |
| Peer pushes (realtime) | one metadata read; a full pull only if this device is clean and behind |
| Merge sheet opens | one full cloud bundle download |

Credentials are sealed into an encrypted server vault and replaced by an opaque ref before
a snapshot leaves the browser (`app/sync/credentials.ts`); superseded vault rows are GC'd
after each push, holding the vault at ~one row per user. Plaintext credentials are never
uploaded — if the vault is unreachable, the push **fails** rather than falling back.

---

## Module map

```
app/sync/
  index.ts       transport: push/pull, bundleChecksum, the storage + CAS plumbing
  reconcile.ts   decideReconcile — THE pure decision core
  baseline.ts    the last-synced fingerprint (common ancestor) + the diff
  domains.ts     the 4 domains (widgets/layout/settings/connections) + content hashing
  merge.ts       3-way domain merge + per-item widget merge
  state.ts       the reactive singleton + bookkeeping setters
  session.ts     uid() / liveUid() — the auth gate
  guards.ts      anti-loop / anti-nag guards
  credentials.ts seal/open credentials against the server vault
app/composables/account/useSync.ts   the orchestrator (I/O + control flow)
app/components/account/SyncEstablishModal.vue   scenario 1
app/components/account/SyncMergeSheet.vue       scenario 2 conflicts
```

Device-local bookkeeping lives under `nexow-sync-*`, which `app/backup/index.ts`
deliberately keeps **out** of the bundle — round-tripping a revision would let one device's
counter clobber another's and make the checksum self-referential.

---

## Tests

| File | Covers |
|---|---|
| `test/utils/reconcile.test.ts` | every branch of the decision core |
| `test/utils/syncFlow.test.ts` | two-device flows: seed, adopt, fast-forward, deletion, anti-wipe, per-item conflict |
| `test/sync/checksumStability.test.ts` | the telemetry/chrome invariant |
| `test/sync/guards.test.ts` | loop stop, snooze, establish decline |

The decision core, the hashes, the merge and the guards are all pure or near-pure, which
is the point: the parts that can silently ruin a user's data are the parts that test
without a Supabase or IndexedDB harness.
