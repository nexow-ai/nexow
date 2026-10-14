# Native device capabilities

Nexow ships as a PWA, and this is the layer that reaches the device underneath it:
notifications that arrive when the app is closed, the camera, the microphone, the
vibration motor, the file system, NFC, the screen's wake lock.

The organising problem is that support is wildly uneven. The same account on an
iPhone, an Android phone and a laptop gets three different feature sets, and the
differences are not intuitive — iOS Safari has push notifications and icon badging
but no vibration, no NFC and no contact picker; desktop Chromium has real file
pickers but no motion sensors; Chrome on Android has almost everything except the
file pickers and the icon badge. A feature written against "the browser" is a
feature that silently doesn't work for a third of users.

So every native feature here goes through one registry, and the UI is built to
tell the truth about what the current browser can do.

---

## The shape

```
app/native/capabilities.ts          the registry: one row per capability, one probe each
app/native/haptics.ts               dependency-free vibration core (no Nuxt import)
app/native/pushContract.ts          the payload contract shared by server and service worker
app/native/dom.d.ts                 ambient types for the APIs lib.dom doesn't have

app/composables/native/             one composable per capability
app/components/native/              VoiceButton, ScanModal, CapabilityList
app/components/settings/SettingsDevice.vue   Settings → "This device"
app/plugins/native.client.ts        the ambient managers (wake lock, badge, network, shake)
app/plugins/native-launch.client.ts "Open with Nexow" file handling
app/plugins/sw-open.client.ts       notification tap → open in place (no reload)
app/native/openRequest.ts           the worker→page "open this URL" contract + planner

server/utils/webPush.ts             VAPID signing + RFC 8291 payload encryption
server/utils/pushSender.ts          fan-out, topic filtering, endpoint reaping
server/api/push/*                   subscribe / unsubscribe / test / key
public/sw-push.js                   service-worker push + notificationclick handlers
```

### The registry is the single source of truth

`NATIVE_CAPABILITIES` in `app/native/capabilities.ts` holds one row per capability:
an id, a display group, an icon, an optional Permissions API name, and a `detect()`
probe. Nothing else in the app probes `navigator` directly.

Three reasons:

1. **The Device tab renders this list.** Settings → "This device" shows every
   capability with its live status, so the user can see that their browser has no
   vibration motor rather than wondering why there's no switch for it.
2. **Probes must never throw.** A cross-origin iframe or a hardened browser can
   throw on a plain property read. One unguarded probe would take out the whole
   settings panel, so `probe()` wraps every read once, centrally.
3. **Server-side rendering.** Detection returns `false` for everything on the
   server, which is the correct answer for a machine with no device.

Adding a capability means adding a row **and** a real feature behind it. A row with
nothing behind it renders in the Device tab as a promise the app doesn't keep.

### `supported` is not `permitted`

`useNativeCapabilities()` exposes both, separately:

- `isSupported('camera')` — the API exists in this browser
- `permission('camera')` — what the Permissions API says right now
- `isUsable('camera')` — supported and not explicitly denied
- `unavailableReason('push')` — `'none' | 'install' | 'denied' | 'unsupported'`

`'install'` is the interesting one. On iOS, push and badging exist **only** in a
home-screen install, so "unsupported" there is a *fixable* state and the UI says
"install Nexow first" instead of "your browser can't".

### Permission prompts are always buttons

Nothing in `native.client.ts` triggers a permission dialog. Push subscription,
motion access on iOS, and idle detection are all behind explicit controls in the
Device tab, because a permission prompt the user didn't ask for is one they deny —
permanently, for the origin.

This also satisfies a hard platform rule: iOS requires `Notification.requestPermission()`
and `DeviceMotionEvent.requestPermission()` to be called from a user gesture. The
switch *is* the gesture, which is why the request happens inside the click handler
rather than in a watcher downstream of it.

---

## Web Push

The half that matters most: before this, every alert in the app (bot signals, DMs,
community activity) only arrived while a tab was open. A bot watching a market at
3am was worth very little under that rule.

### Setup

Push is **optional**. With no VAPID keys configured, every route and sweep degrades
to "no push" — never to an error. Most dev machines run in exactly that state.

```bash
bun run push:keys
```

Set the printed values in the environment (local `.env`) or as Workers secrets:

```bash
wrangler secret put VAPID_PUBLIC_KEY
wrangler secret put VAPID_PRIVATE_KEY
wrangler secret put VAPID_SUBJECT      # mailto: or https: contact
```

> **Rotation is destructive.** The public key is what browsers subscribe *with*
> (`applicationServerKey`), and a push service refuses a message signed by a
> different key than the subscription was created with. Changing the pair
> invalidates every stored subscription and every device must re-subscribe.

The public key is served by `GET /api/push/key` rather than public runtimeConfig,
because `ssr: false` inlines public config at **build** time — a key set as a
Workers runtime secret would reach the bundle as an empty string, and every
subscribe call would fail with an opaque `InvalidStateError`.

### Why the crypto is hand-rolled

The `web-push` npm package is built on Node's `crypto` (`createECDH`, `createSign`),
which does not exist on Cloudflare Workers. Every primitive the spec needs — ECDH
P-256, HKDF-via-HMAC, AES-128-GCM, ECDSA signing — is in WebCrypto and behaves
identically on Workers, Node and Vitest, so what's left to write is the encoding.
Same call already made for the Rithmic protobuf codec and Kalshi's RSA-PSS signing.

Two independent mechanisms, easy to confuse:

| | Protects against | Mechanism |
|---|---|---|
| **VAPID** (RFC 8292) | the push service not knowing who is sending | ES256 JWT in `Authorization` |
| **aes128gcm** (RFC 8291) | the push service reading the payload | ECDH to the browser's `p256dh` + `auth` |

`test/server/webPush.test.ts` decrypts what `encryptPushPayload` produces using
the same steps a service worker would. That round trip is the test that matters:
an off-by-one in the header layout or a wrong HKDF info string produces a body the
push service happily relays and the browser silently discards.

### Subscriptions belong to browsers, not accounts

`user_push_subscriptions.endpoint` is globally unique. A push subscription belongs
to a *service-worker registration* — one per browser profile per origin — so two
accounts signed in on the same browser share one endpoint. Subscribing re-owns the
row: whoever subscribed last is who its notifications are for. Making it unique
per user instead would leave the previous account's row live and send them someone
else's alerts.

### Reaping

Push services answer 404/410 for endpoints the browser has discarded (uninstall,
cleared site data). Those rows are deleted on sight. Anything else that keeps
failing is retired after `MAX_PUSH_FAILURES` (8) — generous, because a phone that
is off for a week produces timeouts, not a dead endpoint. Without this the table
only grows and every bot run gets slower.

### Lock-screen redaction

Payloads are end-to-end encrypted to the browser, so the push service can't read
them — but the notification still lands on a **lock screen**, readable by anyone
holding the phone. `buildPushPayload` clamps hard (80 chars title, 240 body),
strips control characters, and never lets a bot's arbitrary payload decide how much
appears there. Bot summaries are deliberately shallow: topic plus up to three
scalar fields, with `(+N more)` for the rest.

### The service worker

`@vite-pwa/nuxt` runs the `generateSW` strategy — workbox writes `sw.js` and there
is no source file of ours to add listeners to. Switching to `injectManifest` would
mean hand-owning every caching rule in `nuxt.config` (the navigateFallback denylist,
the CCXT chunk carve-out, the precache size cap). `workbox.importScripts` is the
seam built for this: keep the generated worker, bolt on `public/sw-push.js`.

That file handles three events. The third one matters more than it looks:
`pushsubscriptionchange` fires when the push service rotates a subscription on its
own, and leaving it unhandled is the classic "push stopped working after a few
weeks" bug.

**Tapping a notification never reloads the app.** `notificationclick` used to call
`client.navigate(url)` on the open window — a new document load: the splash, a 25 s+
cold boot, every widget sandbox rebuilt — and it fired on nearly every click, because a
live dashboard's address bar carries `?x=…&y=…` (useDeepLinks) and so is never equal to
the payload URL. Now the worker focuses the dashboard window (preferring `/` over a
public page that was touched last) and posts `{ type: 'nexow:open', url }` with a reply
port. `app/plugins/sw-open.client.ts` answers on the port and opens the target **in
place** — a query on the dashboard through the deep-link engine, another page by
client-side navigation (`app/native/openRequest.ts` decides which, and refuses other
origins). Only a page that never answers within 2.5 s — an older build in a tab left
open across a deploy — gets the legacy `navigate()`. The message type and reply shape
are re-stated in `sw-push.js` (it cannot import); `test/native/swPush.test.ts` executes
the real file against a fake worker global, which also guards its load-time safety:
the file is `importScripts`-ed into the generated worker, and a throw at load kills push,
offline and updates with it.

---

## Feature notes

**Haptics.** Split into `app/native/haptics.ts` (no Nuxt dependency) and
`useHaptics` (the preference). `useLongPress` imports only from `vue` so it can be
tested without booting the Nuxt environment, and reaching for `useState` there
would end that — so the mute flag is module-level and the composable keeps it in
sync. Named patterns, not raw millisecond arrays, so a "success" feels the same
everywhere.

**Wake lock.** The spec has the browser drop the sentinel whenever the document is
hidden. Re-acquiring on `visibilitychange` is mandatory, not defensive — without
it the lock dies the first time the user checks a message.

**Badging.** The count is the union of everything already shown as an unread dot
inside the app (bot/agent alerts, community notifications, DMs), so the icon can
never disagree with the dock. One source, three renderers.

**Camera.** Two paths, deliberately. Attaching a photo uses
`<input type="file" capture>` — it hands the whole interaction to the OS camera
app, works identically on iOS and Android, and gives the user shutter, flash and
focus controls they already know. `useCamera` (getUserMedia) is for when the app
must stay in the loop, which is scanning.

**Screen recording.** The toolbar's camera button records video as well as taking
stills, optionally compositing the webcam in as a rounded bubble. Four decisions in
`useScreenRecorder` are load-bearing and easy to undo by accident:

- The screen is requested **first**, before the microphone and camera.
  `getDisplayMedia` needs transient user activation, and awaiting a permission
  prompt burns it — the call then fails with `InvalidStateError`. Asking in this
  order also means a cancelled picker never leaves a camera light on.
- Whole screens are removed from the picker with **`monitorTypeSurfaces: 'exclude'`**,
  not `preferCurrentTab`. The latter only makes the current tab prominent; Screens
  stay selectable on most Chrome versions, and "Entire Screen at native
  resolution" is exactly what OOM-killed Chrome the last time this app used
  `getDisplayMedia`. Firefox and Safari ignore both hints, so a whole-screen
  surface there drops to a 720p encode.
- Every recording goes through a canvas, even with no camera bubble. A tab
  capture's resolution follows the viewport, so one window resize mid-take
  renegotiates the track, and recorded files containing a resolution change are
  broken across players. The canvas is sized once and letterboxes anything that
  changes shape underneath it.
- Frames are pushed with `captureStream(0)` + `requestFrame()`, clocked from a
  **Worker**. `requestAnimationFrame` is throttled to ~1 Hz in a hidden tab while
  the `AudioContext` is not — the failure that produces is a frozen picture with
  ten minutes of narration over it.

Where Region Capture exists (Chromium desktop) the track is cropped to the
`[data-nexow-dashboard-canvas]` element, which both matches the framing of a
screenshot and keeps the recording HUD out of the file. `getDisplayMedia` does not
exist on iOS or Android at all, so the `displayCapture` row is the honest answer on
mobile and the popover offers only the still.

Recording holds a wake lock through `useWakeLock().requestHold()` rather than
`acquire()`. The plain call would be dropped on the first tab switch and never
re-armed, because the visibility handler only re-acquires for the user's own
`keepAwake` preference; the refcounted hold is what survives.

**Scanning.** `BarcodeDetector` is Chromium-only and there is no polyfill worth
shipping (the credible ones are a ~200 KB WASM ZXing build). Scanned codes that
point outside the origin are **shown, never followed** — a QR code is untrusted
input the user pointed a camera at.

**Voice input.** The highest-value native feature on a phone: "show me BTC funding
rates against open interest for the last week" is miserable to type and exactly what
the composers want. Interim results are surfaced separately from final ones so the
textarea doesn't flicker as the engine revises its guess.

**File pickers.** Pure progressive enhancement. Without: every export lands in
`~/Downloads` as `nexow-backup-2026-07-29 (3).json`. With: a real Save dialog, a
remembered folder, and overwriting last week's backup in place. A cancelled dialog
is an outcome, not a failure — it must never fall through to a surprise download.

**Contacts.** The spec gives no way to *read* contacts, only to show an OS picker
and receive what the user personally selected. Nothing is uploaded: the picked
address is composed into a `mailto:`/`sms:` link and handed to the OS.

**Shake to report.** The moment you want to report a bug is the moment the UI is
misbehaving, which is exactly when finding the menu is hardest. Opt-in, because
iOS gates motion behind a permission that can only be requested from a gesture.

---

## Manifest surface

Beyond the icons and the existing share target:

- **`shortcuts`** — long-press the installed icon for Copilot / Bots / Library /
  Community. Each is a plain deep link the existing query-param router already
  understands, so there is no separate entry path to keep working.
- **`file_handlers`** — "Open with Nexow" for `.json`. Consumed by
  `native-launch.client.ts`, which sniffs whether it's a backup or a theme and
  routes it to the right importer. The launch queue fires **once, early, and only
  if a consumer is set**, which is why it lives in a plugin rather than a component.
- **`protocol_handlers`** — `web+nexow://?bots` opens the installed app on the
  right surface from anywhere on the machine.
- **`launch_handler: navigate-existing`** — reuse the open window instead of
  stacking a copy on every shortcut, share or file launch.

---

## Support matrix

What actually works where, as of the current implementation:

| Capability | iOS Safari | Android Chrome | Desktop Chromium | Firefox |
|---|---|---|---|---|
| Push notifications | installed only | ✅ | ✅ | ✅ |
| Icon badge | installed only | ❌ | ✅ | ❌ |
| Vibration | ❌ | ✅ | ✅ | ✅ |
| Wake lock | ✅ | ✅ | ✅ | ✅ |
| Camera / microphone | ✅ | ✅ | ✅ | ✅ |
| Screen recording | ❌ | ❌ | ✅ | ✅ (no crop/tab audio) |
| Voice dictation | ✅ | ✅ | ✅ | ❌ |
| QR scanning | ❌ | ✅ | ✅ (macOS) | ❌ |
| Save/open file pickers | ❌ | ❌ | ✅ | ❌ |
| Share sheet | ✅ | ✅ | ✅ | partial |
| Share target (receive) | ❌ | ✅ | ✅ | ❌ |
| Motion sensors | ✅ (permission) | ✅ | ❌ | ✅ |
| NFC | ❌ | ✅ | ❌ | ❌ |
| Contact picker | ❌ | ✅ | ❌ | ❌ |
| Orientation lock | installed only | ✅ | ✅ | partial |
| Idle detection | ❌ | ✅ | ✅ | ❌ |
| Background sync | ❌ | ✅ | ✅ | ❌ |

The ceiling is iOS: camera, microphone, GPS, push (installed only), passkeys, wake
lock, badge, share-out and storage are the cross-platform set. Everything
hardware-adjacent (NFC, contacts, idle) and everything background is
Chromium-only, and is treated as progressive enhancement throughout — never as a
load-bearing feature.
