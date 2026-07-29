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

## Limits

A 4-digit PIN is ~10,000 possibilities. Someone who copies the browser profile can
brute-force the KDF offline — the iteration count buys time, not safety, and the
throttle only bounds *online* guessing. App Lock defends against someone who picks
up an unlocked laptop, not against an adversary holding the disk. And like the rest
of the at-rest story, it does nothing against active same-origin script while the
vault is open.
