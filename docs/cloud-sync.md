# Cloud storage & sync

How user data is stored, replicated, and moved between the cloud and the device —
and what changed in the cloud-default rewrite (2026-07).

Nexow is **cloud-default**: the dashboard requires a signed-in account, all durable
data lives in Supabase as per-entity rows, and every device and tab of the account
converges in realtime. The old local-first mode survives as an opt-in **privacy
mode** per account. The previous snapshot-sync machinery (whole-bundle uploads, CAS
revisions, baseline fingerprints, 3-way merges, the establish modal and merge sheet)
is retired — cloud mode replicates per entity live, and privacy mode has no cloud
copy at all, so there is nothing left to reconcile.

---

## The two modes

| | **Cloud mode (default)** | **Privacy mode (opt-in)** |
|---|---|---|
| Durable home | Supabase `user_docs` + `user_secrets` | IndexedDB + localStorage on the device |
| IndexedDB | **not used** | the original local-first stack, unchanged |
| Multi-device | realtime, all devices + tabs | none — the device is the only copy |
| Connector keys / BYOK key | server-encrypted vault rows | deviceVault-sealed IndexedDB |
| Logout | wipes the device (cloud keeps everything) | banks the workspace per-account first |
| Cloud bots | run normally | paused: specs stashed locally, cloud rows deleted |

The mode is per-account (`profiles.storage_mode`), so any device learns it right
after sign-in, before any store hydrates. Switching modes is a data MOVE, not a
copy — see "Privacy mode" below.

## The auth wall

`/` requires a session (`pages/index.vue` gates on `useAppBoot()`; the wall is
`AccountAuthWall.vue`, a non-dismissible full-screen instance of the ordinary auth
modal). Public profile pages (`/[username]`) and `/docs/**` stay public. Sessions
persist in cookies as before — the wall means "no anonymous use", not "re-type your
password every visit".

Boot sequence (cloud mode): splash → session restore (supabase pre-plugin) →
`supabase-auth.client.ts` resolves the profile + storage mode → **App Lock gate** →
legacy migration if needed → `hydrateFromCloud()` (rows → memory + mirrors) →
realtime feed up → workspace mounts **under the splash** → its widgets build their
sandboxes → splash fades → the deferred collections stream in behind it. The splash
deliberately outlasts all of that: fading into an empty stage — or into a stage of
empty boxes — reads as a broken app. `'wall'`, `'ready'` and `'error'` are the three
states with a real surface to fade into.

**`'ready'` is not "the app is up".** It means the data is in memory. The workspace
then mounts and every widget on the visible screen builds a sandboxed iframe, a few
at a time (`~/widgets/mountQueue`) — seconds of work that used to happen *after* the
loading screen had run to 100% and gone, so people experienced two loads back to back
and the second one uncovered. `~/widgets/bootGate` closes that gap: a widget runtime
registers as it mounts (skipping the parked ones — off-screen screens are warmed
later and nobody is waiting on them) and reports when it hands over to the live
widget, and the splash stays up until they all have. Every exit is bounded, because a
splash that never leaves is worse than one that leaves early: `settled` (all in),
`stalled` (2s with no further progress — one dead feed must not hold the app
hostage), `timeout` (5s in total). The overlay also stops repainting its dot field
for that phase (`nexowSplashQuiet`) — the main thread belongs to the sandboxes.

**Tombstones are purged after 30 days.** A delete is a tombstone row so an offline device
learns of it on catch-up, and nothing used to remove them: one long-lived account was 83%
tombstones (62,826 of 75,469 `user_docs` rows, almost all pruned `ctx.store` samples), and
boot and every delta pull scaled with them. `docs:purge` (daily, 03:17 UTC, a third cron in
`wrangler.jsonc`) calls `purge_user_doc_tombstones` (migration 0162), service-role only,
bounded at 5,000 rows per call and 20 calls per run, so a large backlog is worked off over a
few nights. The function refuses any retention under 7 days: the web app discards its device
snapshot after 7 days and then does a live-only full pull, which never reads a tombstone. The
trade is a device offline for *longer than the retention* that resumes from an old watermark:
it could keep a doc that was deleted meanwhile.

**Background services wait for `'ready'`.** Bot signals, the bot fleet, agent
deployments, Copilot runs and widget build jobs each open a Realtime channel and fire a
query for the signed-in account. They used to start the moment the session claims
appeared — the start of the cloud pull — so their channels and requests shared
connections and the main thread with the hydration the splash was waiting on, for
results nothing on the first frame reads. `startWhenBooted` (`~/utils/bootDeferred`)
starts each once the boot is `'ready'` and an idle slice arrives (capped at 1.5s).
Sign-out stops them at once; a different account starts the new one; re-hydrating the
*same* account (reload-free switching boots through `'hydrating'` again) never restarts
a running service. A panel opened in that first moment simply shows the service's own
not-ready state, and `start` is idempotent. Security alerts, collab and the device
heartbeat are deliberately *not* deferred here.

**The progress bar is the boot, not a timer.** It used to ease to 88% in six seconds
and then crawl, so on a large account it sat at "95%" for ten or twenty seconds and
snapped to 100% whenever the real work happened to finish. `~/sync/bootProgress.ts`
(a leaf module: the replicator, the boot gate and the splash plugin all import it, so
it pulls in nothing) maps the phases the boot actually goes through onto spans of the
bar — auth, migrate, hydrate, layout, widgets — and the splash creeps *within* the
current phase toward the next one without ever entering it. Reports are monotonic by
construction. Two of the spans carry a real fraction rather than a creep: hydration
counts rows against the previous boot's total (remembered in
`nexow-boot-doc-count`; a first boot falls back to a saturating curve that always
moves and never arrives), and the widget phase is the literal count, printed under
the bar as "Starting your widgets… 3/12".

Two things keep the chain short:

* **Nothing boots behind the PIN glass.** On a device with App Lock on, the whole
  sequence waits at `whenAppUnlocked()` — see [app-lock.md](./app-lock.md).
* **The boot pull is not the whole account, and it is not one queue.**
  `DEFERRED_HYDRATION_COLLECTIONS` (`thumbnail`, `usage`, `notice`, `copilot`) are
  excluded from `hydrateFromCloud()` and fetched by `hydrateDeferredCollections()`
  once the app is up. They are the append-only, grow-forever collections that no
  first frame reads — previews load when a panel opens, and the rest refresh through
  their registered collection appliers exactly as a remote change would.

  What remains is pulled as THREE CONCURRENT keyset scans instead of one:
  `widget-version` (bulk — every version's full source), `widget-chat` (count — every
  message ever sent) and everything else, which is what the layout needs and finishes
  first. Pagination is serial by construction (each page's cursor comes out of the one
  before it), so a single scan costs the sum of its pages; splitting by collection
  makes the boot cost the slowest stream instead. It is safe precisely because the
  partitions are disjoint by collection: each is the same complete, tie-safe scan it
  always was, no key can appear in two of them, and the watermark is the max over the
  union either way. One failed stream fails the hydration, exactly as one failed page
  always did.

  `widget-version` / `widget-chat` are NOT deferred, and an earlier attempt to defer
  them (fetching only each widget's active version by doc id) was reverted the same
  day it shipped: version doc ids are `<uuid>:<uuid>`, so a client-built PostgREST
  `in.(…)` of a hundred of them blows the URL cap, and a head with no
  `activeVersionId` has nothing to fall back on while the versions are absent — every
  widget came up empty. Retrying it needs a server-side surface (a view or RPC
  returning "the active version of every widget for this user" in one round trip),
  not an id list. Deferring them also has a second hazard: a widget's identity is
  derived from its child docs (`docStore.allWidgetIds`), so deleting one while its
  children were missing from the cache would leave orphan rows that resurrect it.

  That hazard is why **`~/sync/hydrationGate`** exists and still guards the deferred
  set: every entry point in `~/sync/cloudDb` whose answer depends on the whole picture
  — `getWidgetRecord`, `getAllWidgetIds`, the version mutators, `deleteWidgetRecord`,
  the recycle snapshot, the export, and privacy-mode bundling — awaits it first.
  `getActiveVersion` is the one deliberate exception: it is the canvas mount path, and
  by construction it needs only the doc already in hand.

  The gate is a leaf module with no imports of its own, and it PULLS rather than
  merely waiting (the replicator registers its own `hydrateDeferredCollections` via
  `setDeferredHydrator`). Both are deliberate: an import edge from the widget store
  into the replicator drags the whole client composable graph into every program that
  touches the store — Nitro's included — and a gate that only a second call can open
  is a deadlock waiting for one of the four boot paths to forget the pairing.

* **A returning boot starts from the device, and a cold boot downloads only what it
  keeps.** Three layers, each a different cost:

  1. *The device snapshot* (`~/sync/bootSnapshot`). A database of its own
     (`nexow-docs-snapshot`, per account) mirrors the doc cache through an observer hook
     (`cache.ts → setCacheObserver`) and is only trusted once a rebuild has fully landed
     (`complete`, written in the same transaction as the last batch). The next boot reads it
     back (batched, yielding — a SYNTHETIC 74k-doc, 500 MB snapshot read in ~4 s in headless
     Chrome with no main-thread task over 80 ms, and rebuilt in ~8 s in the background; a real
     account's live set is far smaller) and pulls only the DELTA past the watermark it was cut at. Tombstones are never
     purged server-side, which is what makes a delta correct; the snapshot expires after
     seven days so a full pull is the periodic backstop. Deferred collections are not in it.
     Sign-out, "remove from this device" and privacy mode drop it. **One tab writes**: the
     tab that wins an exclusive Web Lock for the account (`nexow-docs-snapshot:<uid>`, held
     until the tab goes away) is the only writer; other tabs read the snapshot but never write
     or rebuild it. Two caches at different points in the feed cannot be merged into one
     image — interleaved batches can pair an older row with a newer watermark (the delta
     never re-sends it), and one tab's batch could mark another tab's half-written rebuild
     `complete`. Without the Web Locks API a tab writes, as before.
     The database is version 2 on purpose: a v1 database with no object stores can exist
     (anything that opens the name without an upgrade handler creates one), and `openDB(name,
     1)` would then treat it as current and never build the stores. `db()` also re-checks that
     both stores exist and rebuilds the database if not.
  2. *Parallel slices* (`~/sync/shardedPull`). A full pull is a keyset scan, which is serial
     by construction — ~150 round trips for a 74k-row account. The scan now probes the oldest
     and newest row, cuts that span into slices read concurrently, and any slice whose page
     comes back full halves the rest of its range and hands the far half to the pool. The three
     collection streams share one request budget (`BOOT_PULL_CONCURRENCY`). Slices partition
     the time axis exactly (`[from, to)` against the same literal), the keyset cursor inside a
     slice is inclusive so a tie group is re-read rather than skipped, and the newest copy of
     a key wins. If any slice fails, the unfiltered serial scan runs instead — the fast path
     can cost time on a bad day, never a row.
  3. *Live rows only* (`pullAllRows`). On a long-lived account most of `user_docs` is
     tombstones — 83% on the account that prompted this (62,826 of 75,469; nearly all pruned
     `ctx.store` samples). A fresh cache throws every one away, so slice pages ask for
     `deleted = false`. What that could miss is a change made while the scan ran (a doc deleted
     after its live copy was read keeps that stale copy, and its tombstone can sit below the
     watermark), so each stream ends with ONE catch-up read, tombstones included, from the
     high-water mark the UNFILTERED probe took before any page was read; the newer copy of each
     key wins. Migration `0161_user_docs_live_index.sql` adds a partial index for the scan
     (optional — it is correct without it).

  The delta pulls (snapshot boot, live feed, wake) always include tombstones.

  **Why a widget must not use `ctx.store` as a time series.** The tombstones above are the
  other half of the problem: a widget that writes `perf:<n>` per sample and prunes old keys
  leaves one permanent tombstone per delete, which every device carries forever. The builder
  prompt (PERFORMANCE CONTRACT → keep storage writes cold) and the verifier lint
  (`~/codegen/widgetPerf`) now say so: a series belongs in ONE bounded key or in
  `ctx.setState`.

`app/sync/bootTrace.ts` prints the resulting split once per boot at info level
(`[nexow] boot 3.9s (6.1 MB downloaded) — migrate … · hydrate … (N docs) · layout … ·
posters … · mount … · widgets 9/9 1.6s`), so "why is it slow" is a glance at the
console rather than a bisect. The last field is the phase that used to be invisible:
the sandboxes building themselves, which the trace now waits for instead of reporting
at the workspace's first paint and blaming `mount` for all of it.

## The data model

One generic table, `public.user_docs` (migration 0039):

```
(user_id, collection, doc_id) PK   data jsonb   deleted bool   origin text   updated_at
```

Every durable client entity is one row. Collections: `workspaces` (the tree meta,
single doc), `screen` (one per dashboard — widgets geometry + groups, so group
operations stay atomic and two monitors editing different screens never clobber each
other), `widget` (full record: versions + chat), `library`, `group`, `screen-lib` /
`workspace-lib` (SAVED screens/workspaces — publishable copies of a dashboard setup,
named `-lib` because `screen`/`workspaces` above are the LIVE tree), `link`, `state`
(ctx.setState), `thumbnail`, `usage`, `notice` (every platform notice the account was
shown — badge unlocks, promos, tips, alerts, errors; append-only, capped at 1000),
`settings` (one doc per durable localStorage key), `agent`, `copilot` (attachments
stripped), `connection` (metadata only, no credentials), `bots-stash` (privacy-mode
parking). Widget **logs** are deliberately not replicated — they are device telemetry
(the old checksum-vs-telemetry lesson). Notices look like telemetry but are NOT: a
badge you were told about once is unrecoverable, so they replicate and are journalled.

Key properties:

- **`updated_at` is server-clock** (trigger) — the LWW authority and the catch-up
  watermark. Client clocks cannot push stale writes into the future.
- **Deletions are tombstones** (`deleted = true`), not row deletes: postgres_changes
  can't filter DELETE events by user, and watermark catch-up sees deletions as
  ordinary rows.
- **RLS owner-only on all verbs**, with explicit grants (the 42501 lesson). The
  owner-only SELECT policy is also what scopes realtime delivery.

## The client engine (`app/sync/`)

```
docTypes.ts   collection registry, flush tiers, the settings-key inventory
cache.ts      in-memory working set (cloud mode's "IndexedDB"), watermark
outbox.ts     debounced batched upserts; per-write account stamp; retry/backoff
replicator.ts hydration, the realtime feed, delta pulls, remote-apply fan-out
layoutSync.ts the workspace layout's DEDICATED path (see Layout below)
liveChannel.ts the per-user realtime channel survival kit (see Wake recovery)
localMirror.ts the localStorage interception seam (see below)
shred.ts      workspaces blob ↔ tree+screen docs; BackupBundle ↔ docs
cloudDb.ts    the cloud driver behind app/widgets/db's 40-function surface
mode.ts       'cloud' | 'local' switch (pre-auth/test default: 'local')
vault.ts      client for /api/vault/* (encrypted connector keys + BYOK key)
wake.ts       "we're back" hook registry (see Wake recovery below)
migrateLegacy.ts one-time import of pre-rewrite accounts (see Migration)
session.ts    uid()/liveUid() — every network call still gates on liveUid()
```

**Write path.** Store mutations dispatch on `isCloudMode()`: the local branch is the
untouched IndexedDB code (privacy mode); the cloud branch mutates the cache and
enqueues docs into the outbox. The outbox coalesces per doc, flushes per-collection
debounce tiers (layout 400ms … thumbnails 5s), and delivers everything queued as
**one batched upsert** — so a widget delete's cascade (record + state + thumbnail +
links) commits atomically, preserving the old single-IDB-transaction semantics. The
flush deadline is set by the FIRST enqueue of a window (never re-armed), so a doc
writing faster than its tier cannot starve the collection. Every queued write is
stamped with the account it belongs to; the flush drops writes whose stamp doesn't
match the live session — the backstop against a mid-switch tab pushing account A's
state into account B's rows. Account switches additionally FREEZE the outbox from
session activation until the target is hydrated+rehydrated: a late persist debounce
would otherwise carry the outgoing account's data under the target's uid stamp.

**The localStorage seam.** In cloud mode, localStorage is a *mirror* of the cloud —
the synchronous boot path (splash colors, `useDashboards`' first read, every
persisted pref) keeps working unchanged. `Storage.prototype.setItem` is patched
(cloud mode only): a write to a durable settings key becomes a settings doc. (The
workspaces blob no longer rides this seam — the layout has a dedicated path, see
**Layout** below; its localStorage write is only the warm-boot cache.) One
interception point covers every writer — stores, backup restores, future code. The
replicator's own mirror writes run inside `withMirrorSuppressed()` so remote applies
never echo back up, and a settings write whose value equals the cached doc enqueues
nothing — the echo breaker for remote-apply → store reload → identical re-persist
loops. Device wipes (`wipeLocalData`) force the LOCAL driver under suppression
regardless of mode: clearing the device must clear its IndexedDB and must never
tombstone the cloud.

**Layout (`workspace_layouts` + `app/sync/layoutSync.ts`).** The live workspace tree
(screens, widget frames, groups) is ONE jsonb row per user in a dedicated table —
not user_docs. Its concurrency contract:

- **Read-before-write.** A device that has not successfully read the authoritative
  row (`_reconciled`) may not push. This is what stops a fresh/errored boot from
  publishing its empty default canvas over the real layout. The reconcile retries
  every 5s; when one finally succeeds and the account still has NO row, the device
  seeds from its cache (everything done during the read-only session lived only in
  localStorage and would otherwise wait for the next mutation).
- **An empty layout may never replace a populated one.** A zero-workspace tree is
  something the app cannot legitimately produce (`createDefaultState` builds two,
  `normalize` keeps ≥1 screen each, `removeWorkspace` refuses the last), so it only
  ever means corruption or a torn read. `queueLayoutPush` refuses to send one and
  `push_workspace_layout` refuses to store one, reporting it as an ordinary CAS loss
  so the offending device adopts the good row and heals itself.
- **A corrupt row must not lock a device out.** `adoptRemote` tracks the row's `rev`
  even when its payload is unusable — leaving it at 0 sent every later push down the
  "no row exists" insert path, which conflicts, loses, and never lands, so the
  layout lived in memory only and died on reload.
- **Compare-and-set.** Every push goes through `push_workspace_layout(p_layout,
  p_expected_rev, p_origin)`: exactly one concurrent writer wins; the loser gets the
  authoritative row back and ADOPTS it (blob-level LWW). Losing to a row with
  identical content (the sibling-tab echo race) converges silently — no retry churn.
- **Echo suppression by writer identity** (`origin`), never by rev.
- **Rev history.** A `before update` trigger snapshots every replaced blob into
  `workspace_layout_history` (last 20 revs, owner-readable). The CAS makes races
  safe; the history makes even a legitimate-rev destructive push recoverable — "I
  lost my whole dashboard" always has a recovery path now.
- **Channel survival.** The layout channel subscribes with a status callback,
  generation guard, capped-backoff resubscribe, and re-reads the row on every
  (re)SUBSCRIBE — realtime never replays rows missed while a socket was dead, so the
  rejoin must ask. A pending local edit is flushed instead of adopted over (the CAS
  decides).
- **Gesture-safe adoption.** A remote blob arriving mid-drag is PARKED, not dropped
  (dropping meant the next local push CAS-won with a tree that never contained the
  peer's change — silent account-wide erasure). When the gesture settles the parked
  blob is adopted with the gesture's own frame changes overlaid (`useDashboards`
  `overlayGestureFrames` + `onGestureSettled`), so the peer's edit and the user's
  drag both survive; a peer's delete beats a local move. `flushPersist` also holds
  during gestures — a multi-second drag is one push, not fifteen.

**Read path / realtime.** One channel per user (`user-docs:<uid>`), postgres_changes
on `user_docs` filtered `user_id=eq.<uid>`, with the bound-uid rebind pattern (A→B
switches never pass through null). Event payloads are **advisory** — large widget
records truncate at the realtime record cap — so the handler never consumes them: any
foreign-origin event schedules a *delta pull* (`updated_at > watermark − 30s`),
which is also exactly what runs on every (re)SUBSCRIBE — one idempotent path covers
bursts, dropped websockets and throttled tabs alike. The 30s skew exists because
`updated_at` is transaction-START time: a slow-committing write can land below a
watermark a faster concurrent write already advanced; re-applies are cheap because
rows structurally identical to the cache only advance the watermark (no store
pings). Pulls and hydration both paginate by KEYSET on `(updated_at, collection,
doc_id)` — never OFFSET — resuming a full page with `gte(last updated_at)`, so an
equal-timestamp group (batched upserts share one trigger `now()`) straddling a page
boundary is re-read whole instead of skipped. A multi-page pull buffers and applies
ONCE, so a tree doc can never fan out before the screen docs it references. A pull
requested while one is already in flight re-runs when it settles (trailing edge).
Own-origin events only advance the watermark. A remote row is skipped while a local
write for the same doc is queued (pending-writes shadow — typing never loses to an
echo). Channel status callbacks carry a generation guard: the late `CLOSED` that
`removeChannel` delivers to a replaced channel must not re-trigger the resubscribe
loop.

Applied changes fan out through the app's existing invalidation surfaces: the
workspaces blob adopts in place through the same content-compare + gesture-guard
path the cross-tab storage listener uses; widget/library/group/link changes emit the
same store-change pings the stores already listen for (`emitStoreChangeLocally` —
same-tab delivery, since each tab converges through its own feed); settings docs
rewrite the mirror and trigger targeted reloads (appearance, shortcuts, AI prefs,
locale, toolbar/header chrome, widget + Copilot composer prefs). Two settings keys
replicate but are deliberately NOT re-applied live — `nexow-copilot-tab` and
`nexow-copilot-active`: a fresh device should open where you left off, but yanking
the panel's tab or active conversation mid-sentence because another device moved is
hostile. `meta/vault-rev` is the secrets counterpart — see [Secrets](#secrets).

**Multi-monitor / multi-tab.** Each tab holds its own cache + channel and converges
through the feed (~100–300ms). The old same-device fast paths (storage events for
the layout blob, the `nexow-crosstab` BroadcastChannel) still fire and make it feel
instant; they are now an optimization, not the mechanism.

**Wake recovery (`app/sync/wake.ts`).** Every sync surface flushes when the tab
HIDES; this is the half that runs when it comes BACK. A backgrounded mobile/PWA tab
is a different machine: the OS freezes timers, kills the WebSocket without a clean
close, and thaws the page hours later — after which a bare channel stays dead, the
watermark stays stale, and the outbox's frozen retry timer can sit 30s from its next
attempt while the user stares at old data. `wake.ts` is a hook registry bound to
three signals: visibilitychange→visible after being hidden ≥15s (quick tab-flicks
deliberately don't wake — waking costs network calls), `pageshow` with
`persisted` (bfcache restore), and `online`. On wake: the replicator refreshes the
token, force-rejoins a non-joined channel (skipping the backoff), delta-pulls, and
kicks the outbox; layoutSync re-reads the authoritative row (or flushes a pending
edit); the bot-signals bridge rejoins so bus-driven widgets react again
immediately. Auth itself needs no help — GoTrueClient refreshes on visibility and
supabase-js hands the fresh token to realtime. Delta pulls that FAIL now also retry
on capped backoff instead of stranding the rows their event announced.

**Every per-user channel gets the same four properties** — unique topic per
subscribe, generation guard, capped-backoff resubscribe, and gap recovery on rejoin
and on wake. `app/sync/liveChannel.ts` packages them for the feeds that had none
(`bot_runs`, `agent_deployments`, `agent_runs`, `bots`, `profile_boards`); the
replicator, layout sync, bot-signals and build-jobs channels hand-roll the same shape
because each has extra state to guard. The rule for a new channel: realtime does not
replay what it missed, so rejoining is only half the job — something has to go and
ASK.

### Surface by surface

Live sync is three things, and a surface needs all three: a cloud home, a delivery
channel, and something on the receiving device that re-reads. A missing third leg is
invisible in testing — the data IS on the device, in a cache nothing told the UI
about — so this is the inventory.

| Surface | Durable home | Delivery | Applied by |
|---|---|---|---|
| Dashboards (workspaces, screens, frames, groups) | `workspace_layouts` (CAS + history) | own channel | `layoutSync` → `useDashboards` in-place adopt (gesture-parked) |
| Widgets (head / versions / chat / ctx.store) | `user_docs` | doc feed | `widget-applier` plugin → `hydrateWidgetThread`; `View.vue` reloads code |
| Library, groups, saved screens/workspaces, links | `user_docs` | doc feed | store pings (`emitStoreChangeLocally`) |
| Widget build state | `widget_build_jobs` | own channel | `useWidgetBuildJobs` |
| Connections (metadata) | `user_docs` | doc feed | `connections-applier` plugin → `syncVaultNow` |
| Credentials / BYOK key | `user_secrets` (server-encrypted) | `meta/vault-rev` marker on the doc feed | `syncVaultNow` → `useConnections` + `useApiKey` |
| Copilot conversations | `user_docs` | doc feed | `useCopilot` applier (never mid-run) |
| Agents (records + memory) | `user_docs` | doc feed | `useAgents` / `useAgentMemory` appliers |
| Agent deployments + runs + signals | `agent_deployments` / `agent_runs` / `agent_signals` | own channels | `useAgentDeployments` / `useAgentRuns` / inbox bridge |
| Bots (the fleet: config, enabled, run bookkeeping) | `bots` | own channel (0084) | `useBots.start` → re-read, wired app-wide by `bots-live` |
| Bot runs + signals | `bot_runs` / `bot_signals` | own channels | `useBotRuns` / `useBotSignals` → widget bus + inbox |
| Theme + appearance | `settings` docs (`nexow-appearance*`, per-theme keys) | doc feed | settings applier → `useAppearance().reloadPrefsFromStorage` |
| Settings + chrome (locale, shortcuts, panels, toolbar, dock, AI/Copilot prefs) | `settings` docs | doc feed | settings applier (per-key reloads) |
| Token usage | `user_docs` | doc feed | `useUsage` applier |
| Platform notices (Account → Notices) | `user_docs` | doc feed | `useNoticeHistory` applier |
| Community feed, comments, contacts, notifications, DMs, profile | public social tables | per-surface channels | the owning composable |
| Community boards (moodboards, saved links) | `profile_boards` / `profile_board_items` | own channel (0070 + 0085) | `useProfileBoards.startBoardsFeed`, held by the You tab |

Deliberately NOT replicated, and why: widget **logs** and **thumbnails** are device
telemetry / a regenerable cache; `state` (ctx.setState) is re-derivable by the widget
on its next run and is the highest-churn collection in the app; per-window view state
(open panels, panel widths, the active workspace/screen) is the windowScope split;
the App Lock PIN wrap, the device vault and the sync device id are per-device by
construction; the reputation "seen tiers" baseline silently on each device on
purpose (so a new one doesn't replay every badge); the Explore mosaic's tile spans
are a viewer preference; a marketplace checkout receipt belongs to the device that
started it. Known stale and NOT by design: the credit balance, which only re-reads
after a local generation or a panel load — `credit_accounts` is outside the
publication, so a phone's spend is invisible on the desktop until something asks.

Two smells worth remembering, because both shipped: a table can sit in the realtime
publication for a year with no subscriber (boards — published by 0070, subscribed
only now), and a settings key can be renamed out from under the inventory
(`nexow-toolbar-offset` → `nexow-toolbar-pos`: the replicated entry kept naming the
dead key, so the tray's position silently stopped following the account while its
live re-apply hook stayed in the applier, unreachable). Publication membership is not
sync, and neither is a `localStorage.setItem`.

**A new widget is two halves on two channels.** Creating a widget writes a layout
entry (`workspace_layouts`) and, once the user talks to it, `widget` / `widget-chat`
/ `widget-version` docs (`user_docs`). Those travel over independent channels with
different debounce tiers, so a second device routinely holds one before the other.
The consequences are handled explicitly:

- **Docs before layout** used to be *destructive*, not merely invisible. Orphan
  recovery (Library panel) archives and then DELETES every widget record whose id the
  current layout doesn't mention — so sweeping in that window tombstoned the widget
  another device had just built, and the tombstones replicated back and emptied it
  there too. `recoverOrphanWidgets` now refuses to run unless the doc cache is fully
  hydrated, no gesture is parking an adoption, and a **fresh** read of the
  authoritative layout row succeeded (`ensureLayoutFresh`). A failed read means do
  nothing: a missed orphan costs a stray record, a wrong sweep costs the user's work.
- **Layout before docs** renders the welcome hero until the docs land, then repairs
  through the per-id `widgets` store ping → `hydrateWidgetThread` (the
  `widget-applier` plugin drives this even when no panel is mounted). Revealing a
  conversation is no longer gated on `isLocked` — the lock is a *layout* lock, and
  gating it left a locked widget showing an empty hero forever.
- **Build state** rides `widget_build_jobs` on its own channel, which now has the
  same survival kit (unique topic per subscribe, generation guard, backoff
  resubscribe, refetch on rejoin, wake). Bare, it froze on a backgrounded phone:
  either every later build was invisible or a finished one span forever.
- **The build ack waits for durability.** `ackTurn` marks the job done and the sweep
  only rescues queued/expired jobs — so acking while the docs were still in the
  outbox meant a tab that died in that window lost the turn with the server believing
  it was safe. The ack now flushes first and is skipped entirely if the flush fails,
  letting the lease expire so the sweep re-runs the turn.

**Widget chat merge semantics.** The thread is per-message docs, but `setWidgetChat`
receives the caller's WHOLE thread — and a stale local copy (reconcile is blocked
while a local turn is generating) must not delete turns another device appended.
Ordinary persists therefore MERGE: stored messages absent from the caller's thread
survive; only the explicit-removal flows (reset, editLastPrompt, retry,
Stop-retract) pass `{ replace: true }` and prune. Concurrent appends can collide on
`seq` (it is positional), so assembly orders by `(seq, doc id)` — every device shows
the same interleave. An open chat panel applies remote turns live (store ping →
`hydrateWidgetThread`) and re-reads the VERSION history on the same ping, so a
remote build updates the chips and restore list, not just the bubbles.

## Secrets

Cloud mode: connector credentials (`connection:<id>`) and the BYOK Anthropic key
(`anthropic`) live in `public.user_secrets`, AES-GCM-encrypted **server-side**
(`server/utils/secretBox.ts`, key = `NUXT_SECRETS_KEY`, `key_version` column baked in
for rotation). Writes go only through auth-gated Nitro routes (`/api/vault/set`,
guard scope `vault`); the owner lists/deletes directly under RLS. Plaintext exists
only in the owner's browser memory (the adapters and browser-direct venues need it)
and transits TLS. Privacy mode: the original deviceVault path — non-extractable
per-device AES key, sealed rows in IndexedDB, nothing in the cloud.

**Which key sealed a row (`key_fingerprint`).** `key_version` covers a *deliberate*
rotation. The accidental one it can't express: two deployments pointed at the same
Supabase project with **different** `NUXT_SECRETS_KEY` material — a dev worker and a
laptop, staging and prod. Rows written by one are undecryptable by the other, and
AES-GCM can only report that as an auth-tag failure identical to a corrupt row.
Downstream the secret is simply *absent*, so the connection behind it fails with a
venue-shaped `400 "Missing <Venue> API key"` and the venue takes the blame for a
deployment misconfiguration.

So every row is stamped with `key_fingerprint`: the first 8 hex chars of
`SHA-256("nexow:vault-key-fingerprint:v1" ‖ SHA-256(material))` — domain-separated,
double-hashed, truncated to 32 bits. It says *which* key, never what it is, so it is
safe to serve. `/api/vault/list` returns it alongside `undecryptable`, and
**`GET /api/vault/health`** answers it on demand: hit that route on each environment
while signed in and compare `keyFingerprint`. Equal ⇒ the key isn't your problem.
Different ⇒ it is, and `undecryptable` counts what it costs. The client turns a
mismatch into an explicit toast naming both keys, because the fix is the operator's
(align `NUXT_SECRETS_KEY`) — re-entering the credential would only break the other
environment.

Both reads and writes tolerate a database where the column doesn't exist yet
(migrations are applied by hand): the fingerprint is dropped and reported as
`unknown` rather than taking out credential storage. See `server/utils/vaultRows.ts`.

A connection whose secrets can't be read is then marked `credentialsUnavailable` at
the persistence boundary (`connectionDb`) and **refused** at the runtime boundary
(`app/connections/credentials.ts`), so no venue is ever asked to explain our own
missing key. The Connections panel badges it with a re-enter prompt.

**Cross-device freshness.** `user_secrets` is deliberately **not** in the realtime
publication (ciphertext rows, service-role writes), and each tab hydrates the vault
once per session — so a key saved on the desktop would otherwise be invisible on the
phone until a full reload. Every confirmed vault mutation therefore bumps a marker
doc, `meta/vault-rev` (`{ rev, by }` — bookkeeping only, never a secret name or
value), on the one feed that *is* live. Receivers answer with
`refreshVaultCache()`: a re-fetch that swaps server truth in place rather than
`reset + hydrate`, so no read lands in a window where a working credential looks
*deleted*. Writes this tab confirmed mid-flight survive the swap. The fan-out then
hands the fresh plaintext to both consumers — `useConnections` and `useApiKey`
(`{ keepSecretsCache: true }`, since the caller already refreshed).

`rev` alone would not be enough: two devices racing to the same number write
byte-identical payloads, and the replicator drops rows whose data is unchanged — so
the marker carries the writing tab's `origin` too. A vault write that FAILED
announces nothing. A listing whose vault fetch failed keeps the credentials the tab
already holds rather than blanking a working venue on one flaky request.

**The refresh must be newer than the news.** `refreshVaultCache` is single-flight, but
joining an in-flight request is only sound when that request was ISSUED after the
caller's need arose. A listing already on the wire cannot contain a credential another
device committed while it was in flight — and adopting its answer marked the brand-new
connection `credentialsUnavailable`, a flag nothing re-clears once the marker that
triggered the refresh has been consumed. That is precisely "I added the key on my phone
and the desktop never got it". Requests now carry an issue timestamp: a caller arriving
after the current request left CHAINS a fresh one instead of joining it (bursts still
coalesce onto that follow-up).

**And somebody has to ask again.** The vault was the one sync surface with no recovery
path — a failed refresh was logged and forgotten. `syncVaultNow()` owns refresh +
consumer reload + capped-backoff retry, is what both the `connection` and
`meta/vault-rev` appliers call, and is registered on the wake hook so a thawed device
re-reads a vault whose marker was delivered to a dead socket.

**Bulk writers announce explicitly.** Privacy-mode deactivation and the legacy
migration write secrets through `setVaultSecrets` rather than `vaultCacheSet`, so
nothing would bump the marker. Both now write the secrets BEFORE the `connection` docs
(a peer applying the docs refreshes immediately, and would otherwise snapshot a vault
that did not hold them yet — flagging every connection unusable, permanently) and call
`announceVaultChange()` so the marker rides the same batch.

## Account switching

Reload-free and re-login-free in both directions. The sealed-token machinery is
unchanged (single-use refresh tokens, re-seal only from the event-carried session).
What changed: in cloud mode there is no workspace banking — a switch is

```
settle → flush outbox → stop feed → activate target session → teardown cache
→ hydrate target from cloud → rehydrateWorkspace() (in-place singleton reload)
→ start feed on the new uid → announce
```

Sibling tabs no longer hard-reload: they receive the announcement and run the same
teardown → hydrate → rehydrate in place (falling back to a reload only if that
fails). Privacy-mode accounts keep the banked-snapshot swap. Logging out drops the
signing-out account's sealed session + snapshot (that's what logout means) but keeps
other accounts' sessions and the keyring — switching back to a still-authenticated
account never asks for credentials.

## Privacy mode

**Activation** (cloud → local) is a verified move, not a copy: flush → fetch + decrypt
the vault → assemble a full bundle from the doc cache → recovery snapshot (a failed
safety copy ABORTS) → import into IndexedDB (validates first) → verify read-back →
stash + delete cloud bots (broker credentials cannot be recovered — they are
write-only; the UX says so) → flip `profiles.storage_mode` → `user_docs_wipe()` RPC
(docs + secrets + legacy sync rows) → tear replication down. **Deactivation** is the
inverse: export everything local → batched upserts + vault writes (a failed upload
aborts with the local copy untouched) → restore stashed bots (disabled) → wipe the
device → hydrate from the cloud.

Activation leaves one bookkeeping row behind after the wipe: the `meta/storage-mode`
sentinel (`{mode:'local'}`). The account's OTHER live devices still run cloud
replication and would silently re-upload rows into the freshly-wiped cloud; their
doc feed applies the sentinel (`handleRemoteStorageMode`) and immediately tears down
+ reboots through the profile-driven local path. Deactivation flips the sentinel to
`{mode:'cloud'}` and re-writes the migration marker (the wipe deleted it).

## Migration of pre-rewrite accounts

`migrateLegacyIfNeeded()` runs on every cloud boot and no-ops once the account
carries the completion marker (`meta/migrated` — written as the FINAL row of a
fully-delivered migration, and re-written by privacy-mode deactivation). The skip is
keyed on the marker, not on row count: a partially-flushed migration leaves rows
behind, and every boot re-runs the idempotent union until one flush fully succeeds.
A first cloud boot rescues BOTH legacy copies: the old snapshot (user_sync row
+ `sync` bucket blob, credentials spliced back via the old vault) AND whatever the
device still holds in the local-first stores — including edits the broken snapshot
sync never captured. Both are exploded into docs and unioned by id; where a doc
exists on both sides the device's copy wins (the old per-item tiebreak). The legacy
tables/bucket stay read-only as rollback insurance until a later retirement
migration.

## Network cost

Steady state for an idle device: the realtime socket and nothing else — no polling,
no hashing ticks. An edit costs one batched upsert after its debounce tier; a peer's
edit costs one notification + one delta pull. Heavy blobs (widget code) never ride
the realtime channel.

The channels multiplex over that one socket, so an extra subscription is cheap — but
the REFETCH behind it is not, which is why the feeds that re-read on every event
(bots, boards) only do so once something has actually loaded the surface. A device
whose owner never opens the Bots panel pays for the subscription and nothing else.

## Durability invariants (read before touching the outbox, the replicator or a head writer)

Widgets came up empty and edits did not cross devices because these were not held. They are
now pinned by `test/sync/outboxDurability.test.ts`, `test/sync/headPatch.test.ts`,
`test/account/useStarterPack.test.ts` and `test/sql/patchUserDoc.sql`.

1. **A flush never strands writes.** Writes enqueued while a flush is in flight are flushed
   after it (`rearmIfPending`). Anything that must not return early (bulk installs, the
   examples pack, mode moves) awaits `flushOutboxUntilEmpty()`, never one `flushOutbox()`.
2. **The journal always holds.** The crash journal is localStorage (~5 MB); when it cannot
   take the queue it spills to IndexedDB (`journalOverflow.ts`), and if neither works
   `outboxJournalHealth()` is `'unsafe'`, the header says so and closing the tab prompts.
   It is never swallowed silently.
3. **Docs first, layout last.** The layout (boxes, titles) and the widget docs (code, versions,
   chat) are different tables with different timers. Anything that creates widgets writes and
   acknowledges the docs before the layout references them (`seedStarterPack`).
4. **A head is patched, never re-uploaded whole.** Every head writer goes through
   `patchHead` -> `enqueueHeadPatch` -> `patch_user_doc`, which merges only the named keys
   server-side. A device with a stale cache can therefore only change what it changed; it can
   no longer revert the active-version pointer, title or lineage. Whole head writes remain
   only for creating a widget and deleting one. A patch never creates or resurrects a row
   unless it carries a `create` payload. Deploy the migration before the client: without it
   the client falls back to the old whole-row write for the session.
5. **A pending patch does not shadow the remote row.** The replicator applies the incoming
   head and lays the pending patch back on top. A pending WHOLE write still shadows, and
   what it skipped is remembered on disk (`nexow-sync-deferred`) so a killed tab re-reads it.
6. **The phone renders what the web renders.** `widgetEmbedFromDocs` falls back to the newest
   version when the head is missing; only a deleted head means "gone".

To check an account for lost widget docs, run `supabase/diagnostics/widget_docs_health.sql`
(read-only).

## Tests

The engine's parts are deliberately node-pure or near-pure: shredder round-trips,
outbox coalescing/stamping, cache/watermark, docTypes inventory, vault routes
(in-memory service-role mock + real crypto). The flagship end-to-end harness
(in-memory Supabase + real stores + fake-indexeddb) covers: first login hydrates
from cloud, legacy data migrates up once, logout wipes the device, privacy-mode
round-trip, account switch rebinding.
