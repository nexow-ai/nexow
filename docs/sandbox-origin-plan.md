# Plan: run widget sandboxes on their own origin

**Status:** implemented behind `runtimeConfig.public.sandboxHost` (empty = off). Domain: `nexowsandbox.com`.
Code: `workers/sandbox-host/` (the Worker), `app/widgets/sandbox/document.ts` (srcdoc split into
shell + bridge), `app/widgets/sandbox/origin.ts` (host-side loader, probe, fallback, cleanup).
Remaining before default-on: DNS + deploy of the Worker, then the measurement below.

**Differences from the proposal below**
- The frame label is a random 128-bit value kept per device in localStorage (`nexow-sandbox-labels`),
  not an HMAC of the widget id: it cannot collide (a collision would merge two widgets' origins).
- Hosts are `<label>.nexowsandbox.com` (prod), `<label>-stg.…`, `<label>-dev.…`, one Worker per
  environment: a route wildcard may only lead the pattern (`*-dev.nexowsandbox.com/*`).
- Frame types done together: widget (`Runtime.vue`), wire runtime (`LinksRuntime.vue`), terminal
  (`Terminal.vue`). The mobile `/embed/w/<id>` embed, `MediaEmbed.vue` and prepared native graphs stay on srcdoc.
- Rollout: `sandboxRollout` (% of devices, per-device bucket); `localStorage['nexow-sandbox-origin']`
  = `1`/`0` forces it on/off for testing. A one-shot `no-cors` fetch of `/health` (4 s) decides
  per session; unreachable means every frame uses srcdoc.
- **The bridge is served from ONE host per environment** (`bridge[-stg|-dev].nexowsandbox.com`), not
  from each frame's own host. Measured in Chrome: the HTTP cache partition is shared across
  `<label>.…` hosts (libraries from `esm.sh` came from cache in every frame), but the cache KEY
  includes the full URL, so a bridge at `<label>.…/b/…` was downloaded again per widget. The
  frame's CSP names that exact URL in `script-src`; the script is loaded `crossorigin="anonymous"`.
- Per-widget storage: accepted. `clearSandboxStorage(id)` runs when a widget is removed
  (`/clear` answers `Clear-Site-Data: "cookies", "storage"`; not available in Safari). An undo of the
  removal restores `ctx.store`, not the frame-local storage.
**Why now:** it is the largest structural widget cost left after the 2026-10 perf passes.

## The problem, as measured and as read in the code

Every widget runs in `<iframe sandbox="allow-scripts" :srcdoc="…">`
(`app/components/widgets/Runtime.vue:648-653`; also `LinksRuntime.vue`, `Terminal.vue`). With no
`allow-same-origin`, each frame's document origin is **opaque**. Three consequences:

1. **No shared HTTP cache.** An opaque-origin frame gets a cache partition of its own, so every
   widget re-downloads the libraries it imports (`esm.sh`, `jsdelivr`, …) on every boot. Measured
   earlier (see the `sandbox-iframes-bypass-http-cache` memory); `modulepreload` hints and
   `ctx.onPause` shipped as mitigations, not a fix.
2. **A ~53 KB bridge inlined into every `srcdoc`** (`SANDBOX_SRCDOC`, `app/widgets/sandbox.ts:710`
   onward, versioned by `SANDBOX_VERSION`). Each frame parses and compiles it again; as inline text
   it cannot use V8's code cache.
3. **(Hypothesis, to be measured)** all widget frames run in the app's own renderer process, so a
   heavy widget competes with the UI for the main thread. The perf notes already record that
   sandboxes "share the host page's main thread".

A real origin changes all three: the cache is shared, the bridge becomes a cacheable external
script, and — under Chrome/Firefox site isolation — a frame on another *site* may be placed in
its own process.

## What must not regress

The opaque origin is also the security boundary today. It gives widgets (untrusted, often
model-generated or published by strangers):

| Property today | Why it holds |
|---|---|
| Cannot read the app's DOM, storage or cookies | opaque origin, no `allow-same-origin` |
| Cannot read another widget's DOM or data | each frame is its own opaque origin |
| Requests reach our servers as `Origin: null`, **no cookies** | cross-site + opaque; only routes that set `access-control-allow-origin` are readable (`server/api/maps/*`, `/api/connections/image|video`) |
| No `localStorage` / IndexedDB / cookies of its own | opaque origin throws |
| Cannot be framed or script the host | `sandbox` + the host talks only by `postMessage` |

Any design that loses one of these is not acceptable. Two obvious designs do:

- **`sandbox.nexow.ai` (a subdomain of the app's site).** It is **same-site** with `x.nexow.ai`.
  Requests from a widget to `x.nexow.ai` would then carry the user's `SameSite=Lax` session
  cookies, so widget code could trigger authenticated requests (and read any route that
  reflects a permissive CORS header). The opaque origin never had that exposure. **Rejected.**
- **One shared sandbox origin for all widgets.** Every widget frame would then be same-origin
  with every other: widget A could script widget B's DOM (`window.parent.frames[i]`) and read
  its data. **Rejected.**

## Recommended design

**A separate registrable domain, with one subdomain per widget instance.**

```
app            https://x.nexow.ai
sandbox host   https://w-<label>.<sandbox-domain>/f.html     e.g. nexow-sandbox.net
```

- **Cross-site** from the app, so no cookies ride along (SameSite), and a different process under
  site isolation.
- **Per-widget origin** (`w-<label>`), so widgets stay isolated from each other. The HTTP cache is
  partitioned by *site* (top-level site + frame site), not origin, so all `w-*` subdomains share
  one cache partition: the bridge and every CDN library are fetched once and reused.
- `<label>` = a truncated HMAC of the widget id under a per-device secret. It is a pseudonym that
  appears in `Origin`/`Referer` toward CDNs, so it must not be the plain widget id, and must not
  be stable across users for a published widget.
- **A separate Worker with no bindings and no secrets** serves the sandbox host: static assets
  only (`f.html`, `b/sandbox-v<N>.<hash>.js`). It cannot reach Supabase or any env var, so a bug
  there has no blast radius into accounts.

### What the frame looks like

```html
<iframe src="https://w-<label>.<sandbox-domain>/f.html?v=<N>&app=<origin>"
        sandbox="allow-scripts allow-same-origin" allow="" referrerpolicy="no-referrer">
```

`allow-same-origin` is safe **only** because the frame's origin differs from the embedder's; a
test must pin that (see Tests). `f.html` is a few hundred bytes: a `<script src="/b/…js">` for the
immutable-cached bridge. Widget code still arrives by `init` as a data URL, unchanged.

The CSP moves from a `<meta>` in the srcdoc to an **HTTP header** on `f.html`. It is templated per
request from the `app` query parameter, validated against an allow-list of app origins (prod, stg,
dev), because `sandboxCsp(assetOrigins, connectOrigins)` embeds the app's own origin
(`img-src`/`connect-src`). `frame-ancestors` lists the same allow-list.

## Code changes

| Area | Change |
|---|---|
| `app/widgets/sandbox.ts` | Emit the bridge as a build artifact with a content hash (today a template string); keep `SANDBOX_SRCDOC` as the fallback path. |
| `app/components/widgets/Runtime.vue`, `LinksRuntime.vue`, `Terminal.vue` | `src` instead of `srcdoc` when a sandbox origin is configured and reachable; same `frameKey` logic. |
| `app/composables/widgets/useWidgetBridge.ts` | `postMessage(msg, '*')` → the frame's exact origin; also check `e.origin`, in addition to the existing `e.source` match in `hostMessageRouter.ts`. This is a hardening, not just a migration. |
| `nuxt.config.ts` | `runtimeConfig.public.sandboxOrigin` (empty = today's behaviour; dev and embeds stay on `srcdoc`). |
| new Worker (`sandbox-host/`) | Static assets + header template; own `wrangler.jsonc`, no bindings. |
| `server/api/maps/*`, `/api/connections/image`, `video`, `video-relay` | **No change needed.** All already answer `access-control-allow-origin: *` (checked: `TILE_CORS_ORIGIN = '*'`, `image.get.ts`, `video.get.ts`, `video-relay.get.ts`), which a named sandbox origin satisfies exactly as `Origin: null` does today. Re-audit that list when adding a route: a route that sets `*` is readable from a widget either way. |
| `docs/` | Update `docs/wires.md`, the sandbox notes, and `docs/web-embeds.md` where they describe the opaque origin. |

## New exposure to decide on

A real origin gives each widget **`localStorage`, IndexedDB and `document.cookie`** of its own.
Today those throw. That is a new capability outside `ctx.store` (no 64 KB cap, not synced, not
removed with the widget). Options: accept it (per-widget origin, device-local, never sent to our
servers); or shrink the surface with a header (`Permissions-Policy`, `Clear-Site-Data` on
unmount). Needs an explicit decision; the plan assumes "accept, document, and clear per-widget
storage when a widget is deleted".

## Rollout

1. Build the host Worker and the frame loader behind `sandboxOrigin` (empty by default).
2. Dual path: if the sandbox origin does not answer within a short deadline, fall back to
   `srcdoc` for that session. This also covers offline use, which the main app's service worker
   cannot cover for a different origin.
3. Enable for the owner's account, then a percentage, then default. Keep `srcdoc` for the
   mobile `/embed/w/<id>` WebView until separately verified.

## Measuring it (use the perf harness, quiet machine, service worker bypassed)

On a 36-widget screen, before/after: requests and bytes for CDN libraries per boot (target: from
N to ~1 per distinct library); the `widgets` boot phase; long tasks and main-thread blocking
while widgets boot; scripting time per frame (V8 code cache on the external bridge); renderer
process count and total memory. **Success:** library fetches collapse, the `widgets` phase and
parse cost drop, and no new long tasks. **Abandon if** memory or boot regress materially, or if
process isolation shows no benefit and caching alone is not worth the added moving parts.

## Tests to add with it

- The sandbox origin's **registrable domain differs from the app's** (guards the same-site trap).
- The host sets no cookies, and `f.html` carries a CSP header with the expected `frame-ancestors`.
- Two widgets get different origins; the router rejects a message whose `e.origin` is not its own.
- A widget cannot read the app's cookies or another widget's frame (a real-browser check).
- Fallback: an unreachable sandbox host yields the `srcdoc` path and a working widget.

## What the owner has to provide

A domain (a separate registrable domain, e.g. `nexow-sandbox.net`), DNS with a wildcard record
proxied by Cloudflare (Universal SSL covers a first-level wildcard), and deploy rights for a second
Worker. Rough effort once those exist: a few days for the host, loader, tests and rollout flag;
the measurement and a staged rollout are most of the calendar time. This estimate is a guess.

## Open questions

- Are all three frame types (widget, wire runtime, terminal) moved together, or widgets first?
- Is per-widget-instance the right isolation granularity, or per lineage (better cache locality for
  identical published widgets, weaker isolation between instances)?
- Safari does not isolate by site, so only the caching benefit applies there; acceptable?
