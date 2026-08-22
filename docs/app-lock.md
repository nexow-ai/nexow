# App Lock

A device-level 4-digit PIN that covers the app with a frosted-glass lock screen
and — the part that actually matters — seals the device vault key so the stored
secrets are unreadable while locked.

Settings → Security → **App Lock**. It is per-device, not per-account: it
protects what this browser profile has on disk.

## What it protects

Everything sealed by `app/utils/security/deviceVault.ts`:

| Store | What's in it |
| --- | --- |
| `app/utils/persistence/settingsDb.ts` | the BYOK Anthropic key |
| `app/connections/connectionDb.ts` | venue/connection credentials |
| `app/accounts/db.ts` | banked Supabase session tokens (silent account switching) |
| `app/backup/recovery.ts` | credentials inside recovery snapshots |

## Why it's a real lock and not a screen saver

The keyring (`nexow-keyring`) holds one **active** key plus, transiently during a
rotation, the key it replaces. A key record is either:

- `plain` — a non-extractable `CryptoKey` (the model when App Lock is off), or
- `wrapped` — the key's raw bytes AES-GCM-encrypted under a KEK derived with
  PBKDF2-SHA256 from the PIN (800,000 iterations, per-record random salt).

With App Lock on, the keyring contains **only** the wrapped record. The unwrapped
key lives in tab memory, imported non-extractable, and is dropped on lock. So a
locked device has no usable key anywhere, and removing the overlay from the DOM
leaves an attacker facing ciphertext.

There is deliberately no separate "is this PIN correct" verifier stored anywhere.
A wrong PIN is detected only by the AES-GCM auth tag failing to open the wrapped
key — there is nothing cheaper for an attacker to probe.

### Locked-state read/write asymmetry

While the active key is wrapped and not yet unwrapped:

- `openSecret()` **waits** on the unlock gate. A read issued before the user typed
  the PIN must resume with the right answer afterwards — concluding "no key" and
  caching that lie would, for example, make the BYOK init path decide the user has
  no API key.
- `sealSecret()` **throws `VaultLockedError`**. Writers must fail fast: every seal
  call site already tolerates failure, and a boot path that silently waited here
  (account session banking) would stall the whole boot chain.

## Lifecycle

Enabling, disabling and changing the PIN are all **key rotations**, ordered to be
crash-safe by roll-forward:

1. the new key record and the updated metadata land first;
2. each store re-seals row by row (`reseal*AtRest()` — every envelope names its
   key, so reads stay correct mid-sweep);
3. the retired keys are deleted **last**, and only if every store swept without a
   store-level failure. Deleting after a half-swept store would kill its rows for
   real.

A crash in between leaves both keys on disk and self-heals: `finishVaultRotation()`
re-runs the sweep after the next unlock until the registry is down to one key.

Row-level failures are tolerated throughout — a row that can't be opened was
already dead, and every store treats an undecryptable secret as absent.

## Throttle

Attempts are counted in the keyring metadata, so a reload doesn't reset them:
5 free attempts, then a cooldown that doubles from 15s to a 10-minute cap. The
settings dialogs (change PIN / turn off) verify through the **same** primitive and
the same counter, so they can't be used as a cheaper guessing oracle than the lock
screen. Note that `tryUnlockVault()` re-tests the active record even when its key
is already in memory — otherwise a cached key would make a wrong PIN read as
correct for an unlocked-vault verification.

## Auto-lock

A lock that only engages when you remember to ask misses the case it exists for,
so turning App Lock on starts with a **15-minute** inactivity timeout (Settings →
Security, or "Never" for manual-only). One mechanism covers both idling at the
keyboard and leaving the tab in the background: a pointer/key/wheel/touch gesture
stamps a timestamp and a coarse 15s timer locks once the gap exceeds the timeout.
A hidden tab simply stops stamping, so coming back to it after too long locks on
the next tick.

Tabs share a lock but not their input, so activity is broadcast (throttled to one
post per 30s). Without that, a forgotten background tab would idle out and lock
the session out from under the tab you're actually using.

`Cmd/Ctrl+Shift+L` locks on demand. It is in `CHROME_TOGGLES`, so it still works
with a panel open — which is exactly when you'd reach for it, with keys on screen
in Connections. It is a no-op when App Lock is off, so a stray press can't strand
you behind a PIN you never set.

## Cloud mode: what the PIN does and doesn't cover

In **privacy mode** every secret is device-resident and sealed under the wrapped
key, so a locked vault is the whole story.

In **cloud mode** the working secrets come from the server vault, fetched with
the Supabase session cookie — no device key is involved, so deviceVault's gating
doesn't apply on that path by itself. Four things close it:

1. locking clears the tab's plaintext `vaultCache`, and
2. the cloud read paths (`settingsDb.getSecret`, `connectionDb`'s listing, and
   both export paths) check `isVaultLockedSync()` and refuse while locked —
   `getSecret` reports absent, the exports throw, connections list as
   credentials-unavailable, and
3. `sync/vault.listVaultSecrets()` — the single door every plaintext fetch comes
   through — throws `VaultLockedError` while locked, so nothing can *refill* the
   cache locking just emptied, and
4. locking blanks everything holding decrypted secrets in its own state — see
   *What locking tears down* below, which applies to privacy mode too.

(3) is not redundant with (1). `syncVaultNow()` is wired to two **realtime
appliers** — a remote `connection` doc and the vault-rev marker — so before the
guard existed, any change made on another device handed a locked tab its whole
plaintext vault straight back, and `openCloudConnection` served live credentials
from behind the glass. The refusal lives in the vault client rather than in each
caller precisely because the callers that matter are appliers nobody thinks to
guard. `syncVaultNow()` also returns early while locked, so the refusal doesn't
arm its retry backoff and leave a locked tab polling forever.

Those checks **refuse rather than await** the unlock gate on purpose. Boot reads
the BYOK key and lists connections through these same functions, and the lock UI
only exists inside the app tree; a blocking read would hang the app before the
keypad could render. (`isVaultLockedSync` is seeded from the localStorage hint so
it can't answer "unlocked" during the boot window.)

What remains outside the PIN's reach: the live session cookie itself. Someone who
got past the UI could still call the vault API directly. Closing that needs the
server to require something PIN-derived — a much larger change than this feature.

## What locking tears down

Emptying the vault caches is not enough. Some things hold decrypted secrets in their
own state — filled while unlocked, none re-reading until asked — and others are
*still running*: a live venue socket, or an agentic loop mid-turn. Locking without
this leaves the keys one `useApiKey().apiKey` away and tool calls landing in a tab
that is supposedly sealed. `dropPlaintextConsumers()` in `useAppLock` handles all
five; `rehydrateAfterUnlock()` mirrors the first three.

| Holder | On lock | On unlock |
| --- | --- | --- |
| `useApiKey` — BYOK key in a module ref | `reloadFromStorage()` blanks the ref synchronously, then re-reads through the gate | re-read |
| `useConnections` — credential maps in the store | `stripCredentialsForLock()` | full `reloadFromStorage()` |
| `dataHub` — open venue streams + TTL history cache | `hubLock()` | `hubUnlock()` |
| Copilot turns — one per conversation, all running at once | `abortAllRuns()` | nothing, deliberately |
| Agent **Test** runs — one per agent | `abortAllAgentRuns()` | nothing, deliberately |

The order inside `dropPlaintextConsumers()` matters: the hub and the two loops go
first. They are what stops outbound traffic and outbound *actions*, and they are the
only three with no Nuxt dependency — the composables after them can throw when the
function runs from the cross-tab `locked` handler, and a lock that left a socket or a
tool loop running is the worst failure to inherit.

**Why the connections store needs its own primitive.** `reloadFromStorage()` looks
like the obvious way to drop those credentials and clears them in *neither* mode:

* privacy mode — the local listing parks on the unlock gate (`openSecret` waits by
  design), and `connections` is only reassigned *after* that await, so the plaintext
  it was meant to drop sits there for the whole locked period;
* cloud mode — a locked listing is `degraded` (the vault never hydrates), and
  `doLoad`'s degraded branch deliberately carries the previous credentials over and
  clears `credentialsUnavailable`. That anti-flap rule exists so one failed request
  can't break a working venue; a lock is not a failed request, so going through
  `doLoad` hands the credentials straight back.

`stripCredentialsForLock()` therefore rewrites the store directly and synchronously.
Connections stay **listed** and merely lose their keys — the same state a degraded
cloud listing produces — so the widget bridge refuses venue calls through the
existing `credentialsUnavailable` path rather than a lock-specific one.

**Why the hub is paused, not torn down.** `dataHub` keeps upstreams alive
independently of any widget (ref-counted per stream key, with the resolved
`ProviderConnection` captured in the entry), so without `hubLock()` authenticated
sockets keep streaming behind the glass. It closes them the way the hidden-tab pause
does — entries and subscribers survive, so unlocking resumes without widgets having
to remount. `openUpstream` also refuses while locked, so a *new* subscribe can't open
one either, and `hubHistory` rejects for keyed and keyless venues alike. A full
teardown would strand every live widget on a dead unsub handle, and the only thing it
would additionally buy is evicting `entry.conn` from memory — devtools-class
exposure, the same class as the session cookie below.

**Why the agentic loops are aborted, not paused.** Copilot turns and agent Test runs
both stream to the model provider and both call tools — placing orders, editing
widgets — through grants the user gave while they were present. Pausing an in-flight
HTTP stream isn't really available: you can stop *reading* it, but the tab keeps
holding an open connection to the provider from behind the glass. Aborting is what it
sounds like only if you don't read the handlers: both catch blocks test
`signal.aborted`, keep whatever text already streamed, stamp the tokens it spent, and
settle the turn as done — the same thing the Stop button does. So a lock truncates a
turn, it doesn't discard one, and the user returns to a transcript they can re-send or
regenerate. Nothing resumes on unlock on purpose: a half-finished turn silently
picking its tools back up after an unattended fifteen minutes is the behaviour the
lock exists to prevent.

The controllers live in modules of their own (`app/copilot/copilotSessions.ts`,
`app/agents/runControllers.ts`) rather than in the composables that create them, so
`useAppLock` — which is on the first-paint path — can stop a run without pulling the
Copilot and agent runtimes into the boot bundle.

## What a device lock does *not* cover

App Lock is a **device** lock, so it stops this browser. It does not stop the account:

* **Server-side automations keep running** — bots on the Nitro cron sweep, deployed
  agents, background widget builds. They execute against the server vault under the
  account, not under this device's key, and pausing them on a device lock would make
  a laptop lid a fleet-wide switch. Privacy mode is the setting that pauses bots.
* **Push notifications still render their content.** The service worker draws them
  outside the tab, and it has no idea a tab is locked — a DM preview will appear on a
  locked device. Suppressing that means the *server* knowing the device is locked,
  which is the same shape of change as the session cookie below.

## Cross-tab behaviour

`app/composables/account/useAppLock.ts` coordinates tabs over a `BroadcastChannel`:
a locked tab asks (`hello`) whether a sibling is already unlocked, and an unlocked
one replies with the key itself (`CryptoKey` structured-clones). One PIN entry
unlocks the browser session; "Lock now" (`locked`) drops the keys everywhere at
once; a rotation (`config`) makes every tab re-read the registry.

## Forgotten PIN

No recovery, by design. The forgot-PIN path destroys the wrapped key — every
envelope under it becomes permanently unreadable — arms a fresh plain key so the
app keeps working, and signs the device out so the live session can't be used to
read the cloud vault either. It is never a way in.

Cloud-mode data is unaffected: it lives server-side behind the account password.

## First paint

`localStorage['nexow-applock']` is a hint (not an authority) that lets the glass
cover a locked device's first render without waiting on IndexedDB. The keyring
reconciles it immediately after; a stale hint costs at most one frame.

## The boot gate

**A locked app does not boot.** `app/utils/security/appLockGate.ts` holds
`plugins/supabase-auth.client.ts` at the top of its cloud boot until the glass comes
down, so while the keypad is up nothing hydrates the account, mounts the workspace,
or starts a widget runtime.

Two reasons, and they are independent:

* **Responsiveness.** The boot is a long stretch of main-thread work — a paged pull
  of the account's docs, then a sandboxed iframe per widget. Running it under a
  keypad the user is typing into made the pad stutter and, on a big account, freeze
  outright. Nothing behind the glass is reachable until the PIN lands, so none of it
  is worth a frame of the keypad.
* **Correctness.** The boot chain reads sealed stores (`migrateLegacyIfNeeded` →
  connection credentials), and `openSecret()` *waits* on the vault gate rather than
  failing — so a locked boot could park mid-hydration indefinitely.

The gate answers from the same synchronous hint the glass uses, because the auth
plugin runs before `app.vue` (and therefore before `initAppLock`). From then on
`useAppLock` owns the answer: every status transition goes through its `setStatus()`,
which pushes to the gate. A stale hint over an unlocked or unreadable keyring
releases the gate on the first `refresh()` — the boot fails open for the same reason
the glass does.

`plugins/splash.client.ts` restarts its 30s hang fallback from the moment the hold
ends, so taking your time at the keypad never unlocks into the offline-error screen.

## Limits

A 4-digit PIN is ~10,000 possibilities. Someone who copies the browser profile can
brute-force the KDF offline — the iteration count buys time, not safety, and the
throttle only bounds *online* guessing. App Lock defends against someone who picks
up an unlocked laptop, not against an adversary holding the disk. And like the rest
of the at-rest story, it does nothing against active same-origin script while the
vault is open.
