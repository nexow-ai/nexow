# Bright Data

Web data platform (`docs.brightdata.com`) — proxies, an "unlocker", a
scraping browser, and pre-built datasets, aimed at hard-to-reach sites and
large-scale collection.

## Not reachable from widget code — and not wired to anything yet

The adapter (`app/connections/providers/bright-data.ts`) is a bare
`openDataProvider()` shell: it registers the venue and stores the API token,
nothing else. `fetchHistory`/`subscribe` throw by construction; there is no
`scrape`, `restGet`, `query`, or any other capability method, and no
`server/api/connections/bright-data.post.ts` proxy route exists. No other
file in the codebase reads this venue's stored key — it is currently a pure
credential holder with no consumer.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with
`provider: 'bright_data'`; nothing on the other end can answer it.

The catalog entry describes it as "Coming soon for hard-to-reach sites and
large-scale collection" — the connection exists today so a token can be
saved ahead of that integration landing.

## Auth

- **API token**, sent as a Bearer header by the (not-yet-built) consumer —
  every Bright Data API surface (proxies, unlocker, scraping browser,
  datasets) authenticates this way.
- No connect-time `validate()` — header auth can't be probed through the
  GET-only open-HTTP proxy, so a stored token is never checked for validity
  by Nexow.

## Routing

None today — no proxy route, no server-side call site, no browser-direct
call site.

## Gotchas

- Connecting "succeeds" for any non-empty string; there is no verification.
- Bright Data bundles several distinct products (residential/datacenter
  proxies, the Unlocker API, the Scraping Browser, static Datasets) behind
  one token — even once wired, expect the eventual integration to target one
  specific product, not "all of Bright Data."
- Treat this exactly like Browserbase for codegen purposes: it will never
  appear in a widget's provider list, so there is nothing to call.
