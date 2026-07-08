# Security notes

Scope of the current phase: Nexow runs **locally in a single browser with no
authentication**. BYOK API keys, generated widget code, and layout all live in the
browser; in private mode, codegen goes browser→Anthropic directly. The notes below
record the security decisions that follow from that model — what is intentional, and
what changes when a hosted / multi-user phase lands.

## BYOK credentials are plaintext-at-rest in IndexedDB (intentional)

Venue API keys/secrets and the Anthropic key (private mode) are persisted as
plaintext in origin-isolated IndexedDB (`app/connectors/connectorDb.ts`,
`app/utils/persistence/settingsDb.ts`). This is **intentional** under the single-user
BYOK model, and encryption-at-rest is **deliberately not implemented**:

- IndexedDB is already origin-isolated. At-rest encryption would only defend against
  *other origins* / disk forensics — not the actual threat (below).
- The cited threat is same-origin script (XSS / a malicious extension). Any script on
  the origin can invoke the very code paths that read/use the credentials, or hook the
  provider/Anthropic client to exfiltrate keys *in use*. A WebCrypto non-extractable
  key gives near-zero protection against that, so it would be security theater.

The real mitigation for a multi-user / hosted phase is to move signed-endpoint venue
secrets **server-side per authenticated user**, so they never sit in the browser at
all. That is a large architectural change gated on the auth system and is out of scope
while the app is local-first BYOK.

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
