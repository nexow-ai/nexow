# Dog CEO

A random dog photo of the breed you choose. Official API of dog.ceo.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `random` — Random photo of a breed (e.g. husky, beagle).

```
GET https://dog.ceo/api/breed/{breed}/images/random
```

- `breed` (required) — Breed. e.g. `beagle`

```js
const res = await ctx.data.http({ url: `https://dog.ceo/api/breed/${encodeURIComponent('beagle')}/images/random`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "message": "https://images.dog.ceo/breeds/beagle/n02088364_2143.jpg",
 "status": "success"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
