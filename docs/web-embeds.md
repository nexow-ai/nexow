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

Not every site can be shown the same way, so there are three rungs:

| # | Rung | How it works | Plan |
|---|------|--------------|------|
| 1 | **Direct iframe** | `<iframe src>` straight at the site | Lite |
| 2 | **Cloud browser** | A real Chrome at Browserbase, streamed into the widget | Lite |
| 3 | **Server copy** | We fetch the page, strip everything that executes, return static HTML for `srcdoc` | Lite |

Every paid plan (Lite and Elite) gets all three; Free gets none (see "The gate").

Rung 1 fails for any site that sets `X-Frame-Options` or a `frame-ancestors` CSP — most
large ones do. `POST /api/embeds/web/check` finds that out by reading the site's own
headers, and the shared site list (below) usually knows before even that.

**For a page that refuses to be framed, the cloud browser opens on its own.** A paying
account never sees a panel with a button to press: the widget shows "Opening {host} in
a cloud browser…" and then the page, running in the widget's own browser (its sign-ins
kept, see "What the routes remember"). On the server, a session the site turns away is
retried once through Browserbase's **residential proxy**. Only when even that fails does
the widget fall back to the server copy, and only when that fails too does it say "This
site couldn't be opened", with **Try again** and **Open original**. The automatic climb
is once per URL, so a failure is never retried in a loop.

A Free or signed-out reader gets a small panel instead: what the page needs (sign in, or
the Lite plan, with **See plans**) and **Open original**. There is no tier badge on any of
these states.

Starting a browser unprompted is reserved for a real widget: `Runtime.vue` passes
`auto-browser` and the widget id to `MediaEmbed`, and only when the widget isn't being
watched by a room spectator (their session would run on someone else's screen). Any other
surface shows one **Open in cloud browser** button. A page that frames fine keeps its free
iframe; the toolbar offers **Cloud browser** for when it misbehaves (a bot check, a
sign-in that won't stick) and **Close cloud browser** to go back.

A widget that doesn't call `ctx.embed.web` can't reach rungs 2 and 3 at all.

## The gate

One table decides everything: `app/billing/webEmbedTiers.ts`.

```ts
export const WEB_EMBED_FEATURE_TIER = {
  insert:        'supporter',   // Lite
  serverPreview: 'supporter',
  remoteBrowser: 'supporter'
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
  and before any socket opens. This is the one that matters: the cloud browser and the
  server copy spend real money, and a client-side gate on something we pay for is a
  suggestion.

A 402 reaching the client means the client's idea of the plan is staler than the
server's — a lapse that has not yet reached `/api/billing/balance`. `MediaEmbed` shows
what the rung costs rather than echoing an HTTP error.

## Routes

| Route | Auth | Plan | Notes |
|-------|------|------|-------|
| `POST /api/embeds/web/check` | none | none | Reads the target's frame-policy headers — or answers from the shared site list (`known: true`). Adds `hostVerdict`. Deliberately open and session-free — it is consulted before an embed is even attempted. |
| `POST /api/embeds/web/server` | required | Lite | Returns sanitised HTML for `srcdoc`. |
| `POST /api/embeds/web/remote-browser` | required | Lite | Opens a session (in the widget's context when `widgetId` is sent), returns `viewerUrl`, `sessionId`, `expiresAt`, `proxied`, `resumed`. |
| `POST /api/embeds/web/release` | required | Lite | Notes the page the session is on (with `widgetId`), then hands it back. Always 200; `{ released: boolean }`. |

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
POST /v1/contexts                     x-bb-api-key      → { id }   (once per widget)
POST /v1/sessions                     x-bb-api-key      → { id, seleniumRemoteUrl, signingKey, expiresAt }
     { timeout, browserSettings: { viewport, context: { id, persist: true } }, proxies? }
POST {seleniumRemoteUrl}/session      x-bb-signing-key  → WebDriver session
POST {seleniumRemoteUrl}/session/:id/url                → navigate
POST {seleniumRemoteUrl}/session/:id/execute/sync       → probe: status, title, text
GET  /v1/sessions/:id/debug           x-bb-api-key      → debuggerFullscreenUrl, pages[0].url
POST /v1/sessions/:id  {status:'REQUEST_RELEASE'}       → hang up (the context saves itself)
```

**Getting past a site that blocks cloud browsers.** After navigating, the driver reads
the page from inside (`classifyRemotePage`): a 403/429/451/503, or a refusal page ("Access
Denied", "Attention Required", "unusual traffic", "Pardon Our Interruption", …) counts as
blocked; a "Just a moment…" interstitial gets five seconds to clear (Browserbase solves
captchas itself) before it does. A blocked attempt, or a failed navigation, is released
and retried once with `proxies: true` — Browserbase's residential pool, billed by the
gigabyte, so never the first try for an unknown site. The last attempt is shown whatever
the probe thinks, so a misread page still loads. Infrastructure failures (session,
WebDriver, live view) fail at once rather than spend a second browser on the same fault.

The viewer URL gets `&navbar=false`: the embed is a viewport onto one page, not a
browser the user can drive somewhere else.

### Keys

```
BROWSERBASE_API_KEY          # or NUXT_BROWSERBASE_API_KEY / runtimeConfig.browserbaseApiKey
BROWSERBASE_PROJECT_ID       # optional
BROWSERBASE_SESSION_TIMEOUT  # optional, seconds (60–21600); default 3600
```

The Browserbase plan has to include proxies for the residential retry. The session
lifetime needs no tuning: when a plan refuses an hour, session creation retries with
15 minutes, then 5 (the client renews before `expiresAt` either way).
`BROWSERBASE_SESSION_TIMEOUT` only pins a different starting point.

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

Billed by the browser-hour, and the provider plan caps how many run at once. There is no
per-account cap — any number of widgets may each have one — so the client is careful
with them instead (`app/composables/widgets/useCloudBrowser.ts`):

- one widget holds at most one session — re-pointing, reloading or the viewport toggle
  releases the old one before opening the next;
- it is released on unmount, on URL change and on **Close cloud browser**, with
  `keepalive` so the call survives the tab closing;
- a **visible** widget is renewed 90 s before `expiresAt` (the server resumes the same
  page with the same sign-ins), so a widget left open is never cut off;
- a **hidden** tab is not renewed: the session is released at that point and reopened the
  moment the tab is looked at again. A forgotten background tab never keeps a browser
  running past one session lifetime;
- the session's own `timeout` is the backstop.

## What the routes remember

Migration `0214_web_browser_memory.sql`, both tables service-role only, both **fail-soft**
(`server/utils/webBrowserMemory.ts`): deploys ship before migrations, so a missing table —
or any database error — reads as "no memory" and the browser still opens.

**`web_embed_sites` — the shared site list.** One row per host, learned from every
account's checks: hosts and verdicts, never who asked. `check` answers a host on record as
`blocked` from the list (re-verifying in the background once the verdict is a day old, and
asking the site again after a week). A verdict is `blocked` only for a *universal* block
(`X-Frame-Options: DENY`/`SAMEORIGIN`, `frame-ancestors 'none'`/`'self'`) — true on every
deployment, which share one database. A policy that names the origins it allows, or a
host where one page frames and another doesn't, is `mixed` and always checked live, so the
list can make a widget start in the cloud browser sooner but never keeps a framable page
out of its iframe. `needs_proxy` is set when a site only let the cloud browser in through
the residential proxy; every account's next session on it starts there.

`app/widgets/knownBlockedSites.ts` keeps this device's copy of the `blocked` hosts
(localStorage, 300 newest). `MediaEmbed` reads it synchronously when a widget points at a
page, so a known-blocked host never mounts its iframe at all — no flash of the browser's
"refused to connect" page — and the live check corrects the copy.

**`web_browser_sessions` — each widget's browser.** One row per (account, widget, key
scope): the Browserbase **context** that holds the widget's cookies, sign-ins and storage,
the URL it was opened for, and the page it was last on. Sessions run in the context with
`persist: true`, so whatever the user signs into stays signed in next time; `release`
notes the page first (`pages[0].url`, only if it passes the URL gate), and the next open
for the same URL resumes there. Pointing the widget somewhere new keeps the context but
forgets the old page. `scope` keeps contexts made with the caller's own Browserbase key
(their project) apart from the platform's. A context Browserbase no longer has is
replaced once, transparently.

A context id is a key to someone's signed-in sessions, so it lives here and nowhere
else: not in the widget's code or `ctx.state`, not in anything a publish, install or
collaboration session copies. The client only ever sends the widget id.

**Forgetting deleted widgets.** The daily `docs:purge` task (job 5, run before the tombstone
purge that would erase its evidence) deletes the Browserbase context and the row of a widget
whose head has been a tombstone in `user_docs` for 7 days (`forgetDeletedWidgetBrowsers`). It
needs that positive evidence: an absent head proves nothing, since a privacy-mode account keeps
its widgets on the device. A context Browserbase won't delete keeps its row for the next
run. An own-key row is only dropped: the task holds no key for the user's own project.

## Where things live

| Path | What |
|------|------|
| `app/billing/webEmbedTiers.ts` | the feature → plan table, read by both sides |
| `app/composables/widgets/useWebEmbedAccess.ts` | client gate + the copy that goes with it |
| `app/utils/dashboard/webWidget.ts` | URL → title + `render(ctx)` module |
| `app/composables/widgets/useDashboards.ts` | `addWebWidget` |
| `app/composables/ui-chrome/useInsertWebModal.ts` | shared open state + drop point |
| `app/components/ui/InsertWebModal.vue` | the dialog (and the locked state) |
| `app/components/widgets/MediaEmbed.vue` | the three rungs, rendered; the automatic climb |
| `app/composables/widgets/useCloudBrowser.ts` | one widget's session: open, release, renew |
| `app/widgets/knownBlockedSites.ts` | this device's copy of the blocked-host list |
| `app/widgets/webEmbedRoutes.ts` | the client POST helper (keeps the HTTP status) |
| `server/utils/webEmbedAccess.ts` | server gate + provider key resolution |
| `server/utils/webEmbeds.ts` | URL guard, frame-policy detection, HTML sanitiser, Browserbase driver (contexts, probe, proxy retry) |
| `server/utils/webBrowserMemory.ts` | the shared site list + per-widget browser memory |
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
relaxation (showing frame-refusing sites without the cloud browser) are NOT
implemented — see the open decision in the session notes.
