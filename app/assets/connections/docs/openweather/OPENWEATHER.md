# OpenWeather

Current weather in any town. Official API of openweathermap.org.

**Keyed, read-only.** The user connects their own OpenWeather credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'openweather', path, params })` — `path` is the REST path on `https://api.openweathermap.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/data/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `now` — Current weather in a town (metric).

```
GET /data/2.5/weather?q={city}&units=metric&lang=es
```

- `city` (required) — Town. e.g. `Madrid`

```js
const data = await ctx.data.venueGet({ provider: 'openweather', path: '/data/2.5/weather', params: { q: 'Madrid', units: 'metric', lang: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://home.openweathermap.org/api_keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
