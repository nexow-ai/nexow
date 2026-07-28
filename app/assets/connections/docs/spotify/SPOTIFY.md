# Spotify

Music catalog read through the **Spotify Web API**. A **SOCIAL** connector: it serves a
**feed of tracks / releases** (`SocialPost[]`), not candles — a widget reads it with
`ctx.data.feed(...)`, never `history()`/`subscribe()`.

## Connect

- **Client ID + Client Secret** (both required) — create an app in the
  [Spotify developer dashboard](https://developer.spotify.com/dashboard). This is the
  OAuth2 **client-credentials** flow (catalog data only — no user library/playlists).

Proxy-only: the secret transits `/api/connections/spotify`, where it is exchanged
server-side for a short-lived bearer token. Only read endpoints are reachable
(`/search`, `/browse/new-releases`, `/artists/`, `/albums/`, `/tracks/`, `/playlists/`).

## Read a feed

```js
// Track search:
const posts = await ctx.data.feed({ provider: 'spotify', query: 'lofi beats', limit: 20 })

// No query → the newest album releases:
const posts = await ctx.data.feed({ provider: 'spotify' })
```

- Each `SocialPost`: `author` = artist name(s), `text` = track/album name, `url` = the
  open.spotify.com page, `media[0]` = cover art. `createdAt` is only meaningful for
  new releases (album release date).

## Limits

- Search caps a page at 50; the adapter clamps your `limit` to that.
- Client-credentials tokens cover public catalog data only — user-scoped endpoints
  (saved tracks, playlists by the user) need an OAuth user flow this connector
  deliberately does not do.
