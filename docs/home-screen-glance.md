# Home screen glances

A glance is the small summary a widget publishes for the native home screen widgets in
nexow-mobile (iOS WidgetKit, Android Glance). A home screen widget can't run HTML or
JavaScript, so the widget describes what matters in a few fields (a value, a list, a
progress), and generic native templates draw it.

Everything in a glance is lock-screen text: it can be seen without unlocking the phone.
It's never a secret.

The contract lives in `app/native/glanceContract.ts`. The sandbox host, the server routes
and the tests all use it, and the Swift and Kotlin readers in nexow-mobile repeat its field
names. Change both sides together.

## Publishing

| From | Call | Path |
|---|---|---|
| A widget's frontend | `ctx.glance.set(payload)` / `ctx.glance.clear()` | Host validates, then `POST /api/widgets/glance` |
| A widget's backend (e.g. a job) | `ctx.glance.set(payload)` / `ctx.glance.clear()` | `POST /_wa/glance`, for the deployer's own widget |

- **Frontend:** the host validates the payload first and coalesces a burst into the last
  one, sent after 2 seconds (`app/widgets/glancePublisher.ts`). Only the owner's copy
  publishes: the mobile private embed, the installed widget app, or a widget on this
  account's canvas. Previews, public pages and shared-screen guests validate, then
  resolve `false` without a request.
- **Backend:** a job is how a widget whose data comes from the network (prices, scores,
  weather) stays current on the home screen while nobody opens it. The builder's backend
  prompt says so.

Stored as one doc per widget in `user_docs`, collection `glance`, `doc_id` = the widget id.
That's the same keying as `state` and `thumbnail`.

Server rules (`server/utils/widgetGlance.ts`):

1. **Owner's widgets only.** A caller who doesn't own the widget gets a 404, and nothing
   is written.
2. **A repeat isn't a write.** An identical payload, ignoring the stamp, leaves the row
   alone, so `updated_at` doesn't churn.
3. **The server always validates**, whatever the host already did. It stamps `updatedAt`
   with its own clock and never trusts the widget's.

`POST /api/widgets/glance` is limited to 60 updates a minute per account.

## Templates

Every glance has `v: 1`, `template`, `updatedAt` (server ms), and optionally `title` (40
characters), `accent` (`blue|green|orange|red|purple|pink|teal|yellow|gray` or `#RRGGBB`)
and `staleAfter` (seconds, at most one week).

| Template | Fields |
|---|---|
| `metric` | `value` (16), `unit` (8), `delta { text, trend: up\|down\|flat, good? }`, `subtitle` (60) |
| `progress` | `value`, `goal` (> 0), `label` (40), `unit`, `style: ring\|bar` |
| `list` | `items[]` of up to 5 `{ label, value?, state?: good\|bad\|warn\|neutral\|done }` |
| `sparkline` | `points[]` (up to 48), `value`, `unit`, `delta` |
| `countdown` | `target` (ms; seconds and ISO dates are accepted and converted), `label` |
| `quote` | `text` (200), `author` (60) |

Text is flattened (control characters become spaces), trimmed and clamped, never refused.
A payload over 4 KB as JSON is refused.

## With the app closed: feed tokens

While nexow-mobile is open, it reads the `glance` docs with its own session and hands them
to the native widgets. With the app closed, the iOS extension and the Android widget fetch
them themselves, on the schedule the system allows (WidgetKit's daily budget,
WorkManager's 30 minutes).

They must never hold the account's session: a refresh token in an extension's container is
a full account takeover the day that container leaks. So the app mints a feed token that
can read that account's glances and nothing else.

| Route | Auth | Body / answer |
|---|---|---|
| `POST /api/widgets/glance/token` | Live session (cookie or Bearer) | `{ label?, replaces? }` → `{ token }` |
| `GET /api/widgets/glance/feed` | `X-Glance-Token` | `{ v: 1, at, glances: { <widgetId>: Glance } }` |
| `POST /api/widgets/glance/revoke` | `X-Glance-Token` | `{ ok, revoked }` |

- **Token:** `ngf_` plus 32 random bytes in base64url. Stored as sha256 only
  (`glance_feed_tokens`, migration `0186`, service role only).
- **Rotation:** `replaces` retires the device's previous token in the same call. An
  account keeps at most 10 live tokens, and older ones are revoked. The app revokes its
  token on sign-out, using only the token, since the session may already be gone.
- **Header:** the token travels in `X-Glance-Token`, never `Authorization`. Every route
  that reads `Authorization` treats it as a Supabase session, and no other route reads
  this header.
- **Live session to mint:** the route asks the auth server rather than trusting the JWT
  alone. A token outlives the session that minted it, and a signed-out JWT stays valid
  for up to an hour.
- **What the feed returns:** only glances of widgets that still exist. Each stored glance
  is checked against the contract again before it's served. The rows belong to the
  account, whose session can also write them directly through PostgREST, and a payload
  no template can draw would blank the native widget. Normalizing twice changes nothing,
  so valid glances come back exactly as stored.
- **Limits:** the feed allows 120 reads an hour per token. Minting allows 10 an hour per
  account. `last_used_at` is written at most every 10 minutes.

## Files

| Area | Files |
|---|---|
| Contract | `app/native/glanceContract.ts` |
| Frontend publishing | `app/widgets/glancePublisher.ts`, `app/composables/widgets/useWidgetBridge.ts` (`glance:request`), `app/widgets/sandbox.ts` (sandbox v41) |
| Backend publishing | `server/widgetApps/prelude/ctx.mjs`, `server/routes/_wa/glance.post.ts` |
| Storage and rules | `server/utils/widgetGlance.ts`, `server/api/widgets/glance.post.ts` |
| Feed and tokens | `server/utils/glanceFeed.ts`, `server/api/widgets/glance/{token.post,feed.get,revoke.post}.ts`, `supabase/migrations/0186_glance_feed_tokens.sql` |
| Tests | `test/native/glanceContract.test.ts`, `test/server/{widgetGlance,glanceFeed,glanceTokenRoute}.test.ts`, `test/widgets/glancePublisher.test.ts`, `test/server/widgetApps/waGlance.test.ts` |
