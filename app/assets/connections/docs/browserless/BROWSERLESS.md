# Browserless

Headless Chrome as a service (`docs.browserless.io`), Puppeteer/Playwright
compatible.

## Not reachable from widget code — but the key IS checked at connect time

The adapter (`app/connections/providers/browserless.ts`) is an
`openDataProvider()` shell with one addition: a real `validate()`. Beyond
that it's a pure credential holder — `fetchHistory`/`subscribe` throw by
construction, there is no `scrape`/`restGet`/`query` method, and no
`server/api/connections/browserless.post.ts` proxy route exists. No other
file in the codebase reads this venue's stored key.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with
`provider: 'browserless'`; nothing on the other end can answer it.

The catalog entry describes it as "Coming soon for remote browser sessions
and web automation" — the connection exists today so a token can be saved
ahead of that integration landing.

## Auth

- **API token**, sent as a `?token=` query parameter (unlike the other
  browser-automation venues here, Browserless's REST accepts the token in
  the URL rather than a header).
- `validate()` pings `GET https://production-sfo.browserless.io/pressure?token=<key>`
  through the shared open-HTTP proxy (`/api/connections/http`, which is
  GET-only and can carry a query-string token). A bad token gets a `401
  Invalid API key`, which `validate()` turns into a thrown, user-facing
  error — verified live against the SFO regional host.

## Routing

`validate()` only — routed through the generic open-HTTP proxy, not a
dedicated venue route. No other call path exists.

## Gotchas

- The validate ping is pinned to the `production-sfo.browserless.io` region.
  Browserless also runs London/Amsterdam regions; the token is
  account-scoped, but if a region-pinned plan ever rejects cross-region
  calls, a valid key could fail this check (per the adapter's own comment).
- Passing validation proves the token authenticates — it does **not** mean
  any capability is wired. There is still no way for widget code to reach
  Browserless.
