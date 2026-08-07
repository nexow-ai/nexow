# Open-Meteo

Free, **keyless** weather API — current conditions, hourly/daily forecasts, historical
archives and air quality, worldwide. An **OPEN-DATA** venue: no candles, no SQL, no feed —
a widget reads it with `ctx.data.http({ url })` only.

## Endpoints

```
GET https://api.open-meteo.com/v1/forecast?latitude=<lat>&longitude=<lon>
      &current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m
      &hourly=temperature_2m,precipitation_probability,weather_code
      &daily=temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code
      &timezone=auto&forecast_days=7
GET https://geocoding-api.open-meteo.com/v1/search?name=<place>&count=5&language=en
GET https://archive-api.open-meteo.com/v1/archive?latitude=<lat>&longitude=<lon>
      &start_date=YYYY-MM-DD&end_date=YYYY-MM-DD&daily=temperature_2m_max,precipitation_sum&timezone=auto
GET https://air-quality-api.open-meteo.com/v1/air-quality?latitude=<lat>&longitude=<lon>
      &hourly=pm2_5,pm10,ozone,european_aqi&timezone=auto
```

Pick only the variables you will render — every listed variable costs response size.

## Response shape (parallel arrays!)

```json
{
  "latitude": 52.52, "longitude": 13.42, "timezone": "Europe/Berlin",
  "current":  { "time": "2026-08-07T10:15", "temperature_2m": 21.4, "weather_code": 3 },
  "current_units": { "temperature_2m": "°C" },
  "hourly":   { "time": ["2026-08-07T00:00", "…"], "temperature_2m": [18.2, 17.9] },
  "daily":    { "time": ["2026-08-07", "…"], "temperature_2m_max": [24.1, 22.7] }
}
```

- `hourly`/`daily` are **objects of parallel arrays** keyed by variable name — index `i` of
  `hourly.time` pairs with index `i` of every other `hourly.*` array. There is no array of
  row objects; zip them yourself.
- With `timezone=auto`, `time` strings are **local** ISO-8601 without offset. `daily`
  requires a timezone to be set.
- Units ride in the matching `*_units` object — render them instead of hard-coding "°C".

## The location must be lat/lon — geocode first

The weather endpoints take **coordinates only**. For a place given by name, call the
geocoding endpoint first:

```js
const geo = await ctx.data.http({ url: 'https://geocoding-api.open-meteo.com/v1/search?name=Madrid&count=1&language=en', cacheSeconds: 300 })
const hit = geo.data?.results?.[0]           // ABSENT (not []) when nothing matched — guard it
// hit = { name, latitude, longitude, country, country_code, admin1, timezone, population }
```

## Weather codes

`weather_code` is a WMO code: 0 clear · 1–3 partly cloudy → overcast · 45/48 fog ·
51–57 drizzle · 61–67 rain · 71–77 snow · 80–82 showers · 85/86 snow showers ·
95–99 thunderstorm. Map codes to labels/icons in the widget.

## Units & options

- `temperature_unit=fahrenheit`, `wind_speed_unit=mph|kn|ms`, `precipitation_unit=inch`
  when the user wants imperial; default is °C / km/h / mm.
- `forecast_days` 1–16 (default 7); `past_days=<n>` prepends recent history to a forecast.

## Limits

- Keyless, no signup; free tier is generous (~10k requests/day) but shared — pass
  `cacheSeconds: 300` when polling (300 s is the proxy's maximum; anything larger is
  clamped to it). A forecast doesn't change by the minute.
- If a response comes back with an `error: true` / `reason` body, show `reason` — it is a
  parameter mistake (e.g. a `daily` variable without `timezone`), not an outage.
