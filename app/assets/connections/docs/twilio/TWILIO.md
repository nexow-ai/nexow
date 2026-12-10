# Twilio

SMS and calls of your Twilio account. Official API of twilio.com.

**Keyed, read-only.** The user connects their own Twilio credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'twilio', path, params })` — `path` is the REST path on `https://api.twilio.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/2010-04-01/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's account sid by the server — keep it literal.

## Endpoints

### `messages` — Latest SMS.

```
GET /2010-04-01/Accounts/{account}/Messages.json?PageSize=20
```

```js
const data = await ctx.data.venueGet({ provider: 'twilio', path: '/2010-04-01/Accounts/{account}/Messages.json', params: { PageSize: '20' } })
```

### `calls` — Latest calls.

```
GET /2010-04-01/Accounts/{account}/Calls.json?PageSize=20
```

```js
const data = await ctx.data.venueGet({ provider: 'twilio', path: '/2010-04-01/Accounts/{account}/Calls.json', params: { PageSize: '20' } })
```

### `balance` — Account balance.

```
GET /2010-04-01/Accounts/{account}/Balance.json
```

```js
const data = await ctx.data.venueGet({ provider: 'twilio', path: '/2010-04-01/Accounts/{account}/Balance.json' })
```

## Notes

- Credentials: Account SID + Auth token. Get them at https://console.twilio.com/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
