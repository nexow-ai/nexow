# ntfy

Read the messages of an ntfy push topic, no account. Official API of ntfy.sh.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `read` — Messages of a topic in the last 12 hours.

```
GET https://ntfy.sh/{topic}/json?poll=1&since=12h
```

- `topic` (required) — Topic name. e.g. `jarvis-test`

```js
const res = await ctx.data.http({ url: `https://ntfy.sh/${encodeURIComponent('jarvis-test')}/json?poll=1&since=12h`, as: 'text', cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.text
```

Response (live sample, 2026-12-10, values truncated):

```

```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
