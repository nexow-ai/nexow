# Security notes

Scope of the current phase: Nexow is **cloud-default behind an auth wall**, with an
opt-in per-account **privacy mode** that keeps everything on one device. Cloud
secrets live in the server-encrypted vault (`user_secrets`); device-resident
secrets — the BYOK Anthropic key, connection credentials, banked account sessions,
recovery-snapshot credentials — are sealed at rest in IndexedDB. The notes below
record the security decisions that follow from that model.

## Device-resident secrets are AES-GCM sealed at rest

`app/utils/security/deviceVault.ts` seals every device-resident secret under a
per-device AES-GCM key. Stores never hold plaintext on disk:
`app/utils/persistence/settingsDb.ts`, `app/connections/connectionDb.ts`,
`app/accounts/db.ts`, `app/backup/recovery.ts`. Each envelope records which key
sealed it, so a key rotation can proceed row by row without a flag day.

By default the key is a **non-extractable** `CryptoKey` — script can ask it to
encrypt/decrypt, but WebCrypto never hands the raw bytes back, so it can't be
copied off disk. With **App Lock** on (below) the key is instead stored only as
ciphertext wrapped under a PIN-derived KEK, so a device at rest holds *no usable
key at all*.

What this buys: a stolen browser profile, an offline disk image, or a DevTools
poke at IndexedDB yields ciphertext. What it does **not** buy: protection from
active same-origin script while the vault is open — XSS can call `openSecret()`
exactly like the app does. That remains a CSP / dependency / input-sanitisation
problem, and the structural fix for signed-endpoint venue secrets is the
server-side vault, which is where cloud-mode credentials already live.

## App Lock: a 4-digit PIN that seals the device vault

App Lock (`app/utils/security/appLock.ts`, `docs/app-lock.md`) rotates the device
vault onto a key whose raw bytes are AES-GCM-wrapped under PBKDF2-SHA256(PIN,
800k iterations). While locked, the unwrapped key exists nowhere — not on disk,
not in memory — so "locked" is a cryptographic state rather than a UI one, and
tearing the glass out of the DOM gets an attacker an app whose stored secrets are
still ciphertext.

Its limits are deliberate and worth stating plainly: a 4-digit PIN is a ~10,000
guess space, so an attacker who copies the profile can brute-force the KDF
offline — the iteration count buys time, not safety. The in-app throttle
(5 free attempts, then 15s doubling to a 10-minute cap, persisted in the keyring
so a reload doesn't reset it) is what bounds *online* guessing. App Lock is a
defence against someone who picks up an unlocked device, not against a
well-resourced attacker holding the disk.

Cloud mode needs one more step, because there the working secrets come from the
server vault under the session cookie rather than from a device key: locking
clears the tab's plaintext cache, and the cloud read paths check
`isVaultLockedSync()` and refuse while locked. They refuse rather than wait —
boot reads secrets through those same functions, and a blocking read would hang
the app before the keypad could render. The live session cookie itself stays
outside the PIN's reach; someone past the UI could still call the vault API
directly, and closing that needs server-side involvement.

Turning App Lock on also starts a 15-minute inactivity auto-lock (configurable,
including off), and `Cmd/Ctrl+Shift+L` locks on demand.

There is no PIN recovery by design. The forgot-PIN path destroys the wrapped key
(making every envelope under it permanently unreadable) and signs the device out;
it is never a bypass.

## Two-factor authentication (TOTP)

`app/composables/account/useMfa.ts` wraps Supabase's `auth.mfa` API: one TOTP
factor per account, enrolled from Settings → Security, challenged on every
sign-in path (the modal's own handler for password sign-ins, and
`supabase-auth.client.ts` for the OAuth redirect, which never touches that
handler). A session that owes a code sits at `aal1`; clearing the factor raises
it to `aal2`, and that claim is signed, so a server route can gate on it without
a round trip (`server/utils/sessionAal.ts`).

**What is enforced where, precisely.** Two independent gates, at different
depths.

The deeper one is RLS (migration 0093). Every private, owner-scoped table —
`user_docs` and the rest of the workspace, the DM tables, credentials, the
device ledger and the security surface itself — carries a **restrictive** policy
`using (public.session_meets_mfa())`. That predicate is `true` for an account
with no verified factor and `aal2` for an account that has one, so an `aal1`
session on a 2FA account reads nothing and writes nothing, whether it arrives
through the app or straight at PostgREST with a stolen token. Restrictive rather
than permissive because permissive policies OR together — adding one more way in
would have been a no-op; a restrictive policy ANDs with everything else.

The gate is scoped `to authenticated`. `service_role` bypasses RLS, so bots,
agents and every Nitro route keep working — they authenticate as the deployment,
which has no authenticator to present. `anon` is left alone because
`auth.jwt()->>'aal'` is NULL for an anonymous request and NULL comparisons are
*unknown*, not false, which is a subtle way to take out public reads. Three
tables are deliberately outside the gate: `profiles` (read while still `aal1`,
to decide whether a code is owed at all — gating it would stop the prompt from
appearing), billing (the entitlement read that paints the wall), and everything
publicly readable, where the policy would be evaluated against whoever is
asking rather than against the owner.

The client half is a boot gate: `supabase-auth.client.ts` holds hydration until
the prompt clears (`onSecondFactorCleared`, announced by `useMfa.refresh()` on
the transition, by either route out — the right six digits, or a recovery code
that removes the factor). Without it the app would hydrate an account that now
reads as empty and offer "empty" to the replication layer as this device's
truth.

The shallower gate is the Sponsor **vault step-up**: with it on,
`server/middleware/2.vaultstepup.ts` refuses `/api/vault/{list,set,delete}`
below `aal2`. It still matters after 0093, because the vault routes run as
`service_role` and so are not covered by RLS at all.

### Recovery codes

Supabase issues factors but no recovery codes, and an authenticator lives on one
droppable device — without a way back, enabling 2FA is a bet. So we mint them:
ten 50-bit codes from a Crockford-style alphabet, generated server-side
(`/api/auth/mfa/recovery`, which itself requires `aal2` — issuing codes from an
`aal1` session would hand a stolen password a permanent bypass of the factor it
can't pass), returned exactly once, stored only as SHA-256 hashes.

A plain hash rather than a KDF is deliberate: these are server-generated
entropy, not human-chosen secrets, so there is no dictionary to run and
stretching would only add latency to the one path someone uses while already
locked out. What does the work is that a code is **single-use** and that
`/api/auth/mfa/recover` is rate-limited per *account* (10/hour), not just per IP.

That budget is counted in Postgres (`hit_rate_limit`, migration 0092), not in the
server process. The distinction matters more than it looks: the coarse per-IP
limiter in `server/utils/rateLimit.ts` is a `Map` in one instance, which is the
right trade for a flood guard on the hot path — but a per-process counter
multiplies by the number of instances, so the day the deployment scales out,
"10 an hour" becomes "10 per instance an hour" and the number written here stops
being true with nothing failing to signal it. A per-account budget that *is* the
security control has to be global. It fails over to the in-process limiter if the
database is unreachable, which keeps a real ceiling without turning an outage into
a lockout on the one path people use when they are already locked out.

Spending a code **removes the account's factors** — it never mints a session and
never raises assurance. A static string that could grant `aal2` would be a second
password with the security of whatever it was written on. Deleting a verified
factor also ends the account's other GoTrue sessions, which is the right blast
radius: someone using a recovery code no longer knows which sessions are theirs.

One consequence is worth stating because it looks like a fault: with vault
step-up armed, spending a recovery code leaves the vault shut. That is correct —
the account asked for keys that only open at `aal2`, and there is no longer a
factor to reach `aal2` with — but the honest instruction in that state is "set
two-factor up again", not "verify your authenticator app", so the step-up
middleware checks whether a verified factor still exists and answers
`stepUp: 'enrol'` when it doesn't. Re-enrolling restores `aal2` and the vault
opens; nothing is lost.

## Connection guards: IP deny list and trusted countries

`server/middleware/1.ipblock.ts` applies both per-account connection guards to
every authenticated `/api/` request: the deny list (Settings → Devices) and the
Sponsor **location guard** (Settings → Security), an allow-list of ISO country
codes. Both also run in the device heartbeat, which reads the tables directly and
fails *closed*; the middleware reads a 30-second cache and fails *open*, so a
database hiccup cannot 403 the whole site while the heartbeat still ends the
session within a tick.

Three properties worth recording because each one is a decision, not an accident:

- **Fails open on an unplaceable address.** Corporate VPNs, Tor and un-CDN'd dev
  machines have no country. Refusing them would lock people out for using a VPN.
  The guard narrows where a session can *appear* from; it is not the only lock.
- **Lapse-safe.** `effectivePolicy()` intersects the stored policy with the tier
  the account holds *today*, so a cancelled subscription stops the guard instead
  of leaving an ex-subscriber refused by a control they can no longer edit.
- **Cannot be armed into a lockout.** Arming requires a verified factor (the only
  exemption from a refused country is the `/api/security/` prefix on an `aal2`
  session — the read as well as the write, because editing the trusted list blind
  is not a usable escape hatch), and arming from a country left off the list is
  refused with a 409 naming that country.

The policy table itself is service-role-written (owner-readable only): a session
that could `UPDATE` its own policy row could switch the guard off in the same
breath as tripping it.

## The security activity log

`user_security_events` (migration 0090) records new devices, sign-ins from new
countries, refused connections, factor changes, revocations and policy edits.
Rows are written **only** for an entitled account that has switched alerts on —
nothing is stored for an account that cannot read it — and the realtime feed
turns each insert into a live notice.

Two client-observed events (factor changes, password changes) have no server
route of ours in the middle, so `/api/security/event` **corroborates** before it
writes: MFA claims are checked against the GoTrue admin API, and a
`password_changed` claim only lands if `auth.users.updated_at` moved in the last
two minutes. The worst a replay achieves is writing a true statement into the
caller's own log.

## `v-html` sinks are fed trusted, bundled content only

There are exactly two `v-html` sinks, both fed app-controlled input:

- `app/components/code/CodeBlock.vue` — Shiki-highlighted markup. Shiki HTML-escapes
  the (possibly AI-authored) code into themed `<span>`s, so it is not an injection
  sink.
- `app/components/connections/MarkdownView.vue` — `marked()` output. Its `source` is
  **only** ever a bundled connection doc, loaded through `connectionDocs`'
  `import.meta.glob('../assets/connections/docs/**/*.md')`. There is no code path that
  routes user/network input into it. This bundled-source invariant is the primary
  control (guarded by `test/utils/connectionDocs.test.ts`).

The bundled OANDA v20 docs legitimately contain raw HTML tables, so `marked`'s raw-HTML
passthrough can't simply be disabled. As **defense-in-depth**, MarkdownView runs the
`marked` output through `sanitizeDocHtml()` (`app/utils/security/sanitizeDocHtml.ts`),
which strips `<script>`/`<style>`/`<iframe>`/… , inline event handlers, and
`javascript:` URLs while preserving the safe subset (tables, links, code). It is *not*
a general-purpose sanitizer — if untrusted markdown ever needs rendering, use a vetted
library (DOMPurify) instead of trusting this scrub.

## Connector proxies (recap)

The `server/api/connections/*` proxies are SSRF-bounded (fixed upstream hosts, path
allow-lists, method allow-lists, `..` rejection) and, since the server boundary
hardening work, per-IP rate-limited + body-capped (`server/middleware/0.guard.ts`).
Upstream errors are normalized/bounded before being surfaced
(`server/utils/proxyError.ts`). Per-caller authentication of the proxies remains tied
to the broader (not-yet-built) multi-user auth story; the platform codegen routes are
additionally gated by an off-switch + shared-secret (see `0.guard.ts`).
