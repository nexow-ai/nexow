# Google Slides

The user's own **Google Slides** decks, read-only, via
`ctx.data.venueGet({ provider: 'google_slides', path, params })`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Paths

| Path | Returns |
|---|---|
| `/v1/presentations/<id>` | the `Presentation`: `title`, `slides[]` (`objectId`, `pageElements`) |
| `/v1/presentations/<id>/pages/<pageObjectId>` | one slide |
| `/v1/presentations/<id>/pages/<pageObjectId>/thumbnail` | `{ width, height, contentUrl }` (PNG, short-lived URL) |

```js
const deck = await ctx.data.venueGet({ provider: 'google_slides', path: '/v1/presentations/' + id })
const thumb = await ctx.data.venueGet({
  provider: 'google_slides',
  path: `/v1/presentations/${id}/pages/${deck.slides[0].objectId}/thumbnail`,
  params: { 'thumbnailProperties.thumbnailSize': 'MEDIUM' }
})
```

The id is the part of the deck URL after `/d/`; there is no file listing (no Drive access).

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
