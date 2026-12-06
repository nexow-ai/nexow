// Make server-side calls to our own /api/** routes present a Content-Length.
//
// WHY THIS EXISTS
//
// Every keyed venue adapter (app/connections/providers/**, 56 call sites) reaches
// its venue through `$fetch('/api/connections/<venue>', { method: 'POST', body })`
// — a RELATIVE url, because the adapters were written for the browser, where the
// proxy exists to get around CORS.
//
// Server-side that relative url DOES resolve: Nitro routes it into the local app.
// What fails is the guard. server/middleware/0.guard.ts step 3 requires a
// Content-Length on every guarded POST, so a chunked or length-stripped body
// cannot slip past the size cap and be buffered unbounded. An internal $fetch has
// no transport, so nothing sets that header, and the call comes back
// `411 Length Required`. That single missing header is the ONLY thing that stood
// between the server and all 91 venue adapters.
//
// (app/bots/keylessProviders.ts records a different symptom — "Failed to parse URL
// from /api/connections/kucoin" — from the SCHEDULED TASK context, which has no
// request and therefore no local app to resolve against. This plugin does not fix
// that case, and bots Tier 1 stays keyless for its own reasons.)
//
// WHY IT IS SAFE
//
// This adds a header a correct HTTP client would already have sent, and nothing
// else. Specifically it does NOT relax the guard: an over-cap body still 413s, the
// per-IP rate limit still applies, and every route still enforces its own per-field
// caps on the parsed body. Relaxing the guard for "internal-looking" requests was
// the alternative and it is not safe — the spike showed internal and network
// requests differ only in spoofable ways (an attacker can send `Host: localhost`).
//
// Scope is deliberately narrow:
//   • only in-process relative paths (one leading '/', see isInProcessPath), which by
//     definition target this app; absolute urls go over a real transport that sets the
//     header itself
//   • Content-Length only when a body is present, never overwriting one already set
//
// The same in-process calls also carry the isolate's internal-call token, so the
// connection gate (middleware/4.connectionAuth.ts) lets the server's own adapter calls
// through without a session. See ../utils/internalCall for why that is safe.
//
// It installs ONCE at Nitro startup and holds no mutable per-request state, so it
// is safe on Workers where one isolate serves concurrent requests. Swapping
// globalThis.$fetch per-call would not be.

import { INTERNAL_CALL_HEADER, internalCallToken, isInProcessPath } from '../utils/internalCall'

export default defineNitroPlugin(() => {
  const base = globalThis.$fetch
  if (!base || (base as { __nexowLengthPatched?: boolean }).__nexowLengthPatched) return

  const patched = base.create({
    onRequest({ request, options }) {
      if (typeof request !== 'string' || !isInProcessPath(request)) return
      const headers = new Headers(options.headers as HeadersInit | undefined)
      headers.set(INTERNAL_CALL_HEADER, internalCallToken())

      if (options.body !== undefined && options.body !== null) {
        // Serialize here so the length we declare is the length that is sent.
        // ofetch would otherwise stringify later, after this hook has run.
        const raw = typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
        options.body = raw
        if (!headers.has('content-length')) {
          if (!headers.has('content-type')) headers.set('content-type', 'application/json')
          headers.set('content-length', String(new TextEncoder().encode(raw).length))
        }
      }
      options.headers = headers
    }
  })

  Object.defineProperty(patched, '__nexowLengthPatched', { value: true, enumerable: false })
  globalThis.$fetch = patched as typeof globalThis.$fetch
})
