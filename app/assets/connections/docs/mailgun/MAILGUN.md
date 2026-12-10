# Mailgun

Mailgun domains and delivery events. Official API of mailgun.com.

**Keyed, read-only.** The user connects their own Mailgun credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mailgun', path, params })` — `path` is the REST path on `https://api.mailgun.net`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `domains` — Sending domains.

```
GET /v3/domains
```

```js
const data = await ctx.data.venueGet({ provider: 'mailgun', path: '/v3/domains' })
```

### `events` — Latest events of a domain (delivered, failed, opened…).

```
GET /v3/{domain}/events?limit=25
```

- `domain` (required) — Sending domain. e.g. `mg.miempresa.com`

```js
const data = await ctx.data.venueGet({ provider: 'mailgun', path: '/v3/mg.miempresa.com/events', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://app.mailgun.com/settings/api_security
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
