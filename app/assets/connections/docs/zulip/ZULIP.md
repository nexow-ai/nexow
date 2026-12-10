# Zulip

Your Zulip Cloud organization messages. Official API of zulip.com.

**Keyed, read-only.** The user connects their own Zulip credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'zulip', path, params })` — `path` is the REST path on `https://<account>.zulipchat.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's organization (xxx.zulipchat.com) by the server — keep it literal.

## Endpoints

### `messages` — Latest messages.

```
GET /api/v1/messages?anchor=newest&num_before=25&num_after=0
```

```js
const data = await ctx.data.venueGet({ provider: 'zulip', path: '/api/v1/messages', params: { anchor: 'newest', num_before: '25', num_after: '0' } })
```

## Notes

- Credentials: Organization (xxx.zulipchat.com) + Email + API key. Get them at https://zulip.com/api/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
