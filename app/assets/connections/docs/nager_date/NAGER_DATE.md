# Nager.Date

**Keyless** public-holiday calendars for 100+ countries, plus long-weekend helpers. An
**OPEN-DATA** venue: a widget reads it with `ctx.data.http({ url })` only.

## Endpoints

```
GET https://date.nager.at/api/v3/PublicHolidays/<year>/<countryCode>     e.g. /2026/US
GET https://date.nager.at/api/v3/NextPublicHolidays/<countryCode>        (upcoming, rolling year)
GET https://date.nager.at/api/v3/NextPublicHolidaysWorldwide             (next 7 days, all countries)
GET https://date.nager.at/api/v3/LongWeekend/<year>/<countryCode>
GET https://date.nager.at/api/v3/AvailableCountries                      (what codes exist)
```

Country codes are ISO-3166 alpha-2, uppercase (`US`, `ES`, `DE`, `GB`).

## Response shapes

```json
// PublicHolidays / NextPublicHolidays — an ARRAY of:
{ "date": "2026-07-04", "localName": "Independence Day", "name": "Independence Day",
  "countryCode": "US", "fixed": false, "global": true,
  "counties": null, "launchYear": null, "types": ["Public"] }

// LongWeekend — an ARRAY of:
{ "startDate": "2026-07-03", "endDate": "2026-07-05", "dayCount": 3, "needBridgeDay": false }

// AvailableCountries — an ARRAY of:
{ "countryCode": "AD", "name": "Andorra" }
```

## Gotchas

- `counties: null` means **nationwide**; otherwise it lists ISO-3166-2 region codes
  (`["US-AL", …]`) and the holiday is regional — say so in the UI rather than presenting a
  regional day as national.
- `global: false` marks the same thing at a glance; `types` can also be `Bank`, `School`,
  `Optional`, `Observance` — filter to `Public` for a "days off" widget unless asked.
- An unsupported country code answers **404** (returned, not thrown) — offer the
  `AvailableCountries` list when that happens.
- Dates are plain `YYYY-MM-DD` local dates — compare as strings against a `YYYY-MM-DD` of
  "today", never through `Date` timezone math.

## Limits

Keyless and free; the data changes rarely — `cacheSeconds: 300` (the max the proxy honors)
and no polling.
