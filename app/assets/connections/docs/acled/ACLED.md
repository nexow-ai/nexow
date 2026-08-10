# ACLED

Armed Conflict Location & Event Data — systematically coded political violence, conflict
and protest events worldwide since 1997, each with coordinates, date, actors, event type
and fatalities.

Keyed: register free at <https://acleddata.com/register/> and connect the venue. Unlike
the keyless venues, ACLED is read through `ctx.data.venueGet` — the key is attached
server-side and never reaches widget code.

Use ACLED when the request is about conflict/violence specifically **and completeness
matters**. `wikidata` has the notable incidents someone wrote an article about; ACLED has
the systematic coded record, including the thousands of events that never got an article.

## Reading

```js
const res = await ctx.data.venueGet({
  provider: 'acled',
  path: '/acled/read',
  params: {
    country: 'Nigeria',
    event_date: '2020-01-01|2024-12-31',
    event_date_where: 'BETWEEN',
    event_type: 'Explosions/Remote violence',
    limit: 5000
  }
})
```

Returns `{ success, count, data: [ … ] }`. Each row carries:

| Field | Notes |
|---|---|
| `event_date` | `YYYY-MM-DD` |
| `event_type` / `sub_event_type` | see the list below |
| `actor1` / `actor2` | the parties involved |
| `country`, `admin1`, `location` | place names |
| `latitude`, `longitude` | **strings** — `Number()` them before plotting |
| `fatalities` | also a string |
| `notes` | a prose description of the event, good popup content |
| `source` | the reporting source |

## Filtering — not optional

An unfiltered read is millions of rows and will exceed the response cap. Always constrain
by country/region **and** date.

- `event_date: '2020-01-01|2024-12-31'` with `event_date_where: 'BETWEEN'` for a range.
  Without `event_date_where`, the value is treated as an exact match.
- Any field can be filtered, and any field takes a `<field>_where` companion
  (`=`, `LIKE`, `BETWEEN`, `>`, `<`).
- `limit: 0` returns everything the filter matches — safe only once the filter is
  genuinely narrow.
- Page with `page: 1, 2, 3 …` (500 rows per page by default).

## Event types

`Battles`, `Explosions/Remote violence`, `Violence against civilians`, `Protests`,
`Riots`, `Strategic developments`. Filter on the parent `event_type` unless you need a
specific `sub_event_type` — the sub-types are numerous and vary by parent.

## Plotting

```js
const points = (res.data ?? [])
  .map((r) => ({ ...r, lat: Number(r.latitude), lng: Number(r.longitude), deaths: Number(r.fatalities) || 0 }))
  .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng))
```

The string-typed coordinates are the usual bug: `L.marker([r.latitude, r.longitude])`
appears to work and silently places every marker at `[0, 0]`.

At country scale this is routinely tens of thousands of points — cluster them
(`leaflet.markercluster`) rather than adding raw markers.

## Attribution

ACLED's terms require attribution wherever the data is displayed. Put
"Source: ACLED (acleddata.com)" in the widget UI, the same way `ctx.map.attribution` is
required on a tile layer.
