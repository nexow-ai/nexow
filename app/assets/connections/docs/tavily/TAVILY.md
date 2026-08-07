# Tavily

AI-native web search API (`docs.tavily.com`) — ranked results, snippets, and
research answers built for feeding LLM agents.

## Not reachable from widget code — and not wired to anything yet

The adapter (`app/connections/providers/tavily.ts`) is a bare
`openDataProvider()` shell: it registers the venue and stores the API key,
nothing else. `fetchHistory`/`subscribe` throw by construction; there is no
`scrape`, `restGet`, `query`, or any other capability method, and no
`server/api/connections/tavily.post.ts` proxy route exists. No other file in
the codebase reads this venue's stored key — it is currently a pure
credential holder with no consumer.

Because it's `kind: service` with `requiresKey: true` and no
`scrape`/`restCustomApi`, the codegen provider filter also excludes it from
the "Data providers available to this user" list entirely, connected or not
— never write widget code that calls `ctx.data.*` with `provider: 'tavily'`;
nothing on the other end can answer it. There is no `ctx.data.search()` or
similar — Tavily search is unrelated to the vector-database `ctx.data.search`
surface (Qdrant etc.); don't conflate the two.

The catalog entry describes it as "Coming soon for grounded research in
widgets and copilots" — the connection exists today so a key can be saved
ahead of that integration landing.

## Auth

- **API key**, from `https://app.tavily.com/home`.
- No connect-time `validate()` — Tavily's API is **POST-only with
  Bearer-header auth**, so the open-HTTP proxy (GET-only, credential headers
  stripped) can't reach it at all, and there's no other pinger that can. A
  stored key is never checked for validity by Nexow.

## Routing

None today — no proxy route, no server-side call site, no browser-direct
call site.

## Gotchas

- Connecting "succeeds" for any non-empty string; there is no verification.
- Treat this exactly like Browserbase for codegen purposes: it will never
  appear in a widget's provider list, so there is nothing to call.
