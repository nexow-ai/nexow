# Bored API

Ideas for when you are bored. Official API of bored-api.appbrewery.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `activity` — A random activity idea.

```
GET https://bored-api.appbrewery.com/random
```

```js
const res = await ctx.data.http({ url: `https://bored-api.appbrewery.com/random`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "activity": "Compliment someone",
 "availability": 0,
 "type": "social",
 "participants": 2,
 "price": 0,
 "accessibility": "Few to no challenges",
 "duration": "minutes",
 "kidFriendly": true,
 "link": "",
 "key": "9149470"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
