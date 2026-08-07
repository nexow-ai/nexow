# Browser Use

AI browser-agent SaaS (`docs.browser-use.com`) — an agent that navigates
sites, fills forms, and completes multi-step web tasks on the vendor's
infrastructure.

## Not reachable from widget code — and not wired to anything yet

The adapter (`app/connections/providers/browser-use.ts`) is a bare
`openDataProvider()` shell: it registers the venue and stores the API key,
nothing else. `fetchHistory`/`subscribe` throw by construction; there is no
`scrape`, `restGet`, `query`, or any other capability method, and no
`server/api/connections/browser-use.post.ts` proxy route exists. Grepping the
codebase for any use of this venue's stored key outside the adapter file
itself turns up nothing — unlike Browserbase (wired into the Remote Browser
web-embed rung) or Firecrawl (wired into `ctx.data.scrape`), Browser Use is
currently a pure credential holder with no consumer.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with
`provider: 'browser_use'`; nothing on the other end can answer it.

The catalog entry (`connections_venues.json`) accordingly describes it as
"Coming soon as an alternate remote-browser / agent runtime alongside
Browserbase" — the connection exists today so a key can be saved ahead of
that integration landing.

## Auth

- **API key**, sent as a Bearer header by the (not-yet-built) consumer.
- No connect-time `validate()` — Browser Use's API authenticates with a
  Bearer header, which the shared open-HTTP proxy (GET-only, strips
  credential headers) can't carry, so nothing pings the key at connect time.
  A stored key is never checked for validity by Nexow.

## Routing

None today — no proxy route, no server-side call site, no browser-direct
call site.

## Gotchas

- Connecting "succeeds" for any non-empty string; there is no verification.
- Treat this exactly like Browserbase for codegen purposes: it will never
  appear in a widget's provider list, so there is nothing to call.
