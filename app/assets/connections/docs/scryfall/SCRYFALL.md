# Scryfall

Magic: The Gathering cards. Official API of scryfall.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Magic cards.

```
GET https://api.scryfall.com/cards/search?q={query}
```

- `query` (required) — Search text. e.g. `lightning bolt`

```js
const res = await ctx.data.http({ url: `https://api.scryfall.com/cards/search?q=${encodeURIComponent('lightning bolt')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "object": "list",
 "total_cards": 2,
 "has_more": false,
 "data": [
  {
   "object": "card",
   "id": "f58dba4f-1abb-47a3-a684-29c32bab95c0",
   "oracle_id": "5963eef1-1022-42b1-8a0c-fc9850bfc2a3",
   "multiverse_ids": [],
   "resource_id": "07983FEAAA42E7A74D81C07D28F525A52CF8CAD64EF0D04C0E53305F2…",
   "mtgo_id": 149725,
   "arena_id": 102572,
   "tcgplayer_id": 688661,
   "cardmarket_id": 882058,
   "name": "Emeritus of Conflict // Lightning Bolt",
   "lang": "en",
   "released_at": "2026-04-24",
   "uri": "https://api.scryfall.com/cards/f58dba4f-1abb-47a3-a684-29…",
   "scryfall_uri": "https://scryfall.com/card/sos/113/emeritus-of-conflict-li…"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
