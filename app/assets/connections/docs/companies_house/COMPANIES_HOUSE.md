# Companies House

Official UK company register: details, officers and filings. Official API of gov.uk.

**Keyed, read-only.** The user connects their own Companies House credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'companies_house', path, params })` — `path` is the REST path on `https://api.company-information.service.gov.uk`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/company/`…, GET `/search/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search UK companies.

```
GET /search/companies?q={query}&items_per_page=15
```

- `query` (required) — Search text. e.g. `Tesco`

```js
const data = await ctx.data.venueGet({ provider: 'companies_house', path: '/search/companies', params: { q: 'Tesco', items_per_page: '15' } })
```

### `officers` — Directors of a company.

```
GET /company/{number}/officers
```

- `number` (required) — Company number. e.g. `00445790`

```js
const data = await ctx.data.venueGet({ provider: 'companies_house', path: '/company/00445790/officers' })
```

## Notes

- Credentials: API key. Get them at https://developer.company-information.service.gov.uk/manage-applications
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
