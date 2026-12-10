# BambooHR

BambooHR employee directory and who's out today. Official API of bamboohr.com.

**Keyed, read-only.** The user connects their own BambooHR credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'bamboohr', path, params })` — `path` is the REST path on `https://api.bamboohr.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's company subdomain by the server — keep it literal.

## Endpoints

### `directory` — Employee directory.

```
GET /api/gateway.php/{account}/v1/employees/directory
```

```js
const data = await ctx.data.venueGet({ provider: 'bamboohr', path: '/api/gateway.php/{account}/v1/employees/directory' })
```

### `whos_out` — Who's out.

```
GET /api/gateway.php/{account}/v1/time_off/whos_out
```

```js
const data = await ctx.data.venueGet({ provider: 'bamboohr', path: '/api/gateway.php/{account}/v1/time_off/whos_out' })
```

## Notes

- Credentials: Company subdomain + API key. Get them at https://documentation.bamboohr.com/docs/getting-started
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
