# YouTube Studio

The signed-in user's **own YouTube channel**: Data API v3 plus YouTube Analytics, read-only,
via `ctx.data.venueGet({ provider: 'youtube_studio', path, params })`. For public channels
or search without signing in, use the `youtube` connector (API key) instead.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Data API v3

Path `/youtube/v3/<resource>`, resource one of: `channels`, `videos`, `playlists`,
`playlistItems`, `search`, `commentThreads`, `comments`, `subscriptions`, `activities`,
`videoCategories`, `captions`, `i18nRegions`, `i18nLanguages`.

```js
const { items: [channel] } = await ctx.data.venueGet({
  provider: 'youtube_studio',
  path: '/youtube/v3/channels',
  params: { part: 'snippet,statistics,contentDetails', mine: true }
})
// Uploads: channel.contentDetails.relatedPlaylists.uploads → /youtube/v3/playlistItems
```

`search` costs 100 quota units per call (most reads cost 1): prefer `playlistItems` on
the uploads playlist to list the user's videos.

## YouTube Analytics

```js
const report = await ctx.data.venueGet({
  provider: 'youtube_studio',
  path: '/v2/reports',
  params: {
    ids: 'channel==MINE',
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    metrics: 'views,estimatedMinutesWatched,subscribersGained',
    dimensions: 'day',
    sort: 'day'
  }
})
// report.columnHeaders[].name + report.rows[][]
```

Also `/v2/groups` and `/v2/groupItems`. Revenue metrics need a monetary scope that this
connector does not request.

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
