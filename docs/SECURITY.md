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
