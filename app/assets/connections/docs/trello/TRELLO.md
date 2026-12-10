# Trello

Your Trello boards, their lists, and a card search. Official API of trello.com.

**Keyed, read-only.** The user connects their own Trello credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'trello', path, params })` — `path` is the REST path on `https://api.trello.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `boards` — Your boards.

```
GET /1/members/me/boards?fields=name,url,dateLastActivity&filter=open
```

```js
const data = await ctx.data.venueGet({ provider: 'trello', path: '/1/members/me/boards', params: { fields: 'name,url,dateLastActivity', filter: 'open' } })
```

### `search` — Search cards and boards.

```
GET /1/search?query={query}&modelTypes=cards,boards&cards_limit=20
```

- `query` (required) — Search text. e.g. `factura`

```js
const data = await ctx.data.venueGet({ provider: 'trello', path: '/1/search', params: { query: 'factura', modelTypes: 'cards,boards', cards_limit: '20' } })
```

### `lists` — Lists of a board (with their ids, to add cards).

```
GET /1/boards/{board_id}/lists?cards=open&card_fields=name,due
```

- `board_id` (required) — Board id. e.g. `5abbe4b7ddc1b351ef961414`

```js
const data = await ctx.data.venueGet({ provider: 'trello', path: '/1/boards/5abbe4b7ddc1b351ef961414/lists', params: { cards: 'open', card_fields: 'name,due' } })
```

## Notes

- Credentials: API key + Token. Get them at https://trello.com/power-ups/admin
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
