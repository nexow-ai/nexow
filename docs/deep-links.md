# Deep links: the URL contract

Every addressable surface of the app is expressible as a query string, and every one
of them round-trips: **what you are looking at is what a shared link reopens.**

```
/?marketplace                open the Marketplace panel
/?connectors=binance         open Connections, focused on Binance
/?account=plans              open Account on the Plans tab
/?notifications              open the dock's notifications bubble
/?x=1&y=2                    show the 1st screen of the 2nd workspace
/?market=<asset-id>          open one marketplace listing
```

They compose. `/?x=1&y=2&connectors=binance` is a link to a specific screen with the
Binance connection open beside it.

## Why bare keys

The obvious design is `?panel=connectors&venue=binance`. This uses one **bare key
per surface, named after the surface**, because these links are typed and pasted by
people:

- `?connectors=binance` reads as what it does
- several of them compose without inventing a grammar
- a key this build doesn't know is ignored, rather than hijacking the one key that
  everything shared

The pre-existing `?panel=<id>[&tab=<tab>]` form still works — `readDeepLink()` folds
it into the same result, and the writer rewrites it into the bare key.

## The keys

| Key | Opens | Value |
| --- | --- | --- |
| `account` | Account panel | `profile` · `reputation` · `inbox` · `contacts` · `usage` · `notices` · `plans` (legacy `tokenPacks` opens Plans → Packs; legacy `store` / `mine` open Marketplace → Store) |
| `community` | Community panel | `discover` · `you` · `dao` · `following` · `contacts` · `people`. Sub-keys: `&room=<id>` with `chat`; `&proposal=<id>` with `dao` opens that proposal (the link committed into every on-chain proposal's `descriptionLink`, so it must keep working) |
| `marketplace` | Marketplace panel | an asset kind (the Browse view), or `store` for the Store view — on another Store shelf the shelf names itself: `purchases` · `royalties` (legacy `mine` opens the Store) |
| `copilot` | Copilot panel | `chat` · `history` · `skills` · `kwami` |
| `library` | Widgets panel | `on-canvas` · `library` · `groups` · `screens` · `workspaces` · `links` |
| `connectors` | Connections panel | a **venue id** (`binance`) or a tab (`wallets`) |
| `monitor` | Monitor panel | bare for the Overview, `backends` for the fleet view |
| `settings` | Settings panel | `general` · `themes` · `security` · `device` · `devices` · `shortcuts` |
| `notifications` / `messages` | the dock's popups | — |
| `x` | the active screen | 1-based position in the tab strip |
| `y` | the workspace holding it | 1-based position in the rail |
| `market` | one marketplace listing | asset id |
| `q` | the open catalogue's search | free text |
| `w` / `screen` | *legacy* — the workspace and screen by name | name, slug, id or 1-based position |

`connectors` kept its old id through the connectors→connections rename precisely so
links like `?connectors=binance` never broke.

### Keys that were panels

Some surfaces were panels of their own and have since moved — four now live inside
another panel (2026-11-01), and Bots / Agents became widgets. Their old keys are
still **read** — links live in year-old chat threads — and rewritten into
the host's key on the first write, like the legacy `?panel=` pair
(`LEGACY_NESTED_PANELS` / `LEGACY_AUTOMATION_KEYS` in `app/deeplink/params.ts`):

| Old key | Lands on | Rewritten as |
| --- | --- | --- |
| `kwami` | Copilot → Kwami | `?copilot=kwami` |
| `reputation` | Account → Reputation | `?account=reputation` |
| `store` | Marketplace → Store, on the named shelf if there is one | `?marketplace=store` / `?marketplace=purchases` |
| `themes` | Settings → Themes | `?settings=themes` |
| `bots` / `agents` | the widget the bot or agent became (`?widget=<id>`); `?bots=mission` opens `?monitor=backends`; a bare key opens Account → Notices | — |

An old `?themes=<id>` used to **select** that theme in the editor; it now just
opens the Themes tab. It never applied the theme, and still doesn't: repainting
someone's whole UI because they followed a link is the same hostile move the
marketplace installer refuses to make.

### The canvas is a coordinate

`/?x=1&y=2` is the first screen of the second workspace. The canvas *is* a grid —
workspaces run down the rail, screens run across the tab strip — so a position names
a place in it with two digits instead of two names that have to be spelled, cased,
accented and percent-encoded correctly. The address bar also stops broadcasting what
someone called their workspaces.

Both coordinates are 1-based, and both are optional: `/?y=2` is "that workspace,
wherever I left it", and a bare `/?x=3` is the third screen of whatever workspace is
showing — which is what a link between screens of one workspace should say. They are
resolved **y before x**, because a screen position only means anything relative to
the workspace holding it.

The trade is that a coordinate follows the *grid*, not the thing: reorder the rail
and an old link lands on whatever moved into that slot. Names had the opposite
failure — a rename broke the link and it resolved to nothing — and for what these
links actually serve (your own layout, on your other device, minutes or days later)
landing on the right slot is the better bet.

The name form is still **read**, because links live in year-old chat threads:
`?w=`/`?screen=` resolve exactly as they did, lose to `?x=`/`?y=` when a link somehow
carries both, and are rewritten into the coordinate on the first write — the same
treatment the legacy `?panel=` pair gets, and for the same reason.

### Intents

A second, smaller class of key names something to **do** rather than somewhere to
be. They are acted on once and then stripped from the URL, so a reload doesn't
re-fire them and a copied link carries a place rather than an instruction.

| Key | Does |
| --- | --- |
| `widget` | focuses + highlights one box (by title or id) on the screen `?x=` selected; given the **id** of one of your widgets that is on no screen yet, places it on the current screen first |
| `tag` | opens the Community feed filtered to a hashtag |
| `signup` / `signin` | opens the auth modal, if signed out |

`?signup` used to be its own plugin rewriting the same query string on the same
route; folding it in means there is one writer, not two racing.

There is deliberately **no `?fullscreen`**. Browser fullscreen can only be entered
from a user gesture, so a link promising it would silently do nothing — the honest
version is an app-level presentation mode, which doesn't exist yet.

`?widget=` stays a **name** — there is no stable position to count boxes by, since
the canvas is a free grid rather than a strip. Names go in readable (`?widget=BTC
Chart`) and are matched by slug, so capitalisation, punctuation and accents don't
break a link, and a name wins over a position so a box literally called "2" is still
reachable. The legacy `?w=`/`?screen=` values resolve through the same matcher.

### Placing a widget that is on no screen

A widget record can exist with no box anywhere — most visibly one just accepted
from a private share (`/ws/<id>`, below), which the server files straight into the
account's `widget` docs. `?widget=<id>` then does more than focus: when the id is on
no screen, `placeOwnWidget` (useDashboards) adds a box **for that record** — not a
copy — to the current screen and focuses it; when it is on another screen, that
screen is shown instead. Only an id does this (a uuid); a title that matches
nothing stays a stale link, never an instruction to create something.

It waits for the same things the orphan sweep waits for — a complete cloud
hydration, no gesture in flight, and a freshly re-read layout row — because a box
pushed into a stale tree is either overwritten by the adopted row or lands next to
a copy of the screen that already holds it. It retries while the record replicates
and gives up with the rest of the link after the 15s grace window.

## Private widget shares: `/ws/<id>`

Not a query key but its own page, like `/p/<id>` and `/r/<id>`: a widget sent
privately to one person (0156 `widget_direct_shares`). The mobile app's "Send
privately" snapshots the widget server-side and messages the recipient
`<title>\n<origin>/ws/<share-id>`; both clients draw that message as a card.

| Who opens it | Sees |
| --- | --- |
| signed out | a sign-in prompt; the page loads the share once a session appears |
| the recipient | sender, title, **Run** (the snapshot, inline — nothing is added), the code folded away, and **Add to my widgets** (`accept_widget_share`) — then `/?widget=<new id>` on the canvas; once added, **Open in my widgets** reopens the same copy |
| the sender | the same card, "Sent to …", and **Run**: their own widget at `/?widget=<source id>` while it exists, the snapshot inline otherwise |
| anyone else | "not available" — identical to a share that was taken back, because RLS cannot tell them apart |

Neither party sees the sender's prompt: since `0158` a share does not carry it, and the
clients do not select the column. The mobile app runs a snapshot at `/embed/ws/<share-id>`
(Bearer, sender or recipient only).

The page is client-only (`routeRules`), `noindex` (meta and `X-Robots-Tag`),
disallowed in `robots.txt`, absent from the sitemap, and claimed by the iOS app
through `apple-app-site-association` (`/ws/*`) and by Android through its
`/ws/` App Link. The hand-off to the canvas is a full page load: this engine binds
when the app boots on `/`, not on a client-side hop from another route.

## Installing a widget as an app: `/widget-install` and `/widget-app/<id>/`

Also pages, not query keys. Full flow: [widget-install.md](./widget-install.md).

| URL | Opened by | Does |
| --- | --- | --- |
| `/widget-install#widget=<id>` | nexow-mobile's "Add to Home screen", in the browser | On the dashboard host: hands a session this browser has there to the apps host with a one-time link, or moves there to sign in. On the apps host: registers the widget's own service worker, then opens its install page. `?widget=<id>` still works, for older links |
| `/widget-app/<id>/?install=1` | the dashboard's install sheet, and the entry above | The install page on `apps.nexow.ai`: the widget running behind an install card. A `#t=<ticket>` fragment signs this browser in once |
| `/widget-app/<id>/` | the installed app | The widget, full screen |

The id rides in the fragment because workbox matches navigations on path + query: a query
string would let an older dashboard service worker serve its cached shell. That's also why
`/widget-install` is in `navigateFallbackDenylist`. Both paths live on the apps host
(`apps.`, `apps-dev.`, `apps-stg.`). The dashboard host redirects `/widget-app/*` there, and
`/widget-install` moves itself after the handoff above. These
paths are deliberately outside the `/w/` and `/ws/` App Links, so they open in the browser
rather than in the mobile app.

## How it works

`app/deeplink/params.ts` is the contract: pure, no Vue, no router, no app state —
which is what makes it testable without mounting the app.
`app/composables/ui-chrome/useDeepLinks.ts` is the wiring: one registry of surfaces,
each described by three functions (is it open, what sub-view is showing, how to put
it there), driving the query string in both directions.

Two rules keep it from fighting the rest of the app:

**The URL wins once.** A link is applied exactly once, at boot, before the writer
starts. After that, app state is the source of truth and the URL follows it —
otherwise closing a panel would be undone by the link that opened it. Browser
back/forward is the one case where the URL becomes authoritative again.

**It only touches its own keys.** An OAuth `code`, a Stripe `billing`/`session_id`
return, a campaign tag: all survive, because `writeDeepLink()` merges rather than
replaces. Three deliberate exceptions: the legacy `?panel=` and `?w=`/`?screen=`
pairs are rewritten into their current form so the same place is never encoded
twice, and intents are stripped once acted on.

### Waiting for the layout

`/?x=1&y=2` arrives before the workspaces do — in cloud mode they are several round
trips away. The link is held (and re-applied as the list changes) until the place it
names exists, rather than being dropped on the default one. The wait is bounded at
15s: a link to a deleted workspace, or one belonging to another account, must not pin
the reader open and block the URL writer for the rest of the session.

### Where it runs

The dashboard route only. The public pages (`/community`, `/p/<id>`, `/<username>`)
have their own URLs and must never have panel state written into them. Binding
happens on `app:mounted` rather than at plugin time: the engine reads the workspace
list, and touching that store before boot would mint it from localStorage ahead of
the account-restore plugins that decide *whose* workspaces those are.

### Turning the mirror off

Settings → General → "Address bar" (`urlSync` in `useUrlBehavior`, default on) lets
the user keep the address bar clean. Off, the writer pushes `stripDeepLink(query)` —
the current query scrubbed of every key the contract owns, foreign keys untouched —
instead of the mirror. Incoming links still **apply** either way; the setting only
governs what the address bar shows afterwards. Because with the mirror off nothing
else re-runs the writer once a link has been applied, the scrub also runs explicitly
when the boot application settles and after a back/forward move. CommunityPanel's
`view`/`post` writer honours the same switch.

One key is exempt from the scrub: `?collab=`. Every other key names state the app
can re-derive, but a live session id is the guest's only address for that session —
scrubbing it would drop them out on the next refresh. The preference itself
replicates as a settings doc (`nexow-url-sync`), so it follows the account across
devices like the other Settings → General toggles.

### Community's split

Community is a registered surface like the rest, but its sub-state is richer than one
value (tab + feed view + focused post). The engine owns the `community` key and the
tab; `CommunityPanel` keeps writing `view` and `post`, which only mean anything while
the feed is showing, and publishes its tab through `communityUrlTab`. One writer per
key, always.

## Surfacing links

The address bar is always correct, but that only helps people who notice it. Four
menu items make it discoverable:

- a workspace square's right-click menu → **Copy link** (`/?y=…`)
- a screen tab's right-click menu → **Copy link** (`/?x=…&y=…`)
- a widget's right-click menu → **Copy link** (`/?x=…&y=…&widget=…`)
- a listing page's header → **Copy link** (`/?market=…`)

`useCanvasLink()` builds those from the positions it is handed rather than reading
the address bar, so copying from the workspace rail gives you a link to *that*
workspace even when you are looking at a different one.

## Adding a panel

Add its id to `PANEL_KEYS` and a `Surface` entry to the registry in `useDeepLinks`.
`test/utils/deeplinkCoverage.test.ts` compares the catalogues directly, so a panel
added to the strip without a key fails there rather than shipping as a surface
nobody can link to.

## Files

| Concern | File |
| --- | --- |
| The contract (pure) | `app/deeplink/params.ts` |
| The sync engine | `app/composables/ui-chrome/useDeepLinks.ts` |
| Where and when it binds | `app/plugins/deeplink.client.ts` |
| Copy-link for workspaces / screens / widgets | `app/composables/ui-chrome/useCanvasLink.ts` |
| The listing page a `?market=` link opens | `app/components/marketplace/AssetPage.vue` |
| The private share page (`/ws/<id>`) | `app/pages/ws/[id].vue`, `app/composables/share/useWidgetDirectShare.ts` |
| Tests | `test/utils/deeplinkParams.test.ts`, `test/utils/deeplinkCoverage.test.ts` |
