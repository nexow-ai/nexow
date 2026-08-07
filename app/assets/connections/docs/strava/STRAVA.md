# Strava

Athlete activity feed, read through the **Strava API v3**. A **SOCIAL** connector
(`venue_type: fitness_platform`): it serves a **feed of activities** (`SocialPost[]`),
not candles — a widget reads it with `ctx.data.feed(...)`, never `history()`/`subscribe()`.
Unlike a typical social venue the feed is a single athlete's own workouts, and the
mapped posts carry a machine-readable `stats` block for numeric filtering.

## Connect

- **Client ID + Client Secret** (both required) — create an app at
  [strava.com/settings/api](https://www.strava.com/settings/api).
- **Refresh Token** (required) — do **not** use the token shown on that settings page:
  it only carries `read` (profile) scope and gets a 401 on every activity read. Use the
  guided "Authorize with Strava" flow instead: consent popup → one-time code lands on
  `/oauth/strava` → the proxy exchanges it (`authorization_code` grant, scope
  `read,activity:read_all`) → the long-lived refresh token fills the form.
  `validate()` calls the same endpoint the feed uses (`/athlete/activities`) so a
  wrong-scope token fails at connect time, not on first read.

Proxy-only: everything routes through `/api/connections/strava` (`server/api/connections/strava.post.ts`).
The Client ID + Client Secret + Refresh Token are exchanged server-side for a
short-lived bearer token on every read (`grant_type: refresh_token` against
`https://www.strava.com/oauth/token`) — the long-lived secrets never reach the
browser-run widget (see `DIRECT_BLOCKED_VENUES`). The proxy also allow-lists the
reachable path prefixes (`/athlete`, `/activities`, `/segments`, `/clubs`), all GET.

## Read a feed

```js
// Recent activities, most-recent-first:
const posts = await ctx.data.feed({ provider: 'strava', limit: 25 })

// Local filter by activity name or sport (Strava has no search endpoint):
const posts = await ctx.data.feed({ provider: 'strava', query: 'trail' })
```

- Calls `GET /athlete/activities` (`SummaryActivity[]`), the authenticated athlete's
  own activities only — no other-athlete or club feeds.
- No server-side search: `query` is honoured by over-fetching (`per_page=200`) and
  filtering locally on `name`/`sport_type` (case-insensitive substring). Without a
  query the adapter requests exactly `limit`.
- `limit` clamps to **[1, 100]**, default 30 (`clampFeedLimit(limit, 30, 100)`).
- Results are **not** re-sorted — Strava already returns most-recent-first.

### Field mapping (`SummaryActivity` → `SocialPost`)

| Strava field | SocialPost field | Notes |
|---|---|---|
| `id` | `id` | stringified |
| — | `provider` | `'strava'` |
| `sport_type` (falls back to `type`) | `channel` | modern discriminator, e.g. `'Run'`, `'GravelRide'` |
| `name` + derived stat line | `text` | e.g. `"Morning Run — 10.5 km · 52m 31s · ↑ 320 m"`; falls back to just the name or just the stat line if one is empty |
| `start_date` (ISO-8601 UTC) | `createdAt` | unix seconds; `0` if absent/unparseable |
| `id` | `url` | `https://www.strava.com/activities/<id>` |
| `kudos_count` | `metrics.likes` | omitted if not a number |
| `comment_count` | `metrics.replies` | omitted if not a number |
| `distance` (meters) | `stats.distance` | omitted if not a finite number |
| `moving_time` (seconds) | `stats.movingTime` | omitted if not a finite number |
| `total_elevation_gain` (meters) | `stats.elevationGain` | omitted if not a finite number |

`stats` is the machine-readable twin of the human `text` stat line — filter/sort on
`stats.distance`/`stats.movingTime`/`stats.elevationGain`, not by parsing `text`.
`metrics`/`stats` keys are omitted entirely when empty (never emitted as `{}`).
Activities with a nullish/missing `id` are dropped.

## Gotchas

- **Rate limits** (Strava-side, app-wide default): 200 requests / 15 min and 2,000 /
  day overall; non-upload (all our GETs) are further capped at 100 / 15 min and
  1,000 / day. Short-term overages also count against the daily cap.
- `fetchHistory`/`subscribe` both throw/error immediately — Strava is feed-only, use
  `ctx.data.feed`.
- No club/segment/other-athlete feed is exposed even though `/segments` and `/clubs`
  are allow-listed on the proxy — the adapter only ever calls `/athlete/activities`.
- Not `multiAccount` — one Strava connection at a time.
