# OANDA REST API v20

Local reference for the [OANDA v20 REST API](https://developer.oanda.com/rest-live-v20/). Derived from the official documentation and cleaned for offline use in Nexow.

v20 definitions and endpoints live under [`v2/`](v2/definitions/). ForexLabs analytics docs are under [`forexlabs/`](forexlabs/FOREXLABS.md).

## Overview

The OANDA v20 API is organized around **Accounts**. Most resources live under `/v3/accounts/{accountID}/` and require a bearer token in the `Authorization` header.

| Environment | REST base URL | Streaming base URL |
| --- | --- | --- |
| Live | `https://api-fxtrade.oanda.com` | `https://stream-fxtrade.oanda.com` |
| Practice | `https://api-fxpractice.oanda.com` | `https://stream-fxpractice.oanda.com` |

Streaming endpoints (pricing and transaction streams) use the streaming base URL. All other endpoints use the REST base URL.

Cross-references in the docs use **local links first**, then an [OANDA](https://developer.oanda.com/rest-live-v20/) link to the official anchor.

## Definitions

JSON schema types, enums, and primitives. See [v2/definitions/](v2/definitions/).

| Document | Types | Description |
| --- | ---: | --- |
| [Account](v2/definitions/Account.md) | 14 | Account identity, full/summary state, margin, financing, and user attributes. |
| [Instrument](v2/definitions/Instrument.md) | 5 | Candlestick granularities, OHLC data structures, and candle responses. |
| [Order](v2/definitions/Order.md) | 33 | All order types (market, limit, stop, TP/SL), request payloads, and order enums. |
| [Position](v2/definitions/Position.md) | 3 | Per-instrument position aggregation with long/short sides. |
| [Pricing](v2/definitions/Pricing.md) | 6 | Live prices, heartbeats, home-currency conversion, and candle specifications. |
| [PricingCommon](v2/definitions/PricingCommon.md) | 2 | Shared price bucket primitives used in bid/ask ladders. |
| [Primitives](v2/definitions/Primitives.md) | 19 | Core types: instruments, currencies, datetimes, financing, and conversion factors. |
| [Trade](v2/definitions/Trade.md) | 8 | Open/closed trade representation, trade state, and calculated trade state. |
| [Transaction](v2/definitions/Transaction.md) | 78 | Every transaction type (fills, order lifecycle, financing, margin calls) and client extensions. |

<details>
<summary>All definition types by document</summary>

### Account

- [AccountID](v2/definitions/Account.md#accountid)
- [Account](v2/definitions/Account.md#account)
- [AccountChangesState](v2/definitions/Account.md#accountchangesstate)
- [AccountProperties](v2/definitions/Account.md#accountproperties)
- [GuaranteedStopLossOrderParameters](v2/definitions/Account.md#guaranteedstoplossorderparameters)
- [GuaranteedStopLossOrderMode](v2/definitions/Account.md#guaranteedstoplossordermode)
- [GuaranteedStopLossOrderMutability](v2/definitions/Account.md#guaranteedstoplossordermutability)
- [AccountSummary](v2/definitions/Account.md#accountsummary)
- [AccumulatedAccountState](v2/definitions/Account.md#accumulatedaccountstate)
- [CalculatedAccountState](v2/definitions/Account.md#calculatedaccountstate)
- [AccountChanges](v2/definitions/Account.md#accountchanges)
- [AccountFinancingMode](v2/definitions/Account.md#accountfinancingmode)
- [UserAttributes](v2/definitions/Account.md#userattributes)
- [PositionAggregationMode](v2/definitions/Account.md#positionaggregationmode)

### Instrument

- [CandlestickGranularity](v2/definitions/Instrument.md#candlestickgranularity)
- [WeeklyAlignment](v2/definitions/Instrument.md#weeklyalignment)
- [Candlestick](v2/definitions/Instrument.md#candlestick)
- [CandlestickData](v2/definitions/Instrument.md#candlestickdata)
- [CandlestickResponse](v2/definitions/Instrument.md#candlestickresponse)

### Order

- [Order](v2/definitions/Order.md#order)
- [MarketOrder](v2/definitions/Order.md#marketorder)
- [FixedPriceOrder](v2/definitions/Order.md#fixedpriceorder)
- [LimitOrder](v2/definitions/Order.md#limitorder)
- [StopOrder](v2/definitions/Order.md#stoporder)
- [MarketIfTouchedOrder](v2/definitions/Order.md#marketiftouchedorder)
- [TakeProfitOrder](v2/definitions/Order.md#takeprofitorder)
- [StopLossOrder](v2/definitions/Order.md#stoplossorder)
- [GuaranteedStopLossOrder](v2/definitions/Order.md#guaranteedstoplossorder)
- [TrailingStopLossOrder](v2/definitions/Order.md#trailingstoplossorder)
- [OrderRequest](v2/definitions/Order.md#orderrequest)
- [MarketOrderRequest](v2/definitions/Order.md#marketorderrequest)
- [LimitOrderRequest](v2/definitions/Order.md#limitorderrequest)
- [StopOrderRequest](v2/definitions/Order.md#stoporderrequest)
- [MarketIfTouchedOrderRequest](v2/definitions/Order.md#marketiftouchedorderrequest)
- [TakeProfitOrderRequest](v2/definitions/Order.md#takeprofitorderrequest)
- [StopLossOrderRequest](v2/definitions/Order.md#stoplossorderrequest)
- [GuaranteedStopLossOrderRequest](v2/definitions/Order.md#guaranteedstoplossorderrequest)
- [TrailingStopLossOrderRequest](v2/definitions/Order.md#trailingstoplossorderrequest)
- [OrderID](v2/definitions/Order.md#orderid)
- [OrderType](v2/definitions/Order.md#ordertype)
- [CancellableOrderType](v2/definitions/Order.md#cancellableordertype)
- [OrderState](v2/definitions/Order.md#orderstate)
- [OrderStateFilter](v2/definitions/Order.md#orderstatefilter)
- [OrderIdentifier](v2/definitions/Order.md#orderidentifier)
- [OrderSpecifier](v2/definitions/Order.md#orderspecifier)
- [TimeInForce](v2/definitions/Order.md#timeinforce)
- [OrderPositionFill](v2/definitions/Order.md#orderpositionfill)
- [OrderTriggerCondition](v2/definitions/Order.md#ordertriggercondition)
- [DynamicOrderState](v2/definitions/Order.md#dynamicorderstate)
- [UnitsAvailableDetails](v2/definitions/Order.md#unitsavailabledetails)
- [UnitsAvailable](v2/definitions/Order.md#unitsavailable)
- [GuaranteedStopLossOrderEntryData](v2/definitions/Order.md#guaranteedstoplossorderentrydata)

### Position

- [Position](v2/definitions/Position.md#position)
- [PositionSide](v2/definitions/Position.md#positionside)
- [CalculatedPositionState](v2/definitions/Position.md#calculatedpositionstate)

### Pricing

- [ClientPrice](v2/definitions/Pricing.md#clientprice)
- [PriceStatus](v2/definitions/Pricing.md#pricestatus)
- [QuoteHomeConversionFactors](v2/definitions/Pricing.md#quotehomeconversionfactors)
- [HomeConversions](v2/definitions/Pricing.md#homeconversions)
- [PricingHeartbeat](v2/definitions/Pricing.md#pricingheartbeat)
- [CandleSpecification](v2/definitions/Pricing.md#candlespecification)

### PricingCommon

- [PriceValue](v2/definitions/PricingCommon.md#pricevalue)
- [PriceBucket](v2/definitions/PricingCommon.md#pricebucket)

### Primitives

- [DecimalNumber](v2/definitions/Primitives.md#decimalnumber)
- [AccountUnits](v2/definitions/Primitives.md#accountunits)
- [Currency](v2/definitions/Primitives.md#currency)
- [Tag](v2/definitions/Primitives.md#tag)
- [InstrumentName](v2/definitions/Primitives.md#instrumentname)
- [InstrumentType](v2/definitions/Primitives.md#instrumenttype)
- [DayOfWeek](v2/definitions/Primitives.md#dayofweek)
- [FinancingDayOfWeek](v2/definitions/Primitives.md#financingdayofweek)
- [InstrumentFinancing](v2/definitions/Primitives.md#instrumentfinancing)
- [Instrument](v2/definitions/Primitives.md#instrument)
- [DateTime](v2/definitions/Primitives.md#datetime)
- [AcceptDatetimeFormat](v2/definitions/Primitives.md#acceptdatetimeformat)
- [InstrumentCommission](v2/definitions/Primitives.md#instrumentcommission)
- [GuaranteedStopLossOrderModeForInstrument](v2/definitions/Primitives.md#guaranteedstoplossordermodeforinstrument)
- [GuaranteedStopLossOrderLevelRestriction](v2/definitions/Primitives.md#guaranteedstoplossorderlevelrestriction)
- [Direction](v2/definitions/Primitives.md#direction)
- [PricingComponent](v2/definitions/Primitives.md#pricingcomponent)
- [ConversionFactor](v2/definitions/Primitives.md#conversionfactor)
- [HomeConversionFactors](v2/definitions/Primitives.md#homeconversionfactors)

### Trade

- [TradeID](v2/definitions/Trade.md#tradeid)
- [TradeState](v2/definitions/Trade.md#tradestate)
- [TradeStateFilter](v2/definitions/Trade.md#tradestatefilter)
- [TradeSpecifier](v2/definitions/Trade.md#tradespecifier)
- [Trade](v2/definitions/Trade.md#trade)
- [TradeSummary](v2/definitions/Trade.md#tradesummary)
- [CalculatedTradeState](v2/definitions/Trade.md#calculatedtradestate)
- [TradePL](v2/definitions/Trade.md#tradepl)

### Transaction

- [Transaction](v2/definitions/Transaction.md#transaction)
- [CreateTransaction](v2/definitions/Transaction.md#createtransaction)
- [CloseTransaction](v2/definitions/Transaction.md#closetransaction)
- [ReopenTransaction](v2/definitions/Transaction.md#reopentransaction)
- [ClientConfigureTransaction](v2/definitions/Transaction.md#clientconfiguretransaction)
- [ClientConfigureRejectTransaction](v2/definitions/Transaction.md#clientconfigurerejecttransaction)
- [TransferFundsTransaction](v2/definitions/Transaction.md#transferfundstransaction)
- [TransferFundsRejectTransaction](v2/definitions/Transaction.md#transferfundsrejecttransaction)
- [MarketOrderTransaction](v2/definitions/Transaction.md#marketordertransaction)
- [MarketOrderRejectTransaction](v2/definitions/Transaction.md#marketorderrejecttransaction)
- [FixedPriceOrderTransaction](v2/definitions/Transaction.md#fixedpriceordertransaction)
- [LimitOrderTransaction](v2/definitions/Transaction.md#limitordertransaction)
- [LimitOrderRejectTransaction](v2/definitions/Transaction.md#limitorderrejecttransaction)
- [StopOrderTransaction](v2/definitions/Transaction.md#stopordertransaction)
- [StopOrderRejectTransaction](v2/definitions/Transaction.md#stoporderrejecttransaction)
- [MarketIfTouchedOrderTransaction](v2/definitions/Transaction.md#marketiftouchedordertransaction)
- [MarketIfTouchedOrderRejectTransaction](v2/definitions/Transaction.md#marketiftouchedorderrejecttransaction)
- [TakeProfitOrderTransaction](v2/definitions/Transaction.md#takeprofitordertransaction)
- [TakeProfitOrderRejectTransaction](v2/definitions/Transaction.md#takeprofitorderrejecttransaction)
- [StopLossOrderTransaction](v2/definitions/Transaction.md#stoplossordertransaction)
- [StopLossOrderRejectTransaction](v2/definitions/Transaction.md#stoplossorderrejecttransaction)
- [GuaranteedStopLossOrderTransaction](v2/definitions/Transaction.md#guaranteedstoplossordertransaction)
- [GuaranteedStopLossOrderRejectTransaction](v2/definitions/Transaction.md#guaranteedstoplossorderrejecttransaction)
- [TrailingStopLossOrderTransaction](v2/definitions/Transaction.md#trailingstoplossordertransaction)
- [TrailingStopLossOrderRejectTransaction](v2/definitions/Transaction.md#trailingstoplossorderrejecttransaction)
- [OrderFillTransaction](v2/definitions/Transaction.md#orderfilltransaction)
- [OrderCancelTransaction](v2/definitions/Transaction.md#ordercanceltransaction)
- [OrderCancelRejectTransaction](v2/definitions/Transaction.md#ordercancelrejecttransaction)
- [OrderClientExtensionsModifyTransaction](v2/definitions/Transaction.md#orderclientextensionsmodifytransaction)
- [OrderClientExtensionsModifyRejectTransaction](v2/definitions/Transaction.md#orderclientextensionsmodifyrejecttransaction)
- [TradeClientExtensionsModifyTransaction](v2/definitions/Transaction.md#tradeclientextensionsmodifytransaction)
- [TradeClientExtensionsModifyRejectTransaction](v2/definitions/Transaction.md#tradeclientextensionsmodifyrejecttransaction)
- [MarginCallEnterTransaction](v2/definitions/Transaction.md#margincallentertransaction)
- [MarginCallExtendTransaction](v2/definitions/Transaction.md#margincallextendtransaction)
- [MarginCallExitTransaction](v2/definitions/Transaction.md#margincallexittransaction)
- [DelayedTradeClosureTransaction](v2/definitions/Transaction.md#delayedtradeclosuretransaction)
- [DailyFinancingTransaction](v2/definitions/Transaction.md#dailyfinancingtransaction)
- [DividendAdjustmentTransaction](v2/definitions/Transaction.md#dividendadjustmenttransaction)
- [ResetResettablePLTransaction](v2/definitions/Transaction.md#resetresettablepltransaction)
- [TransactionID](v2/definitions/Transaction.md#transactionid)
- [TransactionType](v2/definitions/Transaction.md#transactiontype)
- [FundingReason](v2/definitions/Transaction.md#fundingreason)
- [MarketOrderReason](v2/definitions/Transaction.md#marketorderreason)
- [FixedPriceOrderReason](v2/definitions/Transaction.md#fixedpriceorderreason)
- [LimitOrderReason](v2/definitions/Transaction.md#limitorderreason)
- [StopOrderReason](v2/definitions/Transaction.md#stoporderreason)
- [MarketIfTouchedOrderReason](v2/definitions/Transaction.md#marketiftouchedorderreason)
- [TakeProfitOrderReason](v2/definitions/Transaction.md#takeprofitorderreason)
- [StopLossOrderReason](v2/definitions/Transaction.md#stoplossorderreason)
- [GuaranteedStopLossOrderReason](v2/definitions/Transaction.md#guaranteedstoplossorderreason)
- [TrailingStopLossOrderReason](v2/definitions/Transaction.md#trailingstoplossorderreason)
- [OrderFillReason](v2/definitions/Transaction.md#orderfillreason)
- [OrderCancelReason](v2/definitions/Transaction.md#ordercancelreason)
- [OpenTradeDividendAdjustment](v2/definitions/Transaction.md#opentradedividendadjustment)
- [ClientID](v2/definitions/Transaction.md#clientid)
- [ClientTag](v2/definitions/Transaction.md#clienttag)
- [ClientComment](v2/definitions/Transaction.md#clientcomment)
- [ClientExtensions](v2/definitions/Transaction.md#clientextensions)
- [TakeProfitDetails](v2/definitions/Transaction.md#takeprofitdetails)
- [StopLossDetails](v2/definitions/Transaction.md#stoplossdetails)
- [GuaranteedStopLossDetails](v2/definitions/Transaction.md#guaranteedstoplossdetails)
- [TrailingStopLossDetails](v2/definitions/Transaction.md#trailingstoplossdetails)
- [TradeOpen](v2/definitions/Transaction.md#tradeopen)
- [TradeReduce](v2/definitions/Transaction.md#tradereduce)
- [MarketOrderTradeClose](v2/definitions/Transaction.md#marketordertradeclose)
- [MarketOrderMarginCloseout](v2/definitions/Transaction.md#marketordermargincloseout)
- [MarketOrderMarginCloseoutReason](v2/definitions/Transaction.md#marketordermargincloseoutreason)
- [MarketOrderDelayedTradeClose](v2/definitions/Transaction.md#marketorderdelayedtradeclose)
- [MarketOrderPositionCloseout](v2/definitions/Transaction.md#marketorderpositioncloseout)
- [LiquidityRegenerationSchedule](v2/definitions/Transaction.md#liquidityregenerationschedule)
- [LiquidityRegenerationScheduleStep](v2/definitions/Transaction.md#liquidityregenerationschedulestep)
- [OpenTradeFinancing](v2/definitions/Transaction.md#opentradefinancing)
- [PositionFinancing](v2/definitions/Transaction.md#positionfinancing)
- [RequestID](v2/definitions/Transaction.md#requestid)
- [ClientRequestID](v2/definitions/Transaction.md#clientrequestid)
- [TransactionRejectReason](v2/definitions/Transaction.md#transactionrejectreason)
- [TransactionFilter](v2/definitions/Transaction.md#transactionfilter)
- [TransactionHeartbeat](v2/definitions/Transaction.md#transactionheartbeat)

</details>

## Endpoints

HTTP operations with request parameters, response schemas, and curl examples. See [v2/endpoints/](v2/endpoints/).

| Document | Routes | Description |
| --- | ---: | --- |
| [Account](v2/endpoints/Account.md) | 6 | List accounts, fetch details/summary, instruments, configuration, and poll for changes. |
| [Order](v2/endpoints/Order.md) | 7 | Create, list, replace, cancel orders and update client extensions. |
| [Position](v2/endpoints/Position.md) | 4 | List positions, fetch per-instrument details, and close out positions. |
| [Pricing](v2/endpoints/Pricing.md) | 4 | Latest/historical candles, snapshot pricing, and live price stream. |
| [Trade](v2/endpoints/Trade.md) | 6 | List/open trades, close partially or fully, manage dependent orders and extensions. |
| [Transaction](v2/endpoints/Transaction.md) | 5 | Query transaction history by time, ID range, or real-time stream. |

**32 endpoints** across 6 resource groups.

<details>
<summary>All endpoints by resource</summary>

### Account

- `GET /v3/accounts` — Get a list of all Accounts authorized for the provided token. ([doc](v2/endpoints/Account.md#get-v3accounts))
- `GET /v3/accounts/{accountID}` — Get the full details for a single Account that a client has access to. Full pending Order, open Trade and open Position representations are provided. ([doc](v2/endpoints/Account.md#get-v3accountsaccountid))
- `GET /v3/accounts/{accountID}/summary` — Get a summary for a single Account that a client has access to. ([doc](v2/endpoints/Account.md#get-v3accountsaccountidsummary))
- `GET /v3/accounts/{accountID}/instruments` — Get the list of tradeable instruments for the given Account. The list of tradeable instruments is dependent on the regulatory division that the Account is located in, thus should be the same for all Accounts owned by a single user. ([doc](v2/endpoints/Account.md#get-v3accountsaccountidinstruments))
- `PATCH /v3/accounts/{accountID}/configuration` — Set the client-configurable portions of an Account. ([doc](v2/endpoints/Account.md#patch-v3accountsaccountidconfiguration))
- `GET /v3/accounts/{accountID}/changes` — Endpoint used to poll an Account for its current state and changes since a specified TransactionID. ([doc](v2/endpoints/Account.md#get-v3accountsaccountidchanges))

### Order

- `POST /v3/accounts/{accountID}/orders` — Create an Order for an Account ([doc](v2/endpoints/Order.md#post-v3accountsaccountidorders))
- `GET /v3/accounts/{accountID}/orders` — Get a list of Orders for an Account ([doc](v2/endpoints/Order.md#get-v3accountsaccountidorders))
- `GET /v3/accounts/{accountID}/pendingOrders` — List all pending Orders in an Account ([doc](v2/endpoints/Order.md#get-v3accountsaccountidpendingorders))
- `GET /v3/accounts/{accountID}/orders/{orderSpecifier}` — Get details for a single Order in an Account ([doc](v2/endpoints/Order.md#get-v3accountsaccountidordersorderspecifier))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}` — Replace an Order in an Account by simultaneously cancelling it and creating a replacement Order ([doc](v2/endpoints/Order.md#put-v3accountsaccountidordersorderspecifier))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/cancel` — Cancel a pending Order in an Account ([doc](v2/endpoints/Order.md#put-v3accountsaccountidordersorderspecifiercancel))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/clientExtensions` — Update the Client Extensions for an Order in an Account. Do not set, modify, or delete clientExtensions if your account is associated with MT4. ([doc](v2/endpoints/Order.md#put-v3accountsaccountidordersorderspecifierclientextensions))

### Position

- `GET /v3/accounts/{accountID}/positions` — List all Positions for an Account. The Positions returned are for every instrument that has had a position during the lifetime of the Account. ([doc](v2/endpoints/Position.md#get-v3accountsaccountidpositions))
- `GET /v3/accounts/{accountID}/openPositions` — List all open Positions for an Account. An open Position is a Position in an Account that currently has a Trade opened for it. ([doc](v2/endpoints/Position.md#get-v3accountsaccountidopenpositions))
- `GET /v3/accounts/{accountID}/positions/{instrument}` — Get the details of a single Instrument’s Position in an Account. The Position may be open or not. ([doc](v2/endpoints/Position.md#get-v3accountsaccountidpositionsinstrument))
- `PUT /v3/accounts/{accountID}/positions/{instrument}/close` — Closeout the open Position for a specific instrument in an Account. ([doc](v2/endpoints/Position.md#put-v3accountsaccountidpositionsinstrumentclose))

### Pricing

- `GET /v3/accounts/{accountID}/candles/latest` — Get the most recently completed candles within an Account for specified combinations of instrument, granularity, and price component. ([doc](v2/endpoints/Pricing.md#get-v3accountsaccountidcandleslatest))
- `GET /v3/accounts/{accountID}/pricing` — Get pricing information for a specified list of Instruments within an Account. ([doc](v2/endpoints/Pricing.md#get-v3accountsaccountidpricing))
- `GET /v3/accounts/{accountID}/pricing/stream` — Get a stream of Account Prices starting from when the request is made. This pricing stream does not include every single price created for the Account, but instead will provide at most 4 prices per second (every 250 milliseconds) for each instrument being requested. If more than one price is created for an instrument during the 250 millisecond window, only the price in effect at the end of the window is sent. This means that during periods of rapid price movement, subscribers to this stream will not be sent every price. Pricing windows for different connections to the price stream are not all aligned in the same way (i.e. they are not all aligned to the top of the second). This means that during periods of rapid price movement, different subscribers may observe different prices depending on their alignment. **Note:** This endpoint is served by the streaming URLs. ([doc](v2/endpoints/Pricing.md#get-v3accountsaccountidpricingstream))
- `GET /v3/accounts/{accountID}/instruments/{instrument}/candles` — Fetch candlestick data for an instrument. ([doc](v2/endpoints/Pricing.md#get-v3accountsaccountidinstrumentsinstrumentcandles))

### Trade

- `GET /v3/accounts/{accountID}/trades` — Get a list of Trades for an Account ([doc](v2/endpoints/Trade.md#get-v3accountsaccountidtrades))
- `GET /v3/accounts/{accountID}/openTrades` — Get the list of open Trades for an Account ([doc](v2/endpoints/Trade.md#get-v3accountsaccountidopentrades))
- `GET /v3/accounts/{accountID}/trades/{tradeSpecifier}` — Get the details of a specific Trade in an Account ([doc](v2/endpoints/Trade.md#get-v3accountsaccountidtradestradespecifier))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/close` — Close (partially or fully) a specific open Trade in an Account ([doc](v2/endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierclose))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/clientExtensions` — Update the Client Extensions for a Trade. Do not add, update, or delete the Client Extensions if your account is associated with MT4. ([doc](v2/endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierclientextensions))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/orders` — Create, replace and cancel a Trade’s dependent Orders (Take Profit, Stop Loss and Trailing Stop Loss) through the Trade itself ([doc](v2/endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierorders))

### Transaction

- `GET /v3/accounts/{accountID}/transactions` — Get a list of Transactions pages that satisfy a time-based Transaction query. ([doc](v2/endpoints/Transaction.md#get-v3accountsaccountidtransactions))
- `GET /v3/accounts/{accountID}/transactions/{transactionID}` — Get the details of a single Account Transaction. ([doc](v2/endpoints/Transaction.md#get-v3accountsaccountidtransactionstransactionid))
- `GET /v3/accounts/{accountID}/transactions/idrange` — Get a range of Transactions for an Account based on the Transaction IDs. ([doc](v2/endpoints/Transaction.md#get-v3accountsaccountidtransactionsidrange))
- `GET /v3/accounts/{accountID}/transactions/sinceid` — Get a range of Transactions for an Account starting at (but not including) a provided Transaction ID. ([doc](v2/endpoints/Transaction.md#get-v3accountsaccountidtransactionssinceid))
- `GET /v3/accounts/{accountID}/transactions/stream` — Get a stream of Transactions for an Account starting from when the request is made. **Note:** This endpoint is served by the streaming URLs. ([doc](v2/endpoints/Transaction.md#get-v3accountsaccountidtransactionsstream))

</details>

## ForexLabs

Market analytics, economic calendar, sentiment, and third-party signals on the `labs/v1/` path. Separate from the v20 trading API above; same base URLs and bearer token. See [forexlabs/FOREXLABS.md](forexlabs/FOREXLABS.md).

| Document | Routes | Description |
| --- | ---: | --- |
| [ForexLabs](forexlabs/endpoints/ForexLabs.md) | 6 | Calendar, COT, spreads, position ratios, order book (deprecated), Autochartist signals. |

## External references

- [Official OANDA v20 documentation](https://developer.oanda.com/rest-live-v20/)
- [Official ForexLabs documentation (Japanese)](https://developer.oanda.com/docs/jp/v1/forex-labs/)
- [Authentication](https://developer.oanda.com/rest-live-v20/authentication/)
- [Troubleshooting & errors](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/)
- [Sample code](https://developer.oanda.com/rest-live-v20/sample-code/)
