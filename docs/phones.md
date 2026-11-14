# Phones — a cloud Android device on the canvas

A **Phone widget** is an ordinary widget whose whole code is one `ctx.embed.phone({ id })`
call. The host draws a handset in the box and streams a real **Genymotion SaaS** Android
device into it. A phone may also carry a real **Twilio** number (US/CA today, more countries as
their paperwork is approved): texts to that number land in the device's own Messages app and
in the widget's inbox. Device time is metered by the minute from the prepaid credit ledger; a
number rents monthly. The device's disk — apps, accounts, settings, files — persists across
power-offs until the phone is deleted.

## Shape at a glance

| Piece | Where |
|---|---|
| Plan gate, caps, terms version | `app/billing/phoneTiers.ts` (Sponsor only: 3 phones, 1 on) |
| Prices (cents → credits, at cost) | `app/billing/phonePricing.ts` |
| Config + Genymotion timeouts clamp | `server/utils/phones/config.ts` (`genyTimeouts`, `phoneCountryCleared`) |
| Provider clients | `server/utils/phones/{genymotion,twilio}.ts` |
| Step function (the state machine) | `server/utils/phones/advance.ts` |
| Lease, runner, error recording | `server/utils/phones/{claim,runner}.ts` |
| Routes | `server/api/phones/**` (create, countries, power, sync, heartbeat, session, retry, delete, messages, Twilio webhooks) |
| Sweep | `server/tasks/phones/tick.ts` (`phones:tick`, every minute, **production only**) |
| Tables | `supabase/migrations/0170_phones.sql`, `0182_phones_device_only.sql`, `0215_phones_last_saved.sql` |
| Client store + sync driver | `app/composables/phones/usePhones.ts` |
| Player wrapper | `app/composables/phones/usePhonePlayer.ts` (`@genymotion/device-web-player`) |
| Handset UI | `app/components/phones/{PhoneEmbed,PhoneScreenStates,PhoneControls,PhoneInbox,PhoneInboxSheet}.vue` |
| Create / edit / close | `app/components/phones/{PhoneCreateForm,PhoneEditor,PhoneCloseDialog}.vue`, the EmptyHero "Add a phone" tile |
| Pure helpers | `app/utils/phones/{phoneKind,phoneView,deviceInput,fileUpload,letterbox,sms}.ts` |

A phone **without a number** ("Android device only") is the same row with `country_code`
null: no rent, never suspended, never touches Twilio (`phoneHasNumber`).

## Lifecycle

The row is server-owned. The browser only writes **intent** (`power`, delete) and acks.
`advancePhone` moves a row ONE step toward that intent per call, making at most one
provider mutation and writing its id to the row (lease-conditioned) before anything else.
A replayed step adopts what it finds by deterministic name instead of buying twice
(`nexow:<id>` number, `nexow-phone-<id>` image and recipe, `phone-<id>` instance).

| Status | What happens |
|---|---|
| `provisioning` | phases `rent` → `number` (numbers only) → `image` (duplicate the golden image) → `image_wait`/recipe |
| `ready` | off. `power:'on'` → start a disposable instance from the phone's recipe |
| `starting` | waiting for `ONLINE` (10 min cap); cancel = stop without saving (nothing to keep yet) |
| `online` | metered every step; idle / session cap / credits / rent / power-off → **save** |
| `stopping` | the save runs; ends once the instance is gone AND the image reads `READY` |
| `suspended` | unpaid rent; torn down after the grace period |
| `error` | waits for Retry — except a failed phone that still holds a number, which keeps paying (or is suspended) |
| `deleting` | instance → recipe (+image) → number → row, never giving up |

Intent can run ahead of status: Power on while **provisioning** boots when ready; Power on
while **saving** queues a restart from the freshly saved image; Power off cancels either.
`patch()` never clobbers a newer intent — a write racing a `power` change drops its `power`
field, and one racing a delete lands only the provider ids the teardown needs.

`phoneView()` (`app/utils/phones/phoneView.ts`) maps every row to one handset screen:
`provisioning · pending · waitingSlot · starting · online · saving · off · paused · suspended ·
error · deleting · gone`.

## Persistence

Genymotion has no stop/start of one instance. Every power-on is a fresh `start-disposable`
from the phone's **own** recipe; persistence is `POST /v1/instances/{id}/save` with
`action: SAVE`, which writes the instance back into the recipe's image and then stops it.
So:

- every stop **we** choose is a save, never `stop-disposable` (that throws the session away);
- liveness is checked **before** a save — a device that already died cannot be saved, and
  asking would wedge the row;
- the session ends only when the instance is gone (404, `DELETED`, `OFFLINE`, `RECYCLED`)
  **and** the image reads `READY`, so the next boot sees the saved disk;
- `last_saved_at` records each confirmed save ("Saved 3 min ago" on the off screen);
- Genymotion's own timeouts stop **without** saving, so ours always come first:
  `genyTimeouts()` clamps inactivity to idle save + 10–60 min and global to session cap +
  15–60 min. **Both are minutes** (the org's own preferences use the same object:
  `{global: 120, inactivity: 30}`; max 28800).

A save that never finishes is stopped after 25 min (`save_timeout`); a device that ends in
`ERROR` reports `save_failed`. Either way the handset says what was lost.

## Who moves the rows

Scheduled tasks run only on **production**, and all environments share one database. So:

- `phones:tick` (prod, every minute) advances due rows — with **main's** code. A change to
  the step function reaches the sweep only once promoted dev → stg → main; keep statuses,
  phases and column meanings readable by the previous version.
- Every mounted `PhoneEmbed` drives its own row through `/sync` (one timer per phone per tab):
  every 4 s during a transition, 15 s while waiting for a slot, 30 s while online. That is
  what boots, saves and idle-saves a phone on dev/stg, or between sweeps.
- `/heartbeat` (every 30 s) says "someone is watching" — only while the stream is up, the tab
  is visible and the viewer answered "Still using this phone?" (asked after 30 min without
  input). No heartbeat for `idleMinutes` (default 10) → idle save.
- A step that **throws** is recorded on the row (`error`, `attempts`, backed-off
  `next_run_at`); a step past its 20 s deadline keeps the lease until it expires rather than
  racing a second driver into the same provider call.

## Streaming and the handset

`POST /api/phones/:id/session` returns the instance's `webrtcUrl`, a short-lived player
token, `fileUploadUrl` and the hardware profile's `display` (the screen keeps the device's
real aspect — 9:20 for the Pixel 8 profile). The platform API token never leaves the server.
The player runs in the host document (the sandbox CSP allows no WebRTC); one mount per phone
holds the stream, others offer "Stream here".

**Readiness comes from the player's DOM**: its `.gm-wrapper` carries `waitingForStream` until
the data channel opens and gets it back when the socket drops — through every internal
reconnect. A drop shows a non-blocking "Reconnecting…" banner; a connection still down after
25 s gets a fresh session (3 tries, then an error with Retry). A hidden tab keeps the stream
for 2 minutes before tearing it down.

Every player plugin is off — its UI needs a 378 KB stylesheet we don't load. The handset
draws its own chrome and speaks the plugins' protocol (`app/utils/phones/deviceInput.ts`,
read from `@genymotion/device-web-player` 4.3.1):

| Control | Message |
|---|---|
| Back / Recents / Power / Volume | `{type: KEYBOARD_PRESS\|RELEASE, keycode}` (Qt codes) |
| Home | Meta + Enter chord |
| Rotate | `{type: ROTATE}` |
| Paste / Type text | framework `set_device_clipboard <utf-8 base64>`, then the Paste key |
| SIM | baseband `network/sim operator <mccmnc>`, `… operator_name Nexow`, `sim phone_number <E.164>` |
| Incoming SMS | baseband `sms send <from> <text>` |
| File / APK | the FileUpload WebSocket protocol (`app/utils/phones/fileUpload.ts`): APKs install, other files go to Downloads |

Plus mute, screenshot (a frame of the `<video>`), full screen, drag-and-drop upload, and the
inbox sheet with one-tap copy of one-time codes. The side power key locks/wakes the screen
while live and boots the phone while off.

## Numbers

Twilio numbers are bought by the step function under the phone's friendly name, pointed at
`NUXT_TWILIO_WEBHOOK_BASE_URL/api/phones/twilio/{sms,voice}` (the signature is checked
against that exact string). Inbound SMS are stored in `phone_messages`, then injected into
the device once each — acked only after the stream's data channel is confirmed open,
in order, deduped per message, and "Re-send to device" works. Inbound voice answers busy.
There is no outbound SMS (US sending would need A2P 10DLC / toll-free verification).

- **Regulatory bundles.** Every country except US/CA local needs an approved Twilio
  Regulatory Bundle. Nexow files **business** bundles (Nexow's identity) — one per country and
  number type — in the Twilio console and lists them in `NUXT_PHONES_COUNTRIES`:
  `[{"cc":"US","type":"local"},{"cc":"GB","type":"mobile","bundleSid":"BU…","addressSid":"AD…"}]`.
  The create form offers a bundle country only once Twilio reports `twilio-approved`
  (checked, cached 10 min); others show "Awaiting approval".
- **Purchase.** A number sold between search and buy (21422) → the next candidate.
  21615/21631/21649/21650/21651 → `regulatory`, rent refunded. A retry after a refund is a
  new charge (`rent_epoch`), never a replay of the refunded one.
- **Webhooks** are re-pointed on adoption and at every rent renewal, so a base-URL change
  heals itself.
- Some services refuse verification codes sent to virtual numbers; the create form says so.

## Billing

Credits burn at cost. Device minutes are metered **write-ahead**: the cursor
(`billed_until`) moves first, then the charge runs under a key on the window's start — a
crash in between under-bills, never double-charges, and a replay is never misread as a
short balance. Rent is charged every 30 days from the later of the paid-until date and now.
Phone spend shows under Account → Usage.

## Security & tiers

- Every `/api/phones/*` route authenticates and checks ownership; writes are service-role.
  Responses carry only the client columns (`PHONE_CLIENT_FIELDS`), never provider ids or the
  lease.
- Guard scope `phone` (`NEXOW_PHONE_RPM`). Twilio webhooks are signature-checked.
- Sponsor (Elite) only: 3 phones, 1 on at a time; platform-wide `NUXT_GENYMOTION_MAX_ONLINE`.
- Terms (`PHONE_TERMS_VERSION`) are accepted at creation.

## Operator runbook

1. **Genymotion account.** It must be able to run devices: a start that answers
   `403 TOO_MANY_RUNNING_VDS` with nothing running means the account's licence has no device
   slots (seen 2026-11-14 on an SSO-created org) — fix billing in the Genymotion portal. The
   handset then shows "the provider isn't accepting new devices" (`provider_capacity`) rather
   than a busy minute, and the server logs it. Keep `NUXT_GENYMOTION_MINUTE_CENTS` at the
   rate Genymotion actually charges.
2. **Golden image with Google Play.** Start the official image, install GApps through the
   player, `save` with `action: SAVE_AS` and a new image name, set
   `NUXT_GENYMOTION_GOLDEN_IMAGE_UUID` to it, and set `NUXT_GENYMOTION_GOOGLE_PLAY=true` (the
   create form then says Google Play is included). New phones duplicate it; existing ones
   keep their own image.
3. **Hardware profile** `NUXT_GENYMOTION_HARDWARE_PROFILE_UUID` (Pixel 8, 1080×2400). The
   handset reads its display, so another profile just works.
4. **Twilio.** Account SID, a Standard API key + secret (it answers 401 on `/Accounts/{AC}.json`
   by design — test with IncomingPhoneNumbers), the auth token (signs webhooks), and
   `NUXT_TWILIO_WEBHOOK_BASE_URL` = the Worker's own origin. File one business bundle per
   country/type, add it to `NUXT_PHONES_COUNTRIES` once approved.
5. **Migrations** 0170, 0182 and 0215 on the linked project (`bun run db:push`). The code
   tolerates 0215 missing (optional columns, best-effort writes, client select fallback).
6. **Promote** dev → stg → main so the production sweep runs the current step function.

Every variable and its `wrangler secret put` command: [deployment-secrets.md](./deployment-secrets.md).

## Troubleshooting

| Symptom / `error` | Meaning | Fix |
|---|---|---|
| `provider_capacity` | Genymotion refuses every start with none of ours running | Genymotion account billing / licence |
| `no_slots` | the platform cap or provider is momentarily full | retried every minute for 30 min |
| `device_lost` | the device stopped on its own (provider timeout, crash) | power on; changes since the last save are gone |
| `device_lost_before_online`, `start_timeout` | the boot failed | power on again; nothing was lost |
| `save_failed`, `save_timeout` | the save did not land | the next boot uses the previous save |
| `recipe_missing`, `image_missing` | provider resource gone | Retry rebuilds it |
| `image_failed` | the golden duplicate failed | Retry deletes it and duplicates again |
| `regulatory` | the country's bundle is missing/invalid | file or fix the bundle; rent was refunded |
| HTTP 403 on image/recipe calls | the API token lacks access | re-issue the token in the portal |
