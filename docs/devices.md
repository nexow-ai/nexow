# Devices — session ledger, live presence, IP blocking

Settings → **Devices** answers one question: *is anything signed in to my account
that isn't me?* — and gives you the controls to act on the answer.

It lists every browser holding a session, where each one connects from, when it
last did, and whether it is connected right now. You can end one session, end all
of them but this one, and block an IP address or range for the whole account.

---

## Why the app models sessions at all

Supabase issues a session per sign-in, and GoTrue exposes **no per-session admin
API**. `/logout` takes `scope=local|others|global` and is authenticated *as the
session being ended*; the admin routes can only delete the user or reset their
password, both of which log out everything ([`internal/api/logout.go`,
`internal/api/admin.go`](https://github.com/supabase/auth)).

So "sign out that one device" has to be modelled by the application. Revocation is
two layers, and both are needed:

| Layer | What it is | Covers |
|---|---|---|
| `user_devices.revoked_at` | An app-level flag, delivered by Realtime | The UI, and a device that is **offline** (refused at its next heartbeat, before any data is hydrated) |
| `supabase.auth.signOut()` | The real refresh-token kill at GoTrue | Run **by the revoked device** when it sees the flag; or with `scope:'others'` from the current device for "sign out everywhere else" |

The flag alone would leave a live refresh token on a device that never comes back.
The token call alone is all-or-nothing. Together they cover both.

---

## Data model — migration `0086_devices.sql`

```
user_devices         one row per (account, browser)   — identity, last IP + location, revoked_at
user_device_logins   bounded history (newest 25/device, trimmed by trigger)
user_ip_blocks       per-account deny list (exact IP or CIDR)
```

**Who writes what.** Every row is written by service-role server code
(`/api/devices/*`); clients get owner-scoped `SELECT` only, which is also what
scopes the Realtime feed. A client that could `UPDATE` its own row could rewrite
the IP history the whole surface is built on, or clear its own revocation.

**The device key** is the same stable browser id the sync outbox already mints
(`localStorage['nexow-sync-device']`). One browser profile is one device across
both features, and a device that has been syncing for months doesn't show up as
"new" the day this ships. It is **not** a fingerprint — clearing site data mints a
new one and the old row goes quiet.

`user_devices` and `user_ip_blocks` are published to `supabase_realtime` with
`replica identity full`, so deletes carry `user_id` and are deliverable to their
owner (and to nobody else) — the 0084 lesson.

---

## Server: what is derived, what is reported

The seam is in `app/devices/deviceContract.ts`, and it matters:

* **Self-reported (labels).** Platform, device type, OS/browser version, the raw
  UA. Clamped to a known set and a byte cap; only ever rendered as a label.
* **Server-derived (facts).** IP, location, every timestamp, the login count, the
  revoked flag. Never accepted from a request body.

### IP — `server/utils/deviceGeo.ts`

`cf-connecting-ip` is trusted unconditionally (Cloudflare overwrites it at the
edge). `X-Forwarded-For` stays behind `NEXOW_TRUST_PROXY`, the same flag the rate
limiter uses — a spoofable XFF here would let a blocked client mint a fresh
identity per request and walk straight through the deny list.

### Location

Best evidence first, and free by default:

1. Cloudflare `request.cf` — city, region, country, lat/long, timezone, network.
2. CDN headers — `cf-ipcountry` / `cf-ipcity` …, `x-vercel-ip-*`.
3. `NEXOW_GEOIP_URL` — an opt-in third-party lookup, consulted only when 1 and 2
   returned nothing. Off by default: it sends users' IPs to a third party.

Resolved only when the address actually changed, so a tab checking in every five
minutes from the same café doesn't run 288 lookups a day. Nothing here throws — an
unresolvable location is absent, not guessed.

### The deny list — `server/utils/ipBlocks.ts`

Pure TypeScript so the policy is unit-tested and runs inline on every heartbeat.
Matching is on address **bits**, not strings: `203.0.113.9`,
`::ffff:203.0.113.9` and a `203.0.113.0/24` rule all resolve to the same decision,
and a malformed entry never matches (a bad row must not become an accidental
block-everything *or* allow-everything).

Blocking is **retroactive** — it ends the sessions already on the address — and
the server refuses a rule covering the address the request itself came from.
Locking yourself out of your own account with one click is not a decision to
honour silently.

### Where the deny list is enforced

Two places, deliberately, with opposite failure directions:

| Point | Reads | On a read failure |
|---|---|---|
| `server/middleware/1.ipblock.ts` — **every** authenticated `/api/` request | a 30-second per-user cache (`ipBlockCache.ts`) | **open** — a flaky database must not 403 the whole site |
| `/api/devices/heartbeat` — the path that actually ends the session | the table, directly | **closed** — never serve a stale allow on the eviction path |

Without the middleware, "blocked" only bit at the next heartbeat (up to 5 minutes)
and never at all for a client that doesn't heartbeat — so a session someone had
just disowned could still read their vault. The middleware costs nothing on
anonymous traffic (it short-circuits on the absence of an auth cookie) and one
indexed read per user per 30 seconds otherwise.

TTL, not invalidation, is the real staleness bound: `invalidateIpBlocks()` clears
the isolate that handled the mutation, and on Workers every isolate holds its own
map.

---

## Client

| File | Role |
|---|---|
| `app/devices/deviceIdentity.ts` | The stable device key + client hints (UA-CH `platformVersion` is the only way to tell Windows 11 from 10) |
| `app/devices/userAgent.ts` | Pure UA → platform / type / browser. Six families, table-tested — not a UA library |
| `app/composables/settings/useDevices.ts` | Shared singleton: list + Realtime patches + presence + actions |
| `app/plugins/devices.client.ts` | Check-in at boot / on wake / on a 5-minute tick, and the enforcement half |
| `app/components/settings/SettingsDevices.vue` | The tab |

**Connected now** is a Realtime presence channel keyed by *device* (several tabs on
one machine collapse into one green dot). It disappears the moment a lid closes,
which is the honest answer to "connected now"; `last_seen_at` is the durable
fallback for everything else.

**Eviction.** In cloud mode a revoked device is wiped — "sign this device out"
shouldn't leave the workspace on it. In privacy mode the device holds the *only*
copy, so the session ends and the data stays; destroying it over a revoke that
might be a mistake is unrecoverable, and App Lock is the tool for a device that
left your hands.

---

## New-device alerts

A device list nobody opens is not an alert, so a device the account has never seen
raises a notice: a toast that stays until dismissed, with a "Review devices"
action, recorded durably in Account → Notices.

**Raised client-side, not by the server.** A notice is display text and this app is
localized — a server-authored row would be English on a Spanish account forever.
The precedent is the same shape: marketplace install notifications store a *type*
and let the client render it (migration 0075). So the server records the device,
Realtime carries the row, and whichever device is online turns it into a localized
notice. The notice collection is itself replicated, so the history row reaches
every device regardless of which one wrote it.

**The watermark** (`nexow-devices-seen-at`, in `SETTINGS_DOC_KEYS`, so it syncs) is
what keeps three devices from raising three notices for the same new phone. It is
monotonic — a row arriving late can't rewind it — and on first run it is *seeded*
above every known device rather than announcing them, so shipping the feature
doesn't fire a burst of alarming notices about the laptop you've used for months.

The cost of the client-side choice: if no device of the account is online when a
stranger signs in, nobody toasts at that moment. The alert is raised on the next
boot instead — deferred, not lost. The decision logic is pure and table-tested in
`test/devices/newDeviceAlert.test.ts`.

---

## Privacy mode

A privacy-mode account (`profiles.storage_mode = 'local'`) still gets session
tracking — knowing which devices hold a session, and being able to end one, is
worth *more* to that user, not less — but **no IP and no location are recorded**.
A location trail is precisely what they opted out of.

The deny list still works: matching an address in memory never required storing
it. Switching to privacy mode also *clears* the location columns recorded before
the switch — turning it on erases the trail rather than freezing it.

This is read from the profile server-side, so the client cannot choose which side
of the line it falls on.

---

## Configuration

```bash
NEXOW_DEVICE_RPM=120        # per-IP budget for /api/devices/* (default)
NEXOW_TRUST_PROXY=1         # honour XFF — only behind a trusted proxy
NEXOW_GEOIP_URL=https://ipapi.co/{ip}/json/   # optional, off by default
```

## Tests

| Suite | Covers |
|---|---|
| `test/devices/userAgent.test.ts` | Real UA strings for six families — Chromium derivatives, the Android tablet/phone split, iPadOS pretending to be a Mac |
| `test/devices/deviceContract.test.ts` | Clamping and rejection of self-reported fields |
| `test/server/ipBlocks.test.ts` | CIDR boundaries, v4-mapped v6, spelling collisions |
| `test/server/deviceGeo.test.ts` | Which header is trusted; unresolvable → null, never a guess |
| `test/server/devices.test.ts` | The handlers against an in-memory PostgREST: block enforcement, user-scoped authorization, privacy mode, one login entry per session |
| `test/components/settings/SettingsDevices.test.ts` | The panel: this-device marking, live vs last-seen, deny list |
| `test/server/ipBlockMiddleware.test.ts` | Enforcement on non-device routes, anonymous short-circuit, exemptions, fail-open, cache TTL + invalidation |
| `test/devices/newDeviceAlert.test.ts` | Watermark seeding, monotonicity, never announcing your own device, catch-up ordering |
