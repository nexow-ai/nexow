## ForexLabs Endpoints

### GET /labs/v1/calendar

Get up to one year of economic calendar information for an instrument. For example, `EUR_USD` returns events related to both EUR and USD. Events include economic indicator releases (with forecast, previous, and actual values) and scheduled news-style events such as central bank meetings and press conferences.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Instrument name to fetch calendar events for. Any tradable instrument may be specified. \[required\] |
| period | query | integer | Period in seconds for which to retrieve calendar data. If the value does not match a valid option, it is rounded to the nearest valid value. \[required\] |

Valid `period` values:

| Seconds | Duration |
| ---: | --- |
| 3600 | 1 hour |
| 43200 | 12 hours |
| 86400 | 1 day |
| 604800 | 1 week |
| 2592000 | 1 month |
| 7776000 | 3 months |
| 15552000 | 6 months |
| 31536000 | 1 year |

#### Responses

##### HTTP 200 – Calendar events returned successfully.

**Response Headers**

- Content-Type: `application/json`

**Response Body (application/json)**

```
[
    {
        "title": "Building Permits",
        "timestamp": 1379507400,
        "unit": "k",
        "currency": "USD",
        "forecast": "910",
        "previous": "954",
        "actual": "926",
        "market": "950"
    },
    {
        "title": "FOMC - Fed Funds Rate",
        "timestamp": 1379527200,
        "unit": "%",
        "currency": "USD",
        "forecast": "0.25",
        "previous": "0.25",
        "actual": "0.25",
        "market": "0.25"
    },
    {
        "title": "Fed Chairman Bernanke holds press conference following FOMC meeting on interest rate policy",
        "timestamp": 1379529000,
        "unit": "",
        "currency": "USD"
    }
]
```

##### Response fields

| Field | Type | Description |
| --- | --- | --- |
| title | string | Event title. |
| timestamp | integer | Event time as a Unix timestamp. |
| unit | string | Unit for `forecast`, `previous`, `actual`, and `market` (e.g. `%` for percent, `k` for thousands). Empty when not applicable. |
| currency | string | Currency associated with the event. |
| forecast | string | Forecast value. |
| previous | string | Value from the previous release of the same event. |
| actual | string | Actual value. Available only after the event occurs. |
| market | string | Value the market expected. |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/calendar?instrument=EUR_USD&period=2592000" \
  -H "Authorization: Bearer <access-token>"
```

---

### GET /labs/v1/historical_position_ratios

Get up to one year of historical position ratios for an instrument. Each snapshot shows the percentage of OANDA client accounts with a net long position at that time, along with the exchange rate.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Instrument name. Supported: `AUD_JPY`, `AUD_USD`, `EUR_AUD`, `EUR_CHF`, `EUR_GBP`, `EUR_JPY`, `EUR_USD`, `GBP_CHF`, `GBP_JPY`, `GBP_USD`, `NZD_USD`, `USD_CAD`, `USD_CHF`, `USD_JPY`, `XAU_USD`, `XAG_USD`. \[required\] |
| period | query | integer | Period in seconds. Rounded to the nearest valid value if not exact. \[required\] |

Valid `period` values:

| Seconds | Duration | Snapshot interval |
| ---: | --- | --- |
| 86400 | 1 day | Every 20 minutes |
| 172800 | 2 days | Every 20 minutes |
| 604800 | 1 week | Every 1 hour |
| 2592000 | 1 month | Every 3 hours |
| 7776000 | 3 months | Every 3 hours |
| 15552000 | 6 months | Every 3 hours |
| 31536000 | 1 year | Every 1 day |

#### Responses

##### HTTP 200 – Position ratio data returned successfully.

**Response Body (application/json)**

```
{
    "data": {
        "EUR_USD": {
            "data": [
                [1382026800, 26.11, 1.3663],
                [1382028001, 26.11, 1.3666],
                [1382029200, 26.11, 1.3662],
                [1382030401, 26.11, 1.3665],
                [1382031600, 26.11, 1.3666]
            ],
            "label": "EUR/USD"
        }
    }
}
```

Each entry in the `data` array is a three-element array:

| Index | Field | Description |
| ---: | --- | --- |
| 0 | timestamp | Unix timestamp of the snapshot. |
| 1 | long position ratio | Percentage of accounts net long (e.g. `45.66` means 45.66%). |
| 2 | exchange rate | Instrument rate at snapshot time. |

| Field | Type | Description |
| --- | --- | --- |
| label | string | Human-readable instrument label (e.g. `EUR/USD`). |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/historical_position_ratios?instrument=EUR_USD&period=86400" \
  -H "Authorization: Bearer <access-token>"
```

---

### GET /labs/v1/spreads

Get up to one year of spread information for an instrument. Data is split into 15-minute intervals; each interval includes time-weighted average, minimum, and maximum spread.

> **Note:** At the time of documentation, spreads returned by this API reflect **OANDA Corporation (US)** spreads only.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Instrument name. Any tradable instrument may be specified. \[required\] |
| period | query | integer | Period in seconds. Rounded to the nearest valid value if not exact. \[required\] |
| unique | query | string | `"0"` returns all spreads even when adjacent intervals have identical values. `"1"` omits duplicate adjacent values to reduce payload size. \[default=`"1"`\] |

Valid `period` values:

| Seconds | Duration |
| ---: | --- |
| 3600 | 1 hour |
| 43200 | 12 hours |
| 86400 | 1 day |
| 604800 | 1 week |
| 2592000 | 1 month |
| 7776000 | 3 months |
| 15552000 | 6 months |
| 31536000 | 1 year |

#### Responses

##### HTTP 200 – Spread data returned successfully.

**Response Body (application/json)**

```
{
    "max": [
        [1381996800, 2.8],
        [1381997700, 2.3],
        [1381998600, 2.1]
    ],
    "min": [
        [1381996800, 0.8],
        [1382001300, 0.7],
        [1382002200, 0.8]
    ],
    "avg": [
        [1381996800, 1.15367],
        [1381997700, 1.15878],
        [1381998600, 1.09433]
    ]
}
```

The response object has three keys — `max`, `min`, and `avg` — each mapping to an array of `[timestamp, spread]` pairs for 15-minute intervals:

| Key | Description |
| --- | --- |
| max | Maximum spread in the 15-minute interval. |
| min | Minimum spread in the 15-minute interval. |
| avg | Time-weighted average spread in the 15-minute interval. |

Each array element:

| Index | Field | Description |
| ---: | --- | --- |
| 0 | timestamp | End time of the 15-minute interval (Unix timestamp). |
| 1 | spread | Spread value for that interval. |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/spreads?instrument=EUR_USD&period=3600" \
  -H "Authorization: Bearer <access-token>"
```

---

### GET /labs/v1/commitments_of_traders

Get up to four years of Commitments of Traders (COT) data published by the US Commodity Futures Trading Commission (CFTC) for IMM currency futures related to the requested instrument.

There is **no `period` parameter** — all available data (up to four years) is returned in a single response.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Instrument name. Supported: `AUD_USD`, `GBP_USD`, `USD_CAD`, `EUR_USD`, `USD_JPY`, `USD_MXN`, `NZD_USD`, `USD_CHF`, `XAU_USD`, `XAG_USD`. \[required\] |

#### Responses

##### HTTP 200 – COT data returned successfully.

**Response Body (application/json)**

```
{
    "EUR_USD": [
        {
            "oi": "179512",
            "ncl": "85915",
            "price": "1.4643725",
            "date": 1199750400,
            "ncs": "34013",
            "unit": "Contracts Of EUR 125,000"
        },
        {
            "oi": "218469",
            "ncl": "63355",
            "price": "1.3044125",
            "date": 1362441600,
            "ncs": "89471",
            "unit": "Contracts Of EUR 125,000"
        }
    ]
}
```

The response is a single key-value pair where the key is the instrument name and the value is an array of weekly COT snapshots.

| Field | Type | Description |
| --- | --- | --- |
| oi | string | Open interest (gross positions). |
| ncl | string | Non-commercial long positions. |
| ncs | string | Non-commercial short positions. |
| price | string | Exchange rate at report date. |
| date | integer | Report date as a Unix timestamp. |
| unit | string | Contract unit (e.g. `Contracts Of EUR 125,000`). |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/commitments_of_traders?instrument=EUR_USD" \
  -H "Authorization: Bearer <access-token>"
```

---

### GET /labs/v1/orderbook_data

Get up to one year of historical OANDA order book snapshots for an instrument. Each snapshot maps price levels to order and position percentages.

> **Deprecated:** OANDA [discontinued order book API access on 2024-09-14](https://help.oanda.jp/oanda/info_and_news/show/30). This endpoint (and the v20 `orderBook` / `positionBook` instrument endpoints) may no longer respond. Documented here for reference.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Instrument name. Supported: `AUD_JPY`, `AUD_USD`, `EUR_AUD`, `EUR_CHF`, `EUR_GBP`, `EUR_JPY`, `EUR_USD`, `GBP_CHF`, `GBP_JPY`, `GBP_USD`, `NZD_USD`, `USD_CAD`, `USD_CHF`, `USD_JPY`, `XAU_USD`, `XAG_USD`. \[required\] |
| period | query | integer | Period in seconds. Rounded to the nearest valid value if not exact. \[required\] |

Valid `period` values:

| Seconds | Duration | Snapshot frequency |
| ---: | --- | --- |
| 3600 | 1 hour | Every 20 minutes |
| 21600 | 6 hours | Every 20 minutes |
| 86400 | 1 day | Every 2 hours |
| 604800 | 1 week | Twice daily (04:00 and 16:00 GMT) |
| 2592000 | 1 month | Once daily (16:00 GMT) |
| 31536000 | 1 year | Once monthly (first day of month, 12:00 GMT) |

#### Responses

##### HTTP 200 – Order book data returned successfully.

**Response Body (application/json)**

```
{
    "1382042401": {
        "rate": 1.3676,
        "price_points": {
            "1.359": {
                "os": 0.638,
                "ps": 0.2173,
                "pl": 0.67,
                "ol": 0.1535
            },
            "1.348": {
                "os": 0.0546,
                "ps": 1.8109,
                "pl": 0.1449,
                "ol": 0.3992
            },
            "1.335": {
                "os": 0.1126,
                "ps": 0.5433,
                "pl": 0.0362,
                "ol": 0.7779
            }
        }
    },
    "1382037600": {
        "rate": 1.3677,
        "price_points": {
            "1.359": {
                "os": 0.638,
                "ps": 0.2173,
                "pl": 0.67,
                "ol": 0.1535
            }
        }
    }
}
```

The response is an object keyed by snapshot Unix timestamps. Each snapshot contains:

| Field | Type | Description |
| --- | --- | --- |
| rate | number | Market rate at snapshot time. |
| price_points | object | Map of price level (string key) to order/position percentages. |

Each price point:

| Field | Description |
| --- | --- |
| os | Percentage of short orders at this level. |
| ol | Percentage of long orders at this level. |
| ps | Percentage of short positions at this level. |
| pl | Percentage of long positions at this level. |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/orderbook_data?instrument=EUR_USD&period=3600" \
  -H "Authorization: Bearer <access-token>"
```

---

### GET /labs/v1/signal/autochartist

Get Autochartist "Our Favourites" signals — chart patterns (wedges, channels, etc.) and key levels (support/resistance). Patterns are updated every 15 minutes.

Chart patterns include upper/lower boundary lines, pattern end time, and a predicted price box. Key levels include a single price level.


#### Request

##### Request Parameters

All query parameters are optional. With no parameters, all current "Our Favourites" patterns and key levels are returned.

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | Bearer token previously obtained by the client \[required\] |
| instrument | query | string | Filter by instrument name. |
| period | query | integer | Period in seconds to search for patterns. |

Valid `period` values:

| Seconds | Duration |
| ---: | --- |
| 14400 | 4 hours |
| 28800 | 8 hours |
| 43200 | 12 hours |
| 86400 | 1 day |
| 604800 | 1 week |

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| quality | query | integer | Minimum chart pattern quality score. Valid: `1` through `10`. |
| type | query | string | Pattern type filter: `chartpattern` (wedges, channels, etc.) or `keylevel` (support/resistance). |
| direction | query | string | Direction filter: `bullish` or `bearish`. |

#### Responses

##### HTTP 200 – Autochartist signals returned successfully.

**Response Body (application/json)**

```
{
    "signals": [
        {
            "id": 123456789,
            "instrument": "EUR_CAD",
            "type": "chartpattern",
            "meta": {
                "completed": 1,
                "scores": {
                    "uniformity": 1,
                    "quality": 5,
                    "breakout": 5,
                    "initialtrend": 7,
                    "clarity": 6
                },
                "probability": 63.09,
                "interval": 60,
                "direction": 1,
                "pattern": "Falling Wedge",
                "length": 35,
                "historicalstats": {
                    "hourofday": {
                        "total": 969,
                        "percent": 55.93,
                        "correct": 542
                    },
                    "pattern": {
                        "total": 2917,
                        "percent": 64.45,
                        "correct": 1880
                    },
                    "symbol": {
                        "total": 390,
                        "percent": 64.36,
                        "correct": 251
                    }
                },
                "trendtype": "Continuation"
            },
            "data": {
                "patternendtime": 1412600400,
                "points": {
                    "resistance": {
                        "x0": 1412298000,
                        "x1": 1412578800,
                        "y0": 1.4146,
                        "y1": 1.40981
                    },
                    "support": {
                        "x0": 1412323200,
                        "x1": 1412589600,
                        "y0": 1.40567,
                        "y1": 1.40452
                    }
                },
                "prediction": {
                    "timefrom": 1412600400,
                    "timeto": 1412784000,
                    "pricehigh": 1.4152,
                    "pricelow": 1.4118
                }
            }
        }
    ],
    "provider": "autochartist"
}
```

##### Top-level fields

| Field | Type | Description |
| --- | --- | --- |
| signals | array | List of signal objects. |
| provider | string | Signal provider name (`autochartist`). |

##### Signal object (common)

| Field | Type | Description |
| --- | --- | --- |
| id | integer | Autochartist pattern ID. |
| instrument | string | Instrument name. |
| type | string | `chartpattern` or `keylevel`. |
| meta | object | Signal metadata (see below). |
| data | object | Pattern geometry and prediction (see below). |

##### `meta` fields

| Field | Type | Description |
| --- | --- | --- |
| completed | integer | `1` if the signal is complete, `0` if still forming. |
| scores | object | Autochartist quality scores (`1`–`10`). Chart patterns include `uniformity`, `quality`, `breakout`, `initialtrend`, `clarity`. Key levels include `quality` only. |
| probability | number | Estimated success probability (max 100). |
| interval | integer | Candlestick granularity in minutes (e.g. `60` = H1, `240` = H4). |
| direction | integer | `1` = bullish, `-1` = bearish. |
| pattern | string | Pattern name (e.g. `Falling Wedge`, `Resistance`). |
| length | integer | Number of candles forming the pattern. |
| historicalstats | object | Historical hit rates by hour-of-day, pattern type, and symbol. Each sub-object has `total`, `percent`, and `correct`. |
| trendtype | string | `Continuation` or `Reversal`. Present for chart patterns only. |
| patterntype | string | `Approaching` or `Breakout`. Present for key levels only. |

##### `data` fields — chart pattern (`type: chartpattern`)

| Field | Type | Description |
| --- | --- | --- |
| patternendtime | integer | Unix timestamp when the pattern completed. |
| points.resistance | object | Resistance line: `x0`, `x1` (timestamps), `y0`, `y1` (prices). |
| points.support | object | Support line: `x0`, `x1` (timestamps), `y0`, `y1` (prices). |
| prediction | object | Price target box. Present when pattern is complete. |

| Field | Type | Description |
| --- | --- | --- |
| prediction.timefrom | integer | Left edge of prediction box (Unix timestamp). |
| prediction.timeto | integer | Right edge of prediction box (Unix timestamp). |
| prediction.pricehigh | number | Top of prediction box. |
| prediction.pricelow | number | Bottom of prediction box. |

##### `data` fields — key level (`type: keylevel`)

```
{
    "id": 123456789,
    "instrument": "SPX500_USD",
    "type": "keylevel",
    "meta": {
        "completed": 1,
        "scores": { "quality": 4 },
        "patterntype": "Approaching",
        "probability": 80.3,
        "interval": 240,
        "direction": 1,
        "pattern": "Resistance",
        "length": 128,
        "historicalstats": {
            "hourofday": { "total": 47, "percent": 70.21, "correct": 33 },
            "pattern": { "total": 640, "percent": 81.56, "correct": 522 },
            "symbol": { "total": 86, "percent": 82.56, "correct": 71 }
        }
    },
    "data": {
        "price": 2002.35,
        "patternendtime": 1412352000,
        "points": {
            "keytime": {
                "1": 1409097600,
                "2": 1411560000,
                "3": 1410494400,
                "4": 1409112000,
                "5": 0,
                "6": 0,
                "7": 0,
                "8": 0,
                "9": 0,
                "10": 0
            }
        },
        "prediction": {
            "timefrom": 1412600400,
            "timeto": 1412784000,
            "timebars": 56,
            "pricehigh": 2003.4152,
            "pricelow": 2002.4118
        }
    }
}
```

| Field | Type | Description |
| --- | --- | --- |
| data.price | number | Key level price. |
| data.patternendtime | integer | Pattern completion timestamp. |
| data.points.keytime | object | Up to 10 Unix timestamps (`"1"`–`"10"`) marking touches of the level. Unused slots are `0`. |
| data.prediction.timebars | integer | Number of candles expected to reach the predicted price after pattern recognition. |

##### curl

```
curl "https://api-fxpractice.oanda.com/labs/v1/signal/autochartist?instrument=EUR_CAD&period=3600" \
  -H "Authorization: Bearer <access-token>"
```
