# ElevenLabs

Your ElevenLabs voices and plan usage. Official API of elevenlabs.io.

**Keyed, read-only.** The user connects their own ElevenLabs credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'elevenlabs', path, params })` — `path` is the REST path on `https://api.elevenlabs.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `voices` — Voices.

```
GET /v1/voices
```

```js
const data = await ctx.data.venueGet({ provider: 'elevenlabs', path: '/v1/voices' })
```

### `subscription` — Plan and characters left.

```
GET /v1/user/subscription
```

```js
const data = await ctx.data.venueGet({ provider: 'elevenlabs', path: '/v1/user/subscription' })
```

## Notes

- Credentials: API key. Get them at https://elevenlabs.io/app/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
