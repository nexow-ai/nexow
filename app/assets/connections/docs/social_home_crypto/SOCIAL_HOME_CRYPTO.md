# Facebook, Instagram, Home Assistant, CoinGecko, DefiLlama and Uniswap (read-only)

Every venue here only reads. Nothing can be posted, commented, switched on,
called, swapped or withdrawn.

## Facebook (`provider: 'facebook'`)

Use a **Page access token**, or a user token with `pages_read_engagement` and
`pages_show_list`, from the user's own Meta app. The Page ID is optional; it
becomes the default feed channel.

**Feed:** `ctx.data.feed({ provider: 'facebook', channel: '<pageId>', limit: 25 })`.
Each post carries `likes` (reactions), `replies` (comments) and `reposts`
(shares).

**Graph GETs** through `ctx.data.venueGet({ provider: 'facebook', path, params })`:
- `/me/accounts`: the Pages you manage.
- `/<pageId>` with `fields: 'name,fan_count,followers_count'`.
- `/<pageId>/insights` with `metric`, `period`.
- `/<igBusinessId>/media`.

## Instagram (`provider: 'instagram'`)

Use a long-lived **Instagram user access token** (Instagram API with Instagram
Login) of a professional (Business or Creator) account.

**Feed:** `ctx.data.feed({ provider: 'instagram', limit: 25 })` returns the
account's posts with likes, comments and media URLs.

**Graph GETs:**
- `/me` with `fields: 'user_id,username,followers_count,media_count'`.
- `/me/media`.
- `/<mediaId>/insights` (`metric: 'reach,saved,shares'`).
- `/me/insights`.

## Home Assistant (`provider: 'home_assistant'`)

You need:
- the instance's **public https URL** (Nabu Casa `*.ui.nabu.casa` or your own
  domain). Local addresses such as `192.168.x.x` or `homeassistant.local` are
  refused, because they cannot be reached from the cloud;
- a **long-lived access token**: Profile → Security.

| Read | Path |
| --- | --- |
| All entities | `/api/states` |
| One entity | `/api/states/<entity_id>` |
| History | `/api/history/period/<ISO start>` (`filter_entity_id`, `end_time`, `minimal_response`) |
| Logbook | `/api/logbook/<ISO start>` |
| Calendars | `/api/calendars`, `/api/calendars/<entity>` (`start`, `end`) |

Calling services, firing events and changing states are POSTs and are refused.

## CoinGecko (`provider: 'coingecko'`)

**Keyless** on the public API. Add a **Demo** key (free) for higher limits, or
choose **Pro** with a Pro key.

| Read | Path, params |
| --- | --- |
| Prices | `/api/v3/simple/price` (`ids`, `vs_currencies`, `include_24hr_change`) |
| Markets | `/api/v3/coins/markets` (`vs_currency`, `order`, `per_page`, `page`) |
| History | `/api/v3/coins/<id>/market_chart` (`vs_currency`, `days`) |
| OHLC | `/api/v3/coins/<id>/ohlc` (`vs_currency`, `days`) |
| Search ids | `/api/v3/search` (`query`) |
| Trending | `/api/v3/search/trending` |
| Global | `/api/v3/global` |

## DefiLlama (`provider: 'defillama'`)

Keyless. The `/coins`, `/stablecoins` and `/yields` path prefixes route to
DefiLlama's own hosts.

| Read | Path |
| --- | --- |
| TVL | `/protocols`, `/protocol/<slug>`, `/v2/chains`, `/v2/historicalChainTvl/<chain>` |
| Volume and fees | `/overview/dexs`, `/overview/fees` (`excludeTotalDataChart: 'true'`) |
| Prices | `/coins/prices/current/<chain:address,coingecko:id>`, `/coins/chart/<coins>` (`period`, `span`) |
| Stablecoins | `/stablecoins/stablecoins` (`includePrices: 'true'`) |
| Yields | `/yields/pools` |

## Uniswap (`provider: 'uniswap'`)

Connect with **any public 0x address**. There is no key, and the connection is
watch-only. It reads the address's Uniswap **v3** liquidity positions on-chain
on Ethereum, Arbitrum, OP Mainnet, Polygon and Base (all of them, or one).

- `ctx.data.venueGet({ provider: 'uniswap', path: '/positions' })` returns, per
  position: `{ chain, tokenId, pair, feeTier, token0 { symbol, amount, price },
  token1, tickLower, tickUpper, inRange, usd }`.
- `ctx.data.account()` / `positions()` return the underlying tokens, merged
  across positions and valued in USD.

Notes:
- Prices come from DefiLlama; a token it doesn't price counts as 0 USD.
- Fees earned since the last collect are not included.
- Closed positions (no liquidity) are skipped.
- At most 50 positions are read per network.
