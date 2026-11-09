# Install a widget as its own app

Any widget you own can be installed on a phone, tablet or computer as a separate app, with
its own name, colour and icon. Opening it shows that widget full screen and nothing else.
It starts from the last version on the device, then refreshes in the background.

Who can install: the widget's owner, for widgets on their canvas, saved in the Library, or
copied from the marketplace. There are no anonymous installs.

## Hosts

Installed widgets run on a sibling host, not on the dashboard's:

| Dashboard | Installed widgets |
|---|---|
| `x.nexow.ai` | `apps.nexow.ai` |
| `x-dev.nexow.ai` | `apps-dev.nexow.ai` |
| `x-stg.nexow.ai` | `apps-stg.nexow.ai` |
| `x.localhost:<port>` | `apps.localhost:<port>` |

Why a separate host: Chrome doesn't offer to install an app whose scope sits inside an
installed app's scope, and Nexow's scope is `/`. Anyone with Nexow installed would get no
install button.

What each host serves:

- **Dashboard host:** sends `/widget-app/*` to the apps host
  (`server/middleware/3.widgetAppHost.ts`, rules in `app/widgets/pwa/origin.ts`).
  `/widget-install` stays here first, so its page can hand a session over (below).
- **Apps host:** serves only `/widget-app/*`, `/widget-install`, `/api/*`, `/_nuxt/*` and
  `/<user>/api|apps/*`. Everything else goes back to the dashboard host.
- **Before the Worker:** static assets are served first, so `/` and `/sw.js` never reach
  the middleware. The first inline script of `app/spa-loading-template.html` redirects
  those and refuses to register the dashboard's root service worker on the apps host.

Cookies are per host. A session on `x.nexow.ai` doesn't exist on `apps.nexow.ai`, which is
what the sign-in links below are for.

## Entry points

- **Inside Nexow:** "Install as app" in the widget menu, the header overflow, the Library
  (On canvas, Saved, Apps) and a marketplace copy you own. It opens the install sheet
  (`app/components/widgets/install/Sheet.vue`): live preview, icon studio, name, accent,
  and "Install on another device" with a QR code.
- **From nexow-mobile:** the app opens the browser at
  `https://x.nexow.ai/widget-install#widget=<id>`. The id is in the fragment because
  workbox matches navigations on path + query: a query string would let an older
  dashboard service worker serve its cached shell. `?widget=<id>` is still read, for older
  links. The dashboard's worker sends `/widget-install` to the network
  (`navigateFallbackDenylist`).

  The page on the dashboard host (`app/widgets/pwa/installEntry.ts`) then checks whether
  this browser is already signed in there:
  - **Signed in:** it mints a `same-device` sign-in link and leaves for the install page
    with it, so nobody signs in twice. The confirm screen below still asks once per
    browser.
  - **Signed out, or no link:** if the server won't mint one (the widget belongs to
    another account, a second factor is still owed, the phone is offline), it leaves for
    `/widget-install` on the apps host, keeping the fragment and the cookie answer. The
    user signs in there.

  Only the page can do this, because the fragment never reaches the server.

Both end on `/widget-app/<id>/?install=1` on the apps host.

## What happens on each device

`app/widgets/pwa/strategy.ts` holds the whole table:

| Where the install starts | What the page does |
|---|---|
| Chrome, Edge or Samsung Internet on a computer | Opens a popup. The browser's own install prompt lights up the Install button |
| Chrome, Edge or Samsung Internet on Android | Same, in a new tab |
| Installed Nexow on a computer | Opens a real browser tab, then as above |
| Installed Nexow on Android | Opens Chrome through an `intent://` link, with copy link and QR as fallbacks |
| Safari on iPhone or iPad | Share → Add to Home Screen steps. Safari 26 moved Share behind `•••`, and the steps say so |
| Chrome on iPhone | The same steps, starting from Share in Chrome's address bar |
| Other iPhone browsers (Firefox, Edge…) | Their own Share menu, with "open in Safari or Chrome" if the option is missing |
| A browser other than Safari on iOS before 16.4 | "Open in Safari": only Safari could add to the Home Screen then |
| Installed Nexow on iOS, or an in-app browser (TikTok, Instagram…) | "Open in your browser", with copy link and QR |
| Safari on a Mac | File → Add to Dock steps |
| Firefox on Android | Browser-menu steps |
| Firefox on a computer | Says to use Chrome or Edge, and offers the QR for a phone |

Chrome holds its prompt back until the page has some engagement (a click and roughly 30
seconds of viewing). The widget runs behind the install card meanwhile. Browser-menu
steps appear after a few seconds as a backup.

## Sign-in links (tickets)

The apps host has no session at first, and an iPhone Home Screen app doesn't share Safari's
storage either. A one-time ticket carries the sign-in across:

1. A signed-in page asks for one: `POST /api/widget-app/tickets` with
   `{ widgetId, kind }`. Cookie or `Bearer`, so the mobile app can adopt it later.
2. The new context reads the ticket from the URL fragment and clears it. `POST
   /api/widget-app/tickets/peek` returns the icon, name and masked email without using the
   ticket up.
3. `POST /api/widget-app/tickets/redeem` claims it with one conditional update and returns
   a magic-link token. The page calls Supabase's `verifyOtp`, which writes ordinary
   host-only cookies.

| Kind | Lifetime | Used for |
|---|---|---|
| `same-device` | 2 minutes | The popup or tab the sheet just opened |
| `other-device` | 5 minutes | The QR code |
| `launch` | 30 minutes, re-minted while the page is open | iOS: goes in the manifest's `start_url`, so the first Home Screen launch is signed in |

The rules (`server/utils/widgetAppTickets.ts`, migration `0187_widget_app_tickets.sql`):

- **Storage:** 256-bit tickets, stored as sha256 only, single use. The table is service
  role only: RLS with no policies.
- **Minting:** needs a live session. `requestLiveUserId` asks the auth server, because a
  JWT stays valid for an hour after sign-out. An aal1 session on an account with a second
  factor gets a 403.
- **Sign-out:** each ticket remembers the session that made it, and redeem refuses it once
  that session is gone (`widget_app_session_alive`). Signing out everywhere or changing
  the password ends the links too.
- **Owner rules:** the owner's IP and country rules are checked at redeem. A failed
  redeem releases the claim, so a network error doesn't burn the link.
- **When the page asks first:** `kind` is chosen by whoever minted the link, so it never
  decides whether to ask. Redeeming without asking happens only for the same account as
  last time on this browser, or on the first launch of an installed app with empty
  storage. Otherwise the page asks "Continue as a\*\*\*@…". Without that, someone could
  send a link that signs your browser into their account.
- **Same browser, same device:** links for the same browser carry its device key, so
  installing on your own browser isn't announced as a new device. Real other devices
  don't carry it, and the device ledger announces them as usual.
- **Limits:** 20 requests a minute and 2 KB bodies on every `/api/widget-app/*` POST
  (`requestGuards.ts`, scope `widgetAppTicket`).

Sessions start at aal1, so an account with a second factor is asked for its code after
redeeming, as anywhere else.

## Name, colour and icons

The identity lives in the widget's head as `pwa` (`app/widgets/pwa/identity.ts`):
`name`, `shortName`, `accent`, `icons { any192, any512, maskable512, apple180 }`, `source`,
`installedAt`, `updatedAt`.

- **Drawn in the browser:** icons are drawn with canvas (`iconRender.ts`), because the
  Worker has no image library. They're uploaded to `profile-posts/<uid>/widget-icons/`,
  the same folder the mobile app uses. Maskable icons keep the picture inside the safe
  zone, and the Apple icon is opaque.
- **The phone matches:** a new icon also becomes `head.icon`, so the phone and the Library
  show the same picture.
- **No icons yet:** a widget that reaches the apps host with no icons (from the mobile
  app, say) gets them drawn on the install page before the install button is offered. The
  picture comes from the icon chosen on the phone, else the widget's last still (what the
  mobile grid shows), else a symbol on a colour.
- **Changed on the phone:** if `pwa.source` no longer matches `head.icon`, the next install
  page draws the set again.

### Manifest

`/widget-app/<id>/manifest.webmanifest?u=<user>&sig=<hmac>` is signed rather than
cookie-bound. Browsers fetch manifests on their own schedule, and an iOS Home Screen app
has no Safari cookies.

- **The key:** derived from `NUXT_SECRETS_KEY` for this purpose only. Without the secret,
  the widget still runs but can't be installed.
- **What it grants:** one head-only read of that widget's name and icon.
- **Stable identity:** `id` and `scope` are `/widget-app/<id>/`, so renames and versions
  never make a second app.
- **Icon entries:** typed PNGs at 192 and 512, plus maskable. Before icons exist, it lists
  the phone's icon or the signed icon route first, then Nexow's PNGs.
- **Updates:** served `no-cache`, so a new name or icon reaches Chrome's update check.
  iOS needs a reinstall to pick up a new icon, and the sheet says so.

### Icon route

`GET /widget-app/<id>/icon` returns the Home Screen icon. It tries, in order:

1. The drawn `pwa.icons.any512`.
2. The icon chosen on the phone.
3. The last still, from the `thumbnail` doc: JPEG, PNG or WebP only, at most about 1.1 MB.
4. A redirect to `/apple-touch-icon.png`.

It accepts the session cookie, or the same `u` + `sig` as the manifest. It reads only the
head, never version code.

## Launch

- **First frame:** the widget's icon on its accent colour, painted by the inline script
  from what the last launch saved. No Nexow splash.
- **Mounting:** no full account boot. An `order: -50` plugin seeds the last known session,
  so mounting doesn't wait on a token refresh. An expired cookie is restored from the
  sealed token.
- **Instant start:** the last payload comes from an IndexedDB store keyed by account
  (`payloadCache.ts`), which sign-out and an account switch wipe. The server copy then
  replaces it.
- **Stale writes:** writes are held until that refresh lands (`writeGate`), so a cached
  state can't overwrite newer edits. If anything drifted, the widget remounts with fresh
  data.
- **Splash:** stays up until the runtime reports `revealed`, at most 8 seconds.
- **Foreground:** a head-only version check, at most once a minute.
- **Offline:** a pill says changes won't be saved.
- **Service worker:** `/widget-app/<id>/sw.js` caches only the page shell and `/_nuxt/*`.
  No API responses and no widget data.
- **Preview lineage:** a preview's injected lineage is an unverified claim, so it can't
  reach `ctx.usage` or `ctx.api.self` (`lineageOwned`).

## Lifecycle

- The Library's **Apps** tab lists installed widgets, with edit, install on another device,
  add to canvas and remove.
- Closing a canvas widget keeps its record when it has `pwa`, so its app keeps working.
  The orphan sweeps spare those records too.
- A removed app opens to a screen that says so and suggests deleting the icon. The icon on
  the device can't be deleted from here.

## Contract nexow-mobile relies on

Don't rename these or change their shapes:

- `GET /widget-install#widget=<id>` (and `?widget=<id>`)
- `GET /widget-app/<id>/`, `/widget-app/<id>/manifest.webmanifest`, `/widget-app/<id>/icon`
- `head.icon` and the `profile-posts/<uid>/widget-icons/` folder

## Not covered

- **App Lock:** doesn't apply on the apps host. The sheet says so when it's on.
- **Privacy mode:** those widgets live only on their device, and the sheet explains why it
  can't install them.
- **Widgets on a shared screen:** the option is hidden, because the widget lives in
  someone else's account.
- **Not built yet:** widgets without a build show "Build it first".
- **Signing out on `x.*`:** can't clear the apps host's on-device copy, because storage is
  per host. Signing out inside the app does.

## Unconfirmed until tested on real devices

- Whether iOS keeps the query string of `start_url`. If it drops it, the app still works
  but opens on sign-in.
- Whether Chrome's engagement wait counts per origin, so only the first install waits.
- Whether the `intent://` hand-off works from inside an installed Nexow on Android.
- Whether GoTrue removes the `auth.sessions` row on a password change.

## Going live

1. Migration `0187_widget_app_tickets.sql` on the shared database.
2. `NUXT_SECRETS_KEY` on each Worker. It's already required: see
   [deployment-secrets.md](./deployment-secrets.md).
3. Supabase auth redirect allowlist: `https://apps.nexow.ai/**`,
   `https://apps-dev.nexow.ai/**`, `https://apps-stg.nexow.ai/**`.
4. The `apps*` custom domains in `wrangler.jsonc`, which the deploy creates. A custom
   domain that fails to create fails the whole Worker deploy.

## Files

| Area | Files |
|---|---|
| Hosts | `app/widgets/pwa/origin.ts`, `server/middleware/3.widgetAppHost.ts`, `app/spa-loading-template.html`, `wrangler.jsonc` |
| Identity and icons | `app/widgets/pwa/{identity,iconRender,glyphs,contract}.ts`, `server/api/widget-app/[id]/identity.post.ts` |
| Manifest, icon, worker | `server/utils/widgetApp.ts`, `server/routes/widget-app/[id]/{manifest.webmanifest,icon,sw.js}.get.ts` |
| Tickets | `server/utils/widgetAppTickets.ts`, `server/api/widget-app/tickets/*`, `supabase/migrations/0187_widget_app_tickets.sql` |
| Launch | `app/pages/widget-app/[id]/index.vue`, `app/composables/widgets/useWidgetAppLaunch.ts`, `app/widgets/pwa/payloadCache.ts`, `app/plugins/00.widget-app-session.client.ts` |
| Install UX | `app/widgets/pwa/{strategy,installEntry}.ts`, `app/composables/widgets/{useWidgetInstall,useWidgetAppInstallPrompt}.ts`, `app/components/widgets/install/*`, `app/pages/widget-install.vue` |
| Lifecycle | `app/components/library/LibraryAppsTab.vue`, `app/composables/library/useWidgetLibrary.ts` |
| Tests | `test/widgets/widgetPwa*.test.ts`, `test/server/{widgetApp,widgetAppTickets}.test.ts`, `test/components/widgets/WidgetAppPage.test.ts`, `test/composables/widgetAppSweeps.test.ts` |
