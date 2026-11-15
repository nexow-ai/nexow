# Widget APIs

A widget's own HTTP endpoints, declared by its author and served under their
profile.

```
GET  /<username>/api/widgets/<slug>/<controller>/<endpoint>
POST /<username>/api/widgets/<slug>/<controller>/<endpoint>
```

## The problem

> **Since 2026-10 a widget may instead carry a real backend** (`app.json` + `backend/`,
> see [widget-apps.md](./widget-apps.md)) with routes served at
> `/<username>/apps/<slug>/<route>`. The declarative spec below stays for widgets WITHOUT a
> backend and keeps serving every API already published; the builder no longer offers
> `write_api_spec` to an app widget.


A widget was a piece of UI. It could read — from a venue, from a public API, from
its own store — and draw. It could not be read FROM, and it could not be sent
anything. So a widget that computes something worth having could not share it,
and a widget that wants a submission had nowhere to put one.

[Profile data APIs](./profile-data-apis.md) solved half of the first problem:
they publish the reads a widget was OBSERVED making, as GET-only endpoints under
the author's profile, so a viewer with no key of their own can still run a keyed
widget. That machinery is unchanged and still serves every installed copy.

What it cannot express is an API someone would design: named things, a write
path, and a say in who may call what.

## The shape

| | |
|---|---|
| **Controller** | a named group of endpoints — `quotes`, `alerts`, `admin` |
| **Endpoint** | one URL. `GET` to read, `POST` to write or act |
| **Auth tier** | `public` (anyone) / `user` (any Nexow account) / `owner` |
| **Handler** | a list of typed STEPS, not code |
| **Identity** | keyed on **lineage** — the id that survives install |

An author declares all of it as one spec (`app/widgets/apiSpec.ts`), usually by
asking for it in Chat. A build publishes what it declares once it has committed, except that
an endpoint reading through the author's connection stays owner-only until they approve it
from the chat or the Public API section of the widget's Backend tab, which states what would go live.

## Why handlers are declarative

There is no server-side `eval` in this codebase and there cannot be — the
Cloudflare Workers runtime blocks `new Function`, which is why bots run bundled
processors rather than authored JS. A widget's handler is in exactly that
position: written by an LLM, executed on our infrastructure, under the author's
credentials.

That constraint turned out to be the design rather than a limit on it. Because a
handler is a fixed list of typed steps over a closed set of operations, every
question an auditor wants to ask is answerable by READING it: which venues it
touches, whether it writes, what it can return, how much it can cost. None of
those are decidable about code.

Six steps, and that is the whole list:

```jsonc
{ "op": "venue",  "as": "candles", "method": "history", "venue": "oanda",
  "params": { "symbol": { "$ref": "input.symbol" } } }   // the author's key
{ "op": "http",   "as": "wx",  "url": "https://api.open-meteo.com/v1/forecast",
  "query": { "latitude": { "$ref": "input.lat" } } }     // keyless, fixed host
{ "op": "records.query",  "as": "rows", "collection": "notes", "mine": true }
{ "op": "records.put",    "as": "saved", "collection": "notes", "data": { … } }
{ "op": "records.delete", "as": "gone", "collection": "notes", "id": { … } }
{ "op": "transform", "as": "out", "from": { "$ref": "steps.candles" },
  "pipeline": [{ "op": "pick", "fields": ["time","close"] }] }
```

Every value is a literal or a `{ "$ref": … }` into `input`, `steps`, `caller` or
`now`. There is no expression evaluator and no string interpolation — `concat` is
a named op with its own bounds, because an interpolation syntax is how a query
language becomes an injection surface.

## The rules that keep it safe

Each of these was a live hole in an earlier draft, found by reading the code.
They are enforced in `validateApiSpec()`, re-checked by SQL constraints, and
each has a regression test written as the exploit
(`test/widgets/apiSpec.test.ts`).

### 1. The caller cannot steer a venue step

A venue step spends the author's key on a stranger's request, so the request may
not choose WHAT is asked — only which of a set of questions the author already
approved.

- **Only the method's own params.** An unknown key is refused, not forwarded.
- **Opaque params must be literals.** `sql`, `vector`, `filter`, `params`, `ids`
  and `spreadsheet` cannot come from the request at all. Without this,
  `params: { sql: { $ref: "input.sql" } }` on a public GET is
  `curl '…/db/run?sql=SELECT * FROM customers'` against the author's database,
  on the author's credential, by anyone.
- **A scalar param from the request must be enumerated.** `venueGet`'s `path` is
  a scalar; unenumerated it is an arbitrary-path client against the author's
  broker (`?path=/v3/accounts/<id>/transactions`). The enum is the same
  instrument 0132 uses: the author widens a call into the set of calls they are
  willing to publish, and nothing outside it is reachable.
- **No laundering.** A ref to `steps.*` or `caller.*` in a venue param is refused
  too — a step's output can carry request data.

### 2. `http` cannot become an open proxy

`url` is a **literal**. Making it a ref would turn a public endpoint into a
generic proxy on Nexow's egress IP: traffic laundering, third-party IP-ban
evasion, and our address in somebody else's abuse report. `parseOpenHttpUrl`
blocks loopback and the private ranges; it does not block "any host on the
internet", because for `ctx.data.http()` — which runs at the viewer's own
request — that was never the threat.

The author fixes the host and path; only `query` varies.

An endpoint also cannot call **us**: `execute.ts` refuses a URL on our own
origin. An endpoint that could call an endpoint is a recursion with a fan-out
factor.

### 3. A per-caller answer is never cached

The response cache is keyed on the declared inputs and nothing else. So an
endpoint whose answer depends on WHO asked must not touch it: Alice calls a
`user`-tier GET with `mine: true` and no params, her rows land under the empty
param key, and Bob — a different signed-in user who passes the same tier gate —
is handed them within the TTL. No crafted request, no mistake by the author.

Refused at publish (`ttlSeconds` must be 0), and refused again in the route, so a
row written by an older build cannot leak either.

### 4. Only a row's writer may overwrite it

`widget_api_record_put` updates on key collision only for the account that wrote
the row, or the widget's owner. And an **anonymous write may not choose its key**
at all — it always appends under a server-minted uuid. Without both, a public
POST endpoint whose key comes from the request lets a stranger rewrite every
entry in a leaderboard or a waitlist, one key at a time.

This is deliberately unlike `widget_room_items` (0127), where any audience member
may write any key: that is a shared board two people play on together, and its
writers are always authenticated members of a known audience. Here a writer can
be an anonymous stranger.

### 5. Refusals are indistinguishable

An unknown widget, an endpoint that does not exist, a param outside its enum and
an audience the caller is not in all return **404**. Whether someone has a
private endpoint is information about them.

Two deliberate exceptions: **401** when a tier needs a caller and there is none
(otherwise no client could learn to authenticate), and **429**, which says
nothing about what exists.

## Authentication

| Caller | How |
|---|---|
| A signed-in browser | the session cookie, same-origin |
| A widget | `ctx.api` — the host makes the call with the viewer's session |
| Anything else | `Authorization: Bearer nxw_…` |

`nxw_` tokens (`widget_api_tokens`) are stored as a SHA-256 hash, never the
token; they can be scoped to one widget, expired and revoked. They are narrow by
construction — they reach widget API endpoints and nothing else. A Supabase
access token is deliberately NOT accepted as a bearer here: it is the whole
session, and a developer pasting one into a CI secret would be handing over their
account.

Classification is by **prefix**, not by trying each in turn — "try it as a token,
then as a JWT" makes every failed attempt a GoTrue round trip an attacker can
drive.

### CORS

A `public` GET sets `access-control-allow-origin: *`, so genuinely public data is
readable from any page. Credentials are never allowed, so a browser sends no
cookie and the response cannot depend on an ambient session. **No other tier and
no POST gets a CORS header at all** — as `app/widgets/sandbox.ts` puts it, the
per-route opt-in is the real boundary.

> This is a one-way door. Once third-party pages depend on the public tier being
> CORS-readable, requiring a token later breaks consumers we cannot see and
> cannot notify. Widening it further deserves the same suspicion.

## Widgets calling APIs — `ctx.api`

```js
const rows = await ctx.api.get('alice/btc-tracker/quotes/latest', { symbol: 'EUR_USD' })
const mine = await ctx.api.self('quotes/latest', { symbol: 'EUR_USD' })
await ctx.api.selfPost('notes/add', { text: 'hello' })
```

The sandbox cannot make these calls itself. It carries no `allow-same-origin`, so
its requests reach us with a null `Origin` and no cookies, and every
authenticated tier refuses them. The **host** makes the call.

The widget passes PARTS — user, widget, controller, endpoint — never a URL. The
host builds the address inside `/<username>/api/widgets/` and re-validates every
segment, so widget code cannot aim the viewer's session at `/api/vault/list` or
any other app route.

## Sharing: install vs fork

This is one identity decision, and it does all the work.

- **Install keeps the lineage**, so an installed copy resolves the AUTHOR's live
  endpoints. That is the point: a consumer with no OANDA key reads the author's
  published slice, and the author's key never leaves the server.
- **Fork mints a new lineage**, so a fork resolves nothing. Also the point: a
  fork is a different widget and must not inherit reach into the original
  author's credentials just because it inherited their code. It publishes its own
  API, on its own keys.

The declared spec travels with the artifact as a **draft**, stripped of the
author's `connection` ids — those name rows in their vault and mean nothing to
anyone else. Stripped client-side as a convenience and again in
`sanitize_widget_api` (0149) as a fact, because a payload is a client claim and
0106-0112 exist precisely because those are not believed.

A **compiled** publication (source withheld) carries no API at all: an endpoint
list describes what the code does in enough detail to reimplement it. The
tempting halfway house — ship the contract, drop the handlers — argues those URLs
are already callable, but that only holds for a spec the author actually
published, and neither the client nor `sanitize_widget_api` can tell a live
contract from a draft nobody has ever served. The one case they cannot
distinguish is the one that would leak, so the spec is dropped whole.

## Bounds

| | |
|---|---|
| Controllers / endpoints | 8 / 32 (12 per controller) |
| Steps per handler; transform ops | 12; 12 |
| Params per endpoint; enum values | 16; 24 |
| Rows per query; records per widget | 1 000; 10 000 |
| Bytes per record; per response | 16 KB; 1 MB |
| POST body | 32 KB |
| Request budget | 20 s wall clock |
| Cached rows per endpoint | 500, least-recently-fetched evicted |

Rate limits: 240 GET / 30 POST per minute per IP (in-process), plus cluster-wide
Postgres budgets that are the actual security control — 120 writes/hour per
caller, and 600/hour per endpoint for an **uncached** read that spends the
author's credential. A cached read is already bounded by its refresh lease.

## What it does not do

- **Privacy-mode authors cannot publish an API.** Their credentials live only in
  the per-device seal, never in `user_secrets`, so no server can execute a venue
  step. Do not "fix" this by copying the secret up.
- **A retried POST that appends can double-write.** The deadline abandons rather
  than cancels, so a write that overruns is reported as a timeout while the
  insert may still land. The write RPC is an idempotent upsert on
  `(lineage, collection, key)`, so a caller-supplied id converges on retry; an
  append has no such key. Prefer an id for anything that must not repeat.
- **There is no join, no index and no schema.** `records` is one flat collection
  of JSON rows per widget. A widget that needs a database should use
  `ctx.data.query()` against a real one.
- **Publishing a public endpoint is not DRM.** A paid widget whose headline
  number is served by its own `public` GET is one `curl` away from being free.
  That is a product decision the author makes; the tier picker is where they make
  it.
- **A GET cannot write, and a POST is never cached.** HTTP semantics are
  load-bearing here, not decorative: a GET that writes is a GET a crawler, a link
  preview or a browser prefetch will fire.

## Files

| | |
|---|---|
| `app/widgets/apiSpec.ts` | the contract: types, bounds, `validateApiSpec` |
| `app/widgets/apiPublish.ts` | spec → endpoint rows; connection resolution; `stripApiConnections` |
| `app/composables/widgets/useWidgetApi.ts` | draft / live / try-it |
| `app/components/widgets/PublicApiSection.vue` | the console (a section of the Backend tab, `BackendTab.vue`) |
| `app/codegen/apiSpecTool.ts` | the builder's `write_api_spec` tool |
| `server/utils/widgetApi/evaluate.ts` | refs and transforms (pure) |
| `server/utils/widgetApi/execute.ts` | the steps (credentials, egress, records) |
| `server/utils/widgetApi/request.ts` | bearer classification, input coercion |
| `server/utils/venueRead.ts` | method → adapter, shared with data feeds |
| `server/utils/ownerConnection.ts` | the one place a credential is opened for someone else |
| `server/utils/profileNamespace.ts` | who may own `/<username>/…` |
| `server/routes/[username]/api/widgets/[slug]/[controller]/[endpoint].ts` | the route |
| `server/api/widgets/api/records.post.ts` | the Data tab's owner-only read / edit / delete of stored records |
| `app/components/widgets/ApiRecordsTab.vue`, `app/composables/widgets/useWidgetApiRecords.ts` | the Data tab of a widget without a backend |
| `supabase/migrations/0148_widget_apis.sql` | tables, predicates, RPCs |
| `supabase/migrations/0149_widget_api_artifact.sql` | carrying the spec through publication |

Tests: `test/widgets/apiSpec.test.ts`, `apiPublish.test.ts`, `apiSharing.test.ts`,
`test/server/widgetApiEvaluate.test.ts`, `test/server/profileNamespace.test.ts`,
`test/codegen/apiSpecTool.test.ts`, `test/components/widgets/PublicApiSection.test.ts`,
`test/server/widgetApiRecordsRoute.test.ts`, `test/components/widgets/ApiRecordsTab.test.ts`.

Related: [profile data APIs](./profile-data-apis.md) (the GET-only predecessor),
[widget traceability](./widget-traceability.md) (lineage, and the dual-whitelist
pattern), [connectors](./connectors.md), [SECURITY](./SECURITY.md).
