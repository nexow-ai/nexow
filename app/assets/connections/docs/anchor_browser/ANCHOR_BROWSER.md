# Anchor Browser

Cloud browser infrastructure for AI agents (`docs.anchorbrowser.io`) —
persistent sessions, stealth mode, automation APIs.

## Not reachable from widget code — and not wired to anything yet

The adapter (`app/connections/providers/anchor-browser.ts`) is a bare
`openDataProvider()` shell: it registers the venue and stores the API key,
nothing else. `fetchHistory`/`subscribe` throw by construction; there is no
`scrape`, `restGet`, `query`, or any other capability method, and no
`server/api/connections/anchor-browser.post.ts` proxy route exists. No other
file in the codebase reads this venue's stored key — it is currently a pure
credential holder with no consumer.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with
`provider: 'anchor_browser'`; nothing on the other end can answer it.

The catalog entry describes it as "Coming soon as a remote-browser provider"
— the connection exists today so a key can be saved ahead of that
integration landing.

## Auth

- **API key**, sent as an `anchor-api-key` header by the (not-yet-built)
  consumer. Per the adapter's own comment, this was probed live: a
  `?apiKey=` query param is ignored and still 401s, so the header is the
  only working auth path.
- No connect-time `validate()` — header auth can't be probed through the
  GET-only open-HTTP proxy, so a stored key is never checked for validity by
  Nexow.

## Routing

None today — no proxy route, no server-side call site, no browser-direct
call site.

## Gotchas

- Connecting "succeeds" for any non-empty string; there is no verification.
- Treat this exactly like Browserbase for codegen purposes: it will never
  appear in a widget's provider list, so there is nothing to call.
