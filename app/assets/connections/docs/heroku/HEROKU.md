# Heroku

The list of your Heroku apps. Official API of heroku.com.

**Keyed, read-only.** The user connects their own Heroku credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'heroku', path, params })` — `path` is the REST path on `https://api.heroku.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/apps`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `apps` — Apps.

```
GET /apps
```

```js
const data = await ctx.data.venueGet({ provider: 'heroku', path: '/apps' })
```

## Notes

- Credentials: API key. Get them at https://dashboard.heroku.com/account/applications
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
