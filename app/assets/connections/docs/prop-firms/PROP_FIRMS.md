# Prop firms → connector

Prop firms do **not** expose their own APIs. Each one resells evaluation and
funded accounts on a trading platform, and that platform is what Nexow connects
to. To read a prop account, find the platform it runs on and use that
platform's connector. Platform lists change often; the trader's firm dashboard
is the ground truth. Snapshot compiled December 2026 from the platforms' own
docs plus 2026 comparison sources.

## Connector status for prop accounts

| Platform | Nexow connector | Works with prop accounts? |
| --- | --- | --- |
| TopstepX (ProjectX) | `topstepx` | **Yes** — username + API key (paid ProjectX API add-on). |
| MetaTrader 4/5 | `metaapi` | **Yes** — via MetaApi (paid per account); investor password is enough. |
| cTrader | `ctrader` | **Yes** — user's own free Open API app + cTID authorization. |
| TradeLocker | `tradelocker` | **Yes** — platform login (e-mail, password, server). |
| Match-Trader | `match_trader` | **Yes, if the firm leaves the Platform API on.** |
| DXtrade | `dxtrade` | **Yes, if the firm enables REST access.** |
| Tradovate / NinjaTrader | `tradovate` | **No.** Tradovate gives API keys only to live funded brokerage accounts (≥ $1,000 + API add-on); prop and evaluation accounts are excluded. Reading them needs Tradovate **OAuth** with a partner app that Nexow itself must register. |
| Rithmic | `rithmic` | **Not yet.** The credentials are the prop login, but Rithmic requires an app name approved after its conformance test, which Nexow must obtain. |

## Futures firms

| Firm | Platforms | Readable in Nexow today |
| --- | --- | --- |
| Topstep | TopstepX, also Tradovate / NinjaTrader / Rithmic routes | TopstepX accounts → `topstepx` |
| Apex Trader Funding | Tradovate, Rithmic | No (see above) |
| Lucid Trading | Tradovate, Rithmic (its ProjectX platform closed in 2026) | No |
| MyFundedFutures | Not confirmed by a public source — check the firm dashboard; if it is Tradovate or Rithmic, same answer | No |
| Take Profit Trader | Tradovate, Rithmic | No |
| Tradeify | Tradovate, Rithmic (ProjectX closed) | No |
| Bulenox | Rithmic | No |
| Alpha Futures | Tradovate (ProjectX closed) | No |
| Earn2Trade, Elite Trader Funding, FundedNext Futures, Phidias, TradeDay, Top One Futures, Legends Trading, Funded Futures Network, BluSky, E8 Futures, Purdia | Tradovate and/or Rithmic | No |

## Forex / CFD firms

| Firm | Platforms (most cited) | Connectors |
| --- | --- | --- |
| FTMO | MT4, MT5, cTrader, DXtrade | `metaapi`, `ctrader`, `dxtrade` |
| FundedNext | MT4, MT5, cTrader, Match-Trader | `metaapi`, `ctrader`, `match_trader` |
| The5ers | MT5, cTrader | `metaapi`, `ctrader` |
| FundingPips | MT5, cTrader, Match-Trader, TradeLocker | `metaapi`, `ctrader`, `match_trader`, `tradelocker` |
| E8 Markets | MT5, cTrader, Match-Trader, TradeLocker | `metaapi`, `ctrader`, `match_trader`, `tradelocker` |
| Alpha Capital Group | MT5, cTrader, TradeLocker, DXtrade | `metaapi`, `ctrader`, `tradelocker`, `dxtrade` |
| Blue Guardian | MT5, Match-Trader, TradeLocker | `metaapi`, `match_trader`, `tradelocker` |
| FXIFY | MT4, MT5, DXtrade | `metaapi`, `dxtrade` |
| Others on MT4/MT5 (Maven, Goat Funded Trader, Funding Traders, Instant Funding, BrightFunded…) | MT4 / MT5 | `metaapi` |

US clients often get fewer platforms (usually Match-Trader or TradeLocker).

## What no connector gives

Firm rules (daily loss limit, max/trailing drawdown, profit target, phase,
payout eligibility) are **not** exposed by any platform API (DXtrade's optional
drawdown fields are the only exception). A widget that shows them must take the
rule values from the user, never invent them.
