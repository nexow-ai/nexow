# World Bank Open Data

**Keyless** country indicators — GDP, population, inflation, life expectancy and thousands
more, for every country and region, yearly. An **OPEN-DATA** venue: a widget reads it with
`ctx.data.http({ url })` only.

## Endpoint

```
GET https://api.worldbank.org/v2/country/<code>/indicator/<indicator>?format=json&per_page=100&date=2000:2024
```

- `<code>`: ISO-2 or ISO-3, lowercase ok (`us`, `esp`), `all` for every country, or several
  separated by `;` (`us;cn;de`).
- **`format=json` is REQUIRED** — without it the API answers XML.
- `date=2000:2024` bounds years.
- `mrv=N` returns the N most recent rows per country (nulls included — the newest year is
  often unreported).
- `mrnev=N` returns the N most recent **non-empty** rows (the right way to get "current
  GDP": request `mrnev=1` and read `value`). Verified working again 2026-09; it was
  rejected with HTTP 400 for a stretch in 2026-08.

## Response shape (a 2-element array!)

```json
[
  { "page": 1, "pages": 1, "per_page": 100, "total": 25 },
  [
    { "indicator": { "id": "NY.GDP.MKTP.CD", "value": "GDP (current US$)" },
      "country": { "id": "US", "value": "United States" },
      "countryiso3code": "USA", "date": "2023", "value": 27360935000000, "unit": "", "decimal": 0 }
  ]
]
```

- The body is `[metadata, rows]` — read `data[1]`, and guard for `data[1] == null` (an
  unknown indicator returns `[{message:[…]}]` with no second element).
- Rows come **newest year first**; reverse for charts.
- `value` is **often null** (not yet reported) — filter nulls before charting.
- `date` is a year **string** (`"2023"`).

## Common indicator codes

| Code | Meaning |
| --- | --- |
| NY.GDP.MKTP.CD | GDP, current US$ |
| NY.GDP.PCAP.CD | GDP per capita, current US$ |
| NY.GDP.MKTP.KD.ZG | GDP growth, annual % |
| SP.POP.TOTL | Population, total |
| FP.CPI.TOTL.ZG | Inflation, consumer prices, annual % |
| SL.UEM.TOTL.ZS | Unemployment, % of labor force |
| SP.DYN.LE00.IN | Life expectancy at birth, years |
| IT.NET.USER.ZS | Internet users, % of population |

For anything else, probe `https://api.worldbank.org/v2/indicator?format=json&per_page=50&source=2`
or web-search the code — do not guess codes, wrong ones return an error body, and some
older codes (e.g. the classic CO2 series `EN.ATM.CO2E.PC`) have been retired/renamed.

## Countries list

```
GET https://api.worldbank.org/v2/country?format=json&per_page=300
```

Rows include regions/aggregates (`region.value === "Aggregates"`) — filter them out when
building a country picker.

## Limits

Keyless, no hard published quota; data updates a few times a year — cache generously
(`cacheSeconds: 300`, and there is no reason to poll).
