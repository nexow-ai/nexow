# Web embeds — putting a live website on the canvas

A **web element** is a widget whose content is a website. You type a URL, and the page
renders inside a normal widget box: header, resize, groups, links, phone reflow,
publish — all of it, because a web element *is* a widget and there is nothing new for
those systems to learn.

Two doors lead here:

- **Insert web page** — the header toolbar's globe button and the canvas right-click
  menu, both opening `UiInsertWebModal`. The context menu passes the pointer position
  so the box lands where you clicked; the toolbar lets the layout pick a free slot.
- **`ctx.embed.web({ url })`** — widget code asking for a page directly. `useWidgetAI`
  writes this call itself, without calling the model, when a prompt is an action word
  plus an `https://` URL (`simpleWebEmbedRequest`) — so typing a new address into an
  existing web element's composer re-points it for free, costing no credits.

Both end in the same place: `app/components/widgets/MediaEmbed.vue`.

## The ladder

Not every site can be shown the same way, so there are three rungs. Each is a strictly
more expensive way to answer the same question, and the ladder only climbs on request.

| # | Rung | How it works | Plan |
|---|------|--------------|------|
| 1 | **Direct iframe** | `<iframe src>` straight at the site | Supporter |
| 2 | **Server service** | We fetch the page, strip everything that executes, return static HTML for `srcdoc` | Sponsor |
| 3 | **Remote browser** | A real Chrome at Browserbase, streamed into an iframe | Sponsor |

Rung 1 fails for any site that sets `X-Frame-Options` or a `frame-ancestors` CSP — most
large ones do. `POST /api/embeds/web/check` finds that out *before* the iframe is
mounted, by reading the site's own headers, so the panel can say "this site blocks
embeds" instead of showing an inexplicable blank box.

**Rung 2 is automatic for an account that owns it; rung 3 never is.** When rung 1 turns
out to be blocked, `MediaEmbed` fetches the server-rendered page straight away for a
Sponsor — that rung exists for exactly these pages, and showing a panel whose only
action is "press this" first helps nobody. Climbing to rung 3 stays a deliberate press:
it starts a metered browser session, and doing that for someone who merely glanced at a
link would be spending their money (or ours) without being asked. An account *without*
rung 2 keeps the panel, because there the useful thing to show is what unlocks it.

The auto-attempt is once per URL. A server preview that fails hands the panel back with
the next rung offered as a button, rather than retrying in a loop.

There is no fourth outcome. A link click never lands a static "this site can't be
framed" card on the canvas: a widget that doesn't call `ctx.embed.web` can't reach rungs
2 and 3 at all, which is the one moment they're worth having.

## The gate

One table decides everything: `app/billing/webEmbedTiers.ts`.

```ts
export const WEB_EMBED_FEATURE_TIER = {
  insert:        'supporter',
  serverPreview: 'sponsor',
  remoteBrowser: 'sponsor'
}
```

It is read from both sides, and the two sides answer different questions:

- **Client** — `useWebEmbedAccess()` decides what to *offer*. It never hides the entry
  points: a Free account still sees "Insert web page" and still gets the dialog, which
  explains what the feature is and links to the plans page. A lock nobody can see
  teaches nobody anything, and a lock with no exit is a dead end.
- **Server** — `requireWebEmbedTier(event, feature)` in `server/utils/webEmbedAccess.ts`
  decides what to *serve*, reading the plan from `credit_accounts` via
  `readAccountTier`. It refuses with **402** naming the plan, before the body is read
  and before any socket opens. This is the one that matters: rungs 2 and 3 spend real
  money, and a client-side gate on something we pay for is a suggestion.

A 402 reaching the client means the client's idea of the plan is staler than the
server's — a lapse that has not yet reached `/api/billing/balance`. `MediaEmbed` shows
what the rung costs rather than echoing an HTTP error.

## Routes

| Route | Auth | Plan | Notes |
|-------|------|------|-------|
| `POST /api/embeds/web/check` | none | none | Reads the target's frame-policy headers. Deliberately open — it is consulted before an embed is even attempted, and gating it would only tell an unentitled account *less* about why its page won't load. |
| `POST /api/embeds/web/server` | required | Sponsor | Returns sanitised HTML for `srcdoc`. |
| `POST /api/embeds/web/remote-browser` | required | Sponsor | Creates a session, navigates it, returns `viewerUrl` + `sessionId`. |
| `POST /api/embeds/web/release` | required | Sponsor | Hands a session back. Always 200; `{ released: boolean }`. |

All four live under `/api/embeds/**`, which maps to the guard's `embed` scope in
`server/utils/requestGuards.ts` — 60 requests/minute per IP, 8 KB body cap.

Every one of them takes a URL from the request body and makes *this server* fetch it,
which is a request-forgery primitive. `normalizeWebEmbedUrl` is the gate, and it runs
**before** the network call: HTTPS only, no credentials in the URL, no custom ports, no
loopback / RFC1918 / carrier-grade-NAT / metadata addresses, no `.local` or `.internal`.
The provider's *answer* is distrusted the same way — a viewer URL pointing at loopback
is refused and the paid session released. `test/server/webEmbedRoutes.test.ts` pins all
of it, including three known gaps that are deliberately marked rather than hidden.

## Browserbase

`server/utils/webEmbeds.ts` drives it over plain REST — no SDK, no WebSocket. The app
has no WebSocket server anywhere, and none is needed: the Worker brokers a session and
hands the browser a viewer URL, so pixels never pass through us.

```
POST /v1/sessions                     x-bb-api-key      → { id, seleniumRemoteUrl, signingKey }
POST {seleniumRemoteUrl}/session      x-bb-signing-key  → WebDriver session
POST {seleniumRemoteUrl}/session/:id/url                → navigate
GET  /v1/sessions/:id/debug           x-bb-api-key      → debuggerFullscreenUrl
POST /v1/sessions/:id  {status:'REQUEST_RELEASE'}       → hang up
```

The viewer URL gets `&navbar=false`: the embed is a viewport onto one page, not a
browser the user can drive somewhere else.

### Keys

```
BROWSERBASE_API_KEY       # or NUXT_BROWSERBASE_API_KEY / runtimeConfig.browserbaseApiKey
BROWSERBASE_PROJECT_ID    # optional
```

Read through `readEventEnv` — on Cloudflare Workers secrets arrive as a request-scoped
binding and bare `process.env` reads empty, which is exactly the shape of bug where the
platform key works locally and silently doesn't in production.

A user may also connect **their own** Browserbase key (Connections → Services). That is
an override, not a precondition: it decides who *pays* for a session, not who is allowed
to open one. The "Add Browserbase key" prompt only appears when the deployment answers
503 — it has no provider of its own — because otherwise it would be asking someone to
pay twice.

A generic provider is supported too (`NEXOW_BROWSER_AGENT_ENDPOINT` + `_KEY`): any
endpoint that accepts `POST { url, mode, transport, viewport }` and returns an
embeddable `viewerUrl`. Note it *shadows* the Browserbase path when set — see
`startRemoteBrowserEmbed`.

### Sessions cost money

Billed by the browser-hour, and the plan caps how many run at once (25 concurrent on
Developer, 100 on Startup). So:

- one widget holds at most one session — re-pointing or reloading releases the old one
  before opening the next;
- `MediaEmbed` releases on unmount and on URL change, with `keepalive` so the call
  survives the tab closing;
- the session's own `timeout` (600s) is the backstop, not the plan.

If concurrency becomes the binding constraint, a per-account active-session cap is the
next thing to add — the release path is already in place for it.

## Where things live

| Path | What |
|------|------|
| `app/billing/webEmbedTiers.ts` | the feature → plan table, read by both sides |
| `app/composables/widgets/useWebEmbedAccess.ts` | client gate + the copy that goes with it |
| `app/utils/dashboard/webWidget.ts` | URL → title + `render(ctx)` module |
| `app/composables/widgets/useDashboards.ts` | `addWebWidget` |
| `app/composables/ui-chrome/useInsertWebModal.ts` | shared open state + drop point |
| `app/components/ui/InsertWebModal.vue` | the dialog (and the locked state) |
| `app/components/widgets/MediaEmbed.vue` | the three rungs, rendered |
| `server/utils/webEmbedAccess.ts` | server gate + provider key resolution |
| `server/utils/webEmbeds.ts` | URL guard, frame-policy detection, HTML sanitiser, Browserbase driver |
| `server/utils/accountTier.ts` | `readAccountTier` — the plan, from billing state |

Related: [`browser-direct-connectors.md`](./browser-direct-connectors.md) documents the
same try-the-browser-first-then-fall-back-to-the-server shape for market data.

## Browser extension (OAuth hand-off)

`extension/` ships a bridge (`bridge.js`) that the app reaches through
`useNexowExtension()`. When present, `MediaEmbed` registers each web embed's host; the
service worker then watches that tab's sub-frames and, when one navigates to an OAuth
authorize URL (`client_id` + `response_type`/`redirect_uri`/`scope`), opens it in a real
browser tab instead. When that tab closes the embed's frame reloads, so the session the
user just created in their own browser is used. Header stripping and cookie
relaxation (showing frame-refusing sites without the server/remote rungs) are NOT
implemented — see the open decision in the session notes.
