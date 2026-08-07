# Apify

Actor platform for web scraping and automation (`docs.apify.com/api/v2`) —
run store actors or your own crawlers via API.

## Not reachable from widget code — but the key IS checked at connect time

The adapter (`app/connections/providers/apify.ts`) is an `openDataProvider()`
shell with one addition: a real `validate()`. Beyond that it's a pure
credential holder — `fetchHistory`/`subscribe` throw by construction, there
is no `scrape`/`restGet`/`query` method, and no
`server/api/connections/apify.post.ts` proxy route exists. No other file in
the codebase reads this venue's stored key.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with `provider: 'apify'`;
nothing on the other end can answer it.

The catalog entry describes it as "Coming soon for scheduled scrapes and
agent tool calls" — the connection exists today so a token can be saved
ahead of that integration landing.

## Auth

- **API token**, from `https://console.apify.com/account/integrations`.
- `validate()` pings `GET https://api.apify.com/v2/users/me?token=<token>`
  through the shared open-HTTP proxy (`/api/connections/http`) — Apify's API
  accepts the token as a `?token=` query param, so this GET-only pinger can
  reach it directly. A bad token gets a `401` JSON body
  (`{"error":{"type":"user-or-token-not-found"}}`), which `validate()` turns
  into a thrown error; a good token returns the account profile with `200`.

## Routing

`validate()` only — routed through the generic open-HTTP proxy, not a
dedicated venue route. No other call path exists.

## Gotchas

- Passing validation proves the token authenticates against Apify's account
  endpoint — it does **not** mean any capability is wired. Apify's actor-run
  API (starting/polling runs, reading dataset items) is POST-heavy and has
  no dedicated proxy route here, so there is still no way for widget code to
  reach it.
