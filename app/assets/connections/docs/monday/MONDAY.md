# monday.com

monday.com boards and items. Official API of monday.com.

**Keyed, read-only.** The user connects their own monday.com credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'monday', path, params })` — `path` is the REST path on `https://api.monday.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/v2` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `boards` — Boards.

```
POST /v2
```

```js
const data = await ctx.data.venueGet({ provider: 'monday', path: '/v2', params: { body: JSON.stringify({"query":"{boards(limit:25){id name items_count}}"}) } })
```

### `items` — Items of a board with their column values.

```
POST /v2
```

- `board_id` (required) — Board id. e.g. `1234567890`

```js
const data = await ctx.data.venueGet({ provider: 'monday', path: '/v2', params: { body: JSON.stringify({"query":"query($b:[ID!]){boards(ids:$b){items_page(limit:50){items{id name column_values{text column{ title }}}}}}","variables":{"b":["1234567890"]}}) } })
```

## Notes

- Credentials: API key. Get them at https://support.monday.com/hc/en-us/articles/360005144659
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
