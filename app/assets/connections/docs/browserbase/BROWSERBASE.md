# Browserbase

Remote-browser-as-a-service. Nexow uses it as the vendor behind the **Remote
Browser** rung of the web-embed ladder (`ctx.embed.web()`), not as a
`ctx.data` source.

## Not reachable from widget code

`fetchHistory`/`subscribe` on this adapter throw immediately ("Browserbase is
a web browser service connector — use it through web embeds, not
ctx.data.history()/subscribe()."). No `scrape`, `restGet`, `query`, or other
capability method is implemented. Because it's a `kind: service` venue with
`requiresKey: true` and no `scrape`/`restCustomApi`, the codegen provider
filter (`app/composables/connections/useConnections.ts` `providerInfo()`)
drops it from the list entirely — a connected Browserbase key never appears
as a "Data provider available to this user" card, and widget code has no
`ctx.data.*` call that can target `provider: 'browserbase'`.

## Auth

- **API key** — from the Browserbase dashboard (`https://www.browserbase.com/dashboard`).
- **Project ID** — optional; scopes sessions to one Browserbase project.
- Sent to Browserbase's own API as an `x-bb-api-key` header. No connect-time
  `validate()` is implemented (header auth can't be probed through the
  GET-only open-HTTP pinger other keyless-service venues use) — a bad key is
  only discovered when a Remote Browser embed actually tries to open.

## Routing

Server-side only, and only from one call site:
`server/api/embeds/web/remote-browser.post.ts` → `startRemoteBrowserEmbed()`
in `server/utils/webEmbeds.ts`. There is no `server/api/connections/browserbase.post.ts`
proxy — this venue is invoked directly by the web-embed feature, not through
the generic connection-proxy pattern other venues use.

## What it actually does

When a widget calls `ctx.embed.web({ url })` and the URL can't be framed
normally (blocked by `X-Frame-Options`/CSP) or reduced to a server-rendered
snapshot, the host's web-embed ladder can escalate to a live remote browser.
If the user has a Browserbase connection, the host:

1. `POST https://api.browserbase.com/v1/sessions` (`x-bb-api-key` header,
   `timeout: 600`, `browserSettings.viewport`, optional `projectId`) →
   `{ id, seleniumRemoteUrl, signingKey, expiresAt }`.
2. Drives that session's WebDriver endpoint (`x-bb-signing-key` header) to
   open a session and navigate to the target URL.
3. `GET /v1/sessions/{id}/debug` (`x-bb-api-key`) → a live debugger/viewer
   URL, which the host embeds (with `navbar=false`) as the widget's "Remote
   Browser" surface.
4. On teardown or error, `POST /v1/sessions/{id}` with
   `{ status: 'REQUEST_RELEASE' }` releases the session (best-effort, never
   throws).

This is the "Insert Web element" feature's tier-gated rung 3 (see
`docs/insert-web-element`), a completely different system from `ctx.data`.

## Gotchas

- Sessions are hard-capped at 600s server-side regardless of what the user
  does in the embedded view.
- No connect-time key validation — connecting with a bad key succeeds, and
  the first sign of trouble is a failed embed.
- Do not write widget code that calls `ctx.data.*` with `provider: 'browserbase'`
  — there is nothing on the other end; it will throw.
