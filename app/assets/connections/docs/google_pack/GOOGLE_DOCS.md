# Google Docs

The user's own **Google Docs**, read-only. Not a market feed: read it with
`ctx.data.venueGet({ provider: 'google_docs', path, params })`, never `history()`.

## Connect

**Fast Connector**: "Connect with Google" in the connect form, no keys. Nexow's server keeps
the Google tokens **encrypted**; the browser never sees them. One Google sign-in covers every
Google connector: connecting this one only adds its read-only permission.

## Read a document

```js
// The id is the part of the doc URL after /d/: docs.google.com/document/d/<id>/edit
const doc = await ctx.data.venueGet({ provider: 'google_docs', path: '/v1/documents/' + id })
const text = (doc.body?.content ?? [])
  .flatMap((block) => block.paragraph?.elements ?? [])
  .map((el) => el.textRun?.content ?? '')
  .join('')
```

- Returns the Docs API `Document`: `title`, `body.content[]` (paragraphs, tables,
  section breaks), `inlineObjects`, `lists`…
- Tabs: pass `params: { includeTabsContent: true }` and read `doc.tabs[].documentTab.body`.
- **No file listing**: Drive access is not part of this connector, so the user supplies
  the doc URL or id (ask for it in the widget).

## Limits

- **Read-only.** Only the paths listed above are reachable; anything else is refused (400).
- **Owner-only.** It reads the signed-in user's own Google account, so it cannot feed a
  published widget, data feed or widget API (those requests are refused).
- Google's own errors come back as-is (e.g. a 403 naming the reason). A 412 means the
  Google grant is gone: reconnect.
