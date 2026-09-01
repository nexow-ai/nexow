# Profile data APIs

Publishing a widget's **keyed** reads as audience-scoped GET endpoints under the
author's own profile, so a viewer without that connection can still run the widget.

> **This is the GET-only predecessor of [widget APIs](./widget-apis.md).** It is
> unchanged and still what an installed widget falls back to when the viewer has
> no connection of their own. Widget APIs generalize it: named controllers, a
> write path, and three auth tiers. Reach for this when a widget's OBSERVED reads
> should be shareable; reach for that when an author wants to design an API.

## The problem

A widget built on a keyed connection is unusable by anyone else. `useWidgetBridge`
throws `Connect <venue> to use this data`, and the connections popover offers a
"Connect" row — i.e. it asks a stranger to open a brokerage account in order to look
at a chart. Publishing such a widget produced a listing nobody could run. On shared
screens it was worse: `detectWidgetShareMode()` classified any keyed widget as
`snapshot` and froze it to a thumbnail.

## The shape

```
GET /<username>/api/w/<lineageId>/<slug>?symbol=EUR_USD&interval=H1
```

- **GET only.** There is no write path. `order`, `closePosition`, `upsert` and
  `delete` cannot be stored, so they cannot be served.
- **Keyed on lineage** (`app/widgets/lineage.ts`) — the only widget identity that
  survives install and fork, so every installed copy resolves the same feed. A fork
  mints a new lineage and therefore resolves nothing.
- **Cached, with a bounded refresh.** Upstream call rate is
  `distinct params ÷ ttl`, never a function of visitor count.

## Three rules

### 1. Only reads that are safe to share

`app/widgets/dataSignature.ts` holds the split. Thirteen methods are publishable;
the rest are refused, each for its own reason:

| Blocked | Why |
|---|---|
| `account`, `positions` | reads, but they return the author's balance, NAV, P&L and open book |
| `order`, `closePosition` | move money |
| `upsert`, `delete` | destroy data |
| `scrape` | bills a third party per call |
| `http` | already credential-free — publishing it only builds an open proxy |

This is a **dual whitelist**, the [widget-traceability](./widget-traceability.md)
pattern: the TS list and the `widget_data_endpoints_method_check` constraint in
migration `0132` must agree. A method added to one but not the other is either dead
or a leak. A compile-time exhaustiveness check in `dataSignature.ts` fails the build
if a new `ctx.data` method is left unclassified.

### 2. Only calls the widget actually made

Params split in two:

- **scalars** travel in the URL and are what an author may widen into an enum
- **opaque** (a SQL string, a query vector, a nested params object) never appear in
  the URL and are replayed verbatim from storage

A request is matched by `matchParams()` **before any credential is decrypted**.
Every published param must be supplied, no extra may be, and every value must be in
its enum. Anything else is a 404.

Because the SQL never reaches the URL, two SQL queries are two endpoints — hence the
hashed slug suffix when `method`+`venue` collide.

### 3. Refusals are indistinguishable

An unknown endpoint, a param outside the enum, and an audience the caller is not in
all return **404, never 403**. Whether a friends-only feed exists is itself
information about the author.

## Audience

The feed vocabulary is the room vocabulary from `0127`: `everyone` / `followers` /
`friends` / `friend_tag`, evaluated by `private.can_read_widget_feed_audience` — a
copy of `can_view_post` with the standard block exclusion.

`everyone` is fully anonymous and edge-cacheable. Anything else requires a signed-in
session and is re-checked per request against the author's **live** graph, so a
viewer who is unfriended stops reading immediately, and the response is
`private, no-store`.

In the publish dialog the audience is **derived, not a fourth control**: it follows
the announcement post's visibility. `private` disables the feed — an announcement
only the author can see, backing an endpoint other people call, is incoherent.

## Lifecycle

Created by the publish flow, bound to the listing, revoked with it: a trigger on
`marketplace_assets.unlisted` flips `widget_data_feeds.enabled` (unlisting is the
retraction path — there is deliberately no delete policy on `marketplace_assets`).
`disable_widget_data_feed(lineage)` retracts without republishing. Republishing
replaces the endpoint set **wholesale**, so a dropped endpoint stops serving.

## How execution works

The route reuses the **real venue adapters** (`app/connections/providers`), so a
published feed returns byte-identical shapes to what the widget saw when its author
built it, and all 91 venues work with no per-venue server code.

That is only possible because of `server/plugins/internalFetchLength.ts`. Adapters
call their Nitro proxy with a **relative** url. Server-side that resolves fine inside
a request handler — what failed was `server/middleware/0.guard.ts` step 3, which
requires a `Content-Length` that an internal `$fetch` never sets, so every call came
back `411 Length Required`. The plugin adds that one header.

> Note: `app/bots/keylessProviders.ts` records a *different* symptom — `Failed to
> parse URL from /api/connections/kucoin` — from the **scheduled task** context,
> which has no request and therefore no local app to resolve against. The plugin
> does not fix that case, and bots Tier 1 stays keyless for its own reasons.

The guard is **not** relaxed: an over-cap body still 413s, the per-IP limit still
applies, and routes still enforce their own field caps. Relaxing it for
"internal-looking" requests was the alternative and is not safe — internal and
network requests differ only in spoofable ways (an attacker can send
`Host: localhost`).

## The refresh lease

`take_widget_data_lease` is one `INSERT … ON CONFLICT DO UPDATE … WHERE`, so the
decision and the claim are a single statement. A read-then-write would let two
concurrent misses both see "stale" and both call the venue — precisely the
amplification this prevents. Exactly one caller per ttl window wins; everyone else
serves the stale row. A crashed holder is reclaimed after 60s. Errors are cached for
30s so a broken upstream cannot become an amplifier.

## What it does not do

- **Privacy-mode authors cannot publish a feed.** Their credentials live only in the
  per-device seal, never in `user_secrets`, so no server can execute the refresh.
  Do not "fix" this by copying the secret up.
- **A shared trading dashboard renders its chart but not its account panel.** That is
  the deliberate consequence of the blocked list.
- **A symbol picker only offers the symbols the author enumerated.** Widgets with a
  free-text input degrade to the enum. That is the trade for not building an open
  proxy onto someone's broker.

## Files

| | |
|---|---|
| `app/widgets/dataSignature.ts` | the publishable split, canonicalization, identity |
| `app/widgets/dataFeedPublish.ts` | grouping recorded calls into endpoints |
| `app/composables/widgets/useWidgetDataCalls.ts` | recording, on success |
| `app/composables/widgets/useWidgetDataFeed.ts` | the runtime fallback |
| `server/utils/widgetDataFeed.ts` | match, decrypt, execute, lease |
| `server/routes/[username]/api/w/[lineage]/[endpoint].get.ts` | the public endpoint |
| `supabase/migrations/0132_widget_data_feeds.sql` | tables, predicates, RPCs |

Tests: `test/widgets/dataSignature.test.ts`, `test/widgets/dataFeedPublish.test.ts`,
`test/server/widgetDataFeed.test.ts`.

Related: [widget APIs](./widget-apis.md), [widget-traceability](./widget-traceability.md),
[connectors](./connectors.md), [marketplace-payments](./marketplace-payments.md).
