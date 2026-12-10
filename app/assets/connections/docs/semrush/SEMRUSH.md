# Semrush

Rank, organic traffic and keywords of any domain. Official API of semrush.com.

**Keyed, read-only.** The user connects their own Semrush credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'semrush', path, params })` — `path` is the REST path on `https://api.semrush.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `domain` — Domain overview (rank, organic keywords and traffic).

```
GET /?type=domain_ranks&domain={domain}&database={db}&export_columns=Dn,Rk,Or,Ot,Oc,Ad,At
```

- `domain` (required) — Domain. e.g. `zara.com`
- `db` (default `es`) — Country database. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'semrush', path: '/', params: { type: 'domain_ranks', domain: 'zara.com', database: 'es', export_columns: 'Dn,Rk,Or,Ot,Oc,Ad,At' } })
```

### `keywords` — Top organic keywords of a domain.

```
GET /?type=domain_organic&domain={domain}&database={db}&display_limit=20&export_columns=Ph,Po,Nq,Tr
```

- `domain` (required) — Domain. e.g. `zara.com`
- `db` (default `es`) — Country database. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'semrush', path: '/', params: { type: 'domain_organic', domain: 'zara.com', database: 'es', display_limit: '20', export_columns: 'Ph,Po,Nq,Tr' } })
```

## Notes

- Credentials: API key. Get them at https://www.semrush.com/accounts/subscription-info/api-units/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
