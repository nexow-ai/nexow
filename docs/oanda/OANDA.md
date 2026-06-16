# OANDA REST API v20

Local reference for the [OANDA v20 REST API](https://developer.oanda.com/rest-live-v20/). Derived from the official documentation and cleaned for offline use in Nexow.

## Overview

The OANDA v20 API is organized around **Accounts**. Most resources live under `/v3/accounts/{accountID}/` and require a bearer token in the `Authorization` header.

| Environment | REST base URL | Streaming base URL |
| --- | --- | --- |
| Live | `https://api-fxtrade.oanda.com` | `https://stream-fxtrade.oanda.com` |
| Practice | `https://api-fxpractice.oanda.com` | `https://stream-fxpractice.oanda.com` |

Streaming endpoints (pricing and transaction streams) use the streaming base URL. All other endpoints use the REST base URL.

Cross-references in the docs use **local links first**, then an [OANDA](https://developer.oanda.com/rest-live-v20/) link to the official anchor.

## Definitions

JSON schema types, enums, and primitives. See [definitions/](definitions/).

| Document | Types | Description |
| --- | ---: | --- |
| [Account](definitions/Account.md) | 14 | Account identity, full/summary state, margin, financing, and user attributes. |
| [Instrument](definitions/Instrument.md) | 5 | Candlestick granularities, OHLC data structures, and candle responses. |
| [Order](definitions/Order.md) | 33 | All order types (market, limit, stop, TP/SL), request payloads, and order enums. |
| [Position](definitions/Position.md) | 3 | Per-instrument position aggregation with long/short sides. |
| [Pricing](definitions/Pricing.md) | 6 | Live prices, heartbeats, home-currency conversion, and candle specifications. |
| [PricingCommon](definitions/PricingCommon.md) | 2 | Shared price bucket primitives used in bid/ask ladders. |
| [Primitives](definitions/Primitives.md) | 19 | Core types: instruments, currencies, datetimes, financing, and conversion factors. |
| [Trade](definitions/Trade.md) | 8 | Open/closed trade representation, trade state, and calculated trade state. |
| [Transaction](definitions/Transaction.md) | 78 | Every transaction type (fills, order lifecycle, financing, margin calls) and client extensions. |

<details>
<summary>All definition types by document</summary>

### Account

- [AccountID](definitions/Account.md#accountid)
- [Account](definitions/Account.md#account)
- [AccountChangesState](definitions/Account.md#accountchangesstate)
- [AccountProperties](definitions/Account.md#accountproperties)
- [GuaranteedStopLossOrderParameters](definitions/Account.md#guaranteedstoplossorderparameters)
- [GuaranteedStopLossOrderMode](definitions/Account.md#guaranteedstoplossordermode)
- [GuaranteedStopLossOrderMutability](definitions/Account.md#guaranteedstoplossordermutability)
- [AccountSummary](definitions/Account.md#accountsummary)
- [AccumulatedAccountState](definitions/Account.md#accumulatedaccountstate)
- [CalculatedAccountState](definitions/Account.md#calculatedaccountstate)
- [AccountChanges](definitions/Account.md#accountchanges)
- [AccountFinancingMode](definitions/Account.md#accountfinancingmode)
- [UserAttributes](definitions/Account.md#userattributes)
- [PositionAggregationMode](definitions/Account.md#positionaggregationmode)

### Instrument

- [CandlestickGranularity](definitions/Instrument.md#candlestickgranularity)
- [WeeklyAlignment](definitions/Instrument.md#weeklyalignment)
- [Candlestick](definitions/Instrument.md#candlestick)
- [CandlestickData](definitions/Instrument.md#candlestickdata)
- [CandlestickResponse](definitions/Instrument.md#candlestickresponse)

### Order

- [Order](definitions/Order.md#order)
- [MarketOrder](definitions/Order.md#marketorder)
- [FixedPriceOrder](definitions/Order.md#fixedpriceorder)
- [LimitOrder](definitions/Order.md#limitorder)
- [StopOrder](definitions/Order.md#stoporder)
- [MarketIfTouchedOrder](definitions/Order.md#marketiftouchedorder)
- [TakeProfitOrder](definitions/Order.md#takeprofitorder)
- [StopLossOrder](definitions/Order.md#stoplossorder)
- [GuaranteedStopLossOrder](definitions/Order.md#guaranteedstoplossorder)
- [TrailingStopLossOrder](definitions/Order.md#trailingstoplossorder)
- [OrderRequest](definitions/Order.md#orderrequest)
- [MarketOrderRequest](definitions/Order.md#marketorderrequest)
- [LimitOrderRequest](definitions/Order.md#limitorderrequest)
- [StopOrderRequest](definitions/Order.md#stoporderrequest)
- [MarketIfTouchedOrderRequest](definitions/Order.md#marketiftouchedorderrequest)
- [TakeProfitOrderRequest](definitions/Order.md#takeprofitorderrequest)
- [StopLossOrderRequest](definitions/Order.md#stoplossorderrequest)
- [GuaranteedStopLossOrderRequest](definitions/Order.md#guaranteedstoplossorderrequest)
- [TrailingStopLossOrderRequest](definitions/Order.md#trailingstoplossorderrequest)
- [OrderID](definitions/Order.md#orderid)
- [OrderType](definitions/Order.md#ordertype)
- [CancellableOrderType](definitions/Order.md#cancellableordertype)
- [OrderState](definitions/Order.md#orderstate)
- [OrderStateFilter](definitions/Order.md#orderstatefilter)
- [OrderIdentifier](definitions/Order.md#orderidentifier)
- [OrderSpecifier](definitions/Order.md#orderspecifier)
- [TimeInForce](definitions/Order.md#timeinforce)
- [OrderPositionFill](definitions/Order.md#orderpositionfill)
- [OrderTriggerCondition](definitions/Order.md#ordertriggercondition)
- [DynamicOrderState](definitions/Order.md#dynamicorderstate)
- [UnitsAvailableDetails](definitions/Order.md#unitsavailabledetails)
- [UnitsAvailable](definitions/Order.md#unitsavailable)
- [GuaranteedStopLossOrderEntryData](definitions/Order.md#guaranteedstoplossorderentrydata)

### Position

- [Position](definitions/Position.md#position)
- [PositionSide](definitions/Position.md#positionside)
- [CalculatedPositionState](definitions/Position.md#calculatedpositionstate)

### Pricing

- [ClientPrice](definitions/Pricing.md#clientprice)
- [PriceStatus](definitions/Pricing.md#pricestatus)
- [QuoteHomeConversionFactors](definitions/Pricing.md#quotehomeconversionfactors)
- [HomeConversions](definitions/Pricing.md#homeconversions)
- [PricingHeartbeat](definitions/Pricing.md#pricingheartbeat)
- [CandleSpecification](definitions/Pricing.md#candlespecification)

### PricingCommon

- [PriceValue](definitions/PricingCommon.md#pricevalue)
- [PriceBucket](definitions/PricingCommon.md#pricebucket)

### Primitives

- [DecimalNumber](definitions/Primitives.md#decimalnumber)
- [AccountUnits](definitions/Primitives.md#accountunits)
- [Currency](definitions/Primitives.md#currency)
- [Tag](definitions/Primitives.md#tag)
- [InstrumentName](definitions/Primitives.md#instrumentname)
- [InstrumentType](definitions/Primitives.md#instrumenttype)
- [DayOfWeek](definitions/Primitives.md#dayofweek)
- [FinancingDayOfWeek](definitions/Primitives.md#financingdayofweek)
- [InstrumentFinancing](definitions/Primitives.md#instrumentfinancing)
- [Instrument](definitions/Primitives.md#instrument)
- [DateTime](definitions/Primitives.md#datetime)
- [AcceptDatetimeFormat](definitions/Primitives.md#acceptdatetimeformat)
- [InstrumentCommission](definitions/Primitives.md#instrumentcommission)
- [GuaranteedStopLossOrderModeForInstrument](definitions/Primitives.md#guaranteedstoplossordermodeforinstrument)
- [GuaranteedStopLossOrderLevelRestriction](definitions/Primitives.md#guaranteedstoplossorderlevelrestriction)
- [Direction](definitions/Primitives.md#direction)
- [PricingComponent](definitions/Primitives.md#pricingcomponent)
- [ConversionFactor](definitions/Primitives.md#conversionfactor)
- [HomeConversionFactors](definitions/Primitives.md#homeconversionfactors)

### Trade

- [TradeID](definitions/Trade.md#tradeid)
- [TradeState](definitions/Trade.md#tradestate)
- [TradeStateFilter](definitions/Trade.md#tradestatefilter)
- [TradeSpecifier](definitions/Trade.md#tradespecifier)
- [Trade](definitions/Trade.md#trade)
- [TradeSummary](definitions/Trade.md#tradesummary)
- [CalculatedTradeState](definitions/Trade.md#calculatedtradestate)
- [TradePL](definitions/Trade.md#tradepl)

### Transaction

- [Transaction](definitions/Transaction.md#transaction)
- [CreateTransaction](definitions/Transaction.md#createtransaction)
- [CloseTransaction](definitions/Transaction.md#closetransaction)
- [ReopenTransaction](definitions/Transaction.md#reopentransaction)
- [ClientConfigureTransaction](definitions/Transaction.md#clientconfiguretransaction)
- [ClientConfigureRejectTransaction](definitions/Transaction.md#clientconfigurerejecttransaction)
- [TransferFundsTransaction](definitions/Transaction.md#transferfundstransaction)
- [TransferFundsRejectTransaction](definitions/Transaction.md#transferfundsrejecttransaction)
- [MarketOrderTransaction](definitions/Transaction.md#marketordertransaction)
- [MarketOrderRejectTransaction](definitions/Transaction.md#marketorderrejecttransaction)
- [FixedPriceOrderTransaction](definitions/Transaction.md#fixedpriceordertransaction)
- [LimitOrderTransaction](definitions/Transaction.md#limitordertransaction)
- [LimitOrderRejectTransaction](definitions/Transaction.md#limitorderrejecttransaction)
- [StopOrderTransaction](definitions/Transaction.md#stopordertransaction)
- [StopOrderRejectTransaction](definitions/Transaction.md#stoporderrejecttransaction)
- [MarketIfTouchedOrderTransaction](definitions/Transaction.md#marketiftouchedordertransaction)
- [MarketIfTouchedOrderRejectTransaction](definitions/Transaction.md#marketiftouchedorderrejecttransaction)
- [TakeProfitOrderTransaction](definitions/Transaction.md#takeprofitordertransaction)
- [TakeProfitOrderRejectTransaction](definitions/Transaction.md#takeprofitorderrejecttransaction)
- [StopLossOrderTransaction](definitions/Transaction.md#stoplossordertransaction)
- [StopLossOrderRejectTransaction](definitions/Transaction.md#stoplossorderrejecttransaction)
- [GuaranteedStopLossOrderTransaction](definitions/Transaction.md#guaranteedstoplossordertransaction)
- [GuaranteedStopLossOrderRejectTransaction](definitions/Transaction.md#guaranteedstoplossorderrejecttransaction)
- [TrailingStopLossOrderTransaction](definitions/Transaction.md#trailingstoplossordertransaction)
- [TrailingStopLossOrderRejectTransaction](definitions/Transaction.md#trailingstoplossorderrejecttransaction)
- [OrderFillTransaction](definitions/Transaction.md#orderfilltransaction)
- [OrderCancelTransaction](definitions/Transaction.md#ordercanceltransaction)
- [OrderCancelRejectTransaction](definitions/Transaction.md#ordercancelrejecttransaction)
- [OrderClientExtensionsModifyTransaction](definitions/Transaction.md#orderclientextensionsmodifytransaction)
- [OrderClientExtensionsModifyRejectTransaction](definitions/Transaction.md#orderclientextensionsmodifyrejecttransaction)
- [TradeClientExtensionsModifyTransaction](definitions/Transaction.md#tradeclientextensionsmodifytransaction)
- [TradeClientExtensionsModifyRejectTransaction](definitions/Transaction.md#tradeclientextensionsmodifyrejecttransaction)
- [MarginCallEnterTransaction](definitions/Transaction.md#margincallentertransaction)
- [MarginCallExtendTransaction](definitions/Transaction.md#margincallextendtransaction)
- [MarginCallExitTransaction](definitions/Transaction.md#margincallexittransaction)
- [DelayedTradeClosureTransaction](definitions/Transaction.md#delayedtradeclosuretransaction)
- [DailyFinancingTransaction](definitions/Transaction.md#dailyfinancingtransaction)
- [DividendAdjustmentTransaction](definitions/Transaction.md#dividendadjustmenttransaction)
- [ResetResettablePLTransaction](definitions/Transaction.md#resetresettablepltransaction)
- [TransactionID](definitions/Transaction.md#transactionid)
- [TransactionType](definitions/Transaction.md#transactiontype)
- [FundingReason](definitions/Transaction.md#fundingreason)
- [MarketOrderReason](definitions/Transaction.md#marketorderreason)
- [FixedPriceOrderReason](definitions/Transaction.md#fixedpriceorderreason)
- [LimitOrderReason](definitions/Transaction.md#limitorderreason)
- [StopOrderReason](definitions/Transaction.md#stoporderreason)
- [MarketIfTouchedOrderReason](definitions/Transaction.md#marketiftouchedorderreason)
- [TakeProfitOrderReason](definitions/Transaction.md#takeprofitorderreason)
- [StopLossOrderReason](definitions/Transaction.md#stoplossorderreason)
- [GuaranteedStopLossOrderReason](definitions/Transaction.md#guaranteedstoplossorderreason)
- [TrailingStopLossOrderReason](definitions/Transaction.md#trailingstoplossorderreason)
- [OrderFillReason](definitions/Transaction.md#orderfillreason)
- [OrderCancelReason](definitions/Transaction.md#ordercancelreason)
- [OpenTradeDividendAdjustment](definitions/Transaction.md#opentradedividendadjustment)
- [ClientID](definitions/Transaction.md#clientid)
- [ClientTag](definitions/Transaction.md#clienttag)
- [ClientComment](definitions/Transaction.md#clientcomment)
- [ClientExtensions](definitions/Transaction.md#clientextensions)
- [TakeProfitDetails](definitions/Transaction.md#takeprofitdetails)
- [StopLossDetails](definitions/Transaction.md#stoplossdetails)
- [GuaranteedStopLossDetails](definitions/Transaction.md#guaranteedstoplossdetails)
- [TrailingStopLossDetails](definitions/Transaction.md#trailingstoplossdetails)
- [TradeOpen](definitions/Transaction.md#tradeopen)
- [TradeReduce](definitions/Transaction.md#tradereduce)
- [MarketOrderTradeClose](definitions/Transaction.md#marketordertradeclose)
- [MarketOrderMarginCloseout](definitions/Transaction.md#marketordermargincloseout)
- [MarketOrderMarginCloseoutReason](definitions/Transaction.md#marketordermargincloseoutreason)
- [MarketOrderDelayedTradeClose](definitions/Transaction.md#marketorderdelayedtradeclose)
- [MarketOrderPositionCloseout](definitions/Transaction.md#marketorderpositioncloseout)
- [LiquidityRegenerationSchedule](definitions/Transaction.md#liquidityregenerationschedule)
- [LiquidityRegenerationScheduleStep](definitions/Transaction.md#liquidityregenerationschedulestep)
- [OpenTradeFinancing](definitions/Transaction.md#opentradefinancing)
- [PositionFinancing](definitions/Transaction.md#positionfinancing)
- [RequestID](definitions/Transaction.md#requestid)
- [ClientRequestID](definitions/Transaction.md#clientrequestid)
- [TransactionRejectReason](definitions/Transaction.md#transactionrejectreason)
- [TransactionFilter](definitions/Transaction.md#transactionfilter)
- [TransactionHeartbeat](definitions/Transaction.md#transactionheartbeat)

</details>

## Endpoints

HTTP operations with request parameters, response schemas, and curl examples. See [endpoints/](endpoints/).

| Document | Routes | Description |
| --- | ---: | --- |
| [Account](endpoints/Account.md) | 6 | List accounts, fetch details/summary, instruments, configuration, and poll for changes. |
| [Order](endpoints/Order.md) | 7 | Create, list, replace, cancel orders and update client extensions. |
| [Position](endpoints/Position.md) | 4 | List positions, fetch per-instrument details, and close out positions. |
| [Pricing](endpoints/Pricing.md) | 4 | Latest/historical candles, snapshot pricing, and live price stream. |
| [Trade](endpoints/Trade.md) | 6 | List/open trades, close partially or fully, manage dependent orders and extensions. |
| [Transaction](endpoints/Transaction.md) | 5 | Query transaction history by time, ID range, or real-time stream. |

**32 endpoints** across 6 resource groups.

<details>
<summary>All endpoints by resource</summary>

### Account

- `GET /v3/accounts` — Get a list of all Accounts authorized for the provided token. ([doc](endpoints/Account.md#get-v3accounts))
- `GET /v3/accounts/{accountID}` — Get the full details for a single Account that a client has access to. Full pending Order, open Trade and open Position representations are provided. ([doc](endpoints/Account.md#get-v3accountsaccountid))
- `GET /v3/accounts/{accountID}/summary` — Get a summary for a single Account that a client has access to. ([doc](endpoints/Account.md#get-v3accountsaccountidsummary))
- `GET /v3/accounts/{accountID}/instruments` — Get the list of tradeable instruments for the given Account. The list of tradeable instruments is dependent on the regulatory division that the Account is located in, thus should be the same for all Accounts owned by a single user. ([doc](endpoints/Account.md#get-v3accountsaccountidinstruments))
- `PATCH /v3/accounts/{accountID}/configuration` — Set the client-configurable portions of an Account. ([doc](endpoints/Account.md#patch-v3accountsaccountidconfiguration))
- `GET /v3/accounts/{accountID}/changes` — Endpoint used to poll an Account for its current state and changes since a specified TransactionID. ([doc](endpoints/Account.md#get-v3accountsaccountidchanges))

### Order

- `POST /v3/accounts/{accountID}/orders` — Create an Order for an Account ([doc](endpoints/Order.md#post-v3accountsaccountidorders))
- `GET /v3/accounts/{accountID}/orders` — Get a list of Orders for an Account ([doc](endpoints/Order.md#get-v3accountsaccountidorders))
- `GET /v3/accounts/{accountID}/pendingOrders` — List all pending Orders in an Account ([doc](endpoints/Order.md#get-v3accountsaccountidpendingorders))
- `GET /v3/accounts/{accountID}/orders/{orderSpecifier}` — Get details for a single Order in an Account ([doc](endpoints/Order.md#get-v3accountsaccountidordersorderspecifier))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}` — Replace an Order in an Account by simultaneously cancelling it and creating a replacement Order ([doc](endpoints/Order.md#put-v3accountsaccountidordersorderspecifier))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/cancel` — Cancel a pending Order in an Account ([doc](endpoints/Order.md#put-v3accountsaccountidordersorderspecifiercancel))
- `PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/clientExtensions` — Update the Client Extensions for an Order in an Account. Do not set, modify, or delete clientExtensions if your account is associated with MT4. ([doc](endpoints/Order.md#put-v3accountsaccountidordersorderspecifierclientextensions))

### Position

- `GET /v3/accounts/{accountID}/positions` — List all Positions for an Account. The Positions returned are for every instrument that has had a position during the lifetime of the Account. ([doc](endpoints/Position.md#get-v3accountsaccountidpositions))
- `GET /v3/accounts/{accountID}/openPositions` — List all open Positions for an Account. An open Position is a Position in an Account that currently has a Trade opened for it. ([doc](endpoints/Position.md#get-v3accountsaccountidopenpositions))
- `GET /v3/accounts/{accountID}/positions/{instrument}` — Get the details of a single Instrument’s Position in an Account. The Position may be open or not. ([doc](endpoints/Position.md#get-v3accountsaccountidpositionsinstrument))
- `PUT /v3/accounts/{accountID}/positions/{instrument}/close` — Closeout the open Position for a specific instrument in an Account. ([doc](endpoints/Position.md#put-v3accountsaccountidpositionsinstrumentclose))

### Pricing

- `GET /v3/accounts/{accountID}/candles/latest` — Get the most recently completed candles within an Account for specified combinations of instrument, granularity, and price component. ([doc](endpoints/Pricing.md#get-v3accountsaccountidcandleslatest))
- `GET /v3/accounts/{accountID}/pricing` — Get pricing information for a specified list of Instruments within an Account. ([doc](endpoints/Pricing.md#get-v3accountsaccountidpricing))
- `GET /v3/accounts/{accountID}/pricing/stream` — Get a stream of Account Prices starting from when the request is made. This pricing stream does not include every single price created for the Account, but instead will provide at most 4 prices per second (every 250 milliseconds) for each instrument being requested. If more than one price is created for an instrument during the 250 millisecond window, only the price in effect at the end of the window is sent. This means that during periods of rapid price movement, subscribers to this stream will not be sent every price. Pricing windows for different connections to the price stream are not all aligned in the same way (i.e. they are not all aligned to the top of the second). This means that during periods of rapid price movement, different subscribers may observe different prices depending on their alignment. **Note:** This endpoint is served by the streaming URLs. ([doc](endpoints/Pricing.md#get-v3accountsaccountidpricingstream))
- `GET /v3/accounts/{accountID}/instruments/{instrument}/candles` — Fetch candlestick data for an instrument. ([doc](endpoints/Pricing.md#get-v3accountsaccountidinstrumentsinstrumentcandles))

### Trade

- `GET /v3/accounts/{accountID}/trades` — Get a list of Trades for an Account ([doc](endpoints/Trade.md#get-v3accountsaccountidtrades))
- `GET /v3/accounts/{accountID}/openTrades` — Get the list of open Trades for an Account ([doc](endpoints/Trade.md#get-v3accountsaccountidopentrades))
- `GET /v3/accounts/{accountID}/trades/{tradeSpecifier}` — Get the details of a specific Trade in an Account ([doc](endpoints/Trade.md#get-v3accountsaccountidtradestradespecifier))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/close` — Close (partially or fully) a specific open Trade in an Account ([doc](endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierclose))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/clientExtensions` — Update the Client Extensions for a Trade. Do not add, update, or delete the Client Extensions if your account is associated with MT4. ([doc](endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierclientextensions))
- `PUT /v3/accounts/{accountID}/trades/{tradeSpecifier}/orders` — Create, replace and cancel a Trade’s dependent Orders (Take Profit, Stop Loss and Trailing Stop Loss) through the Trade itself ([doc](endpoints/Trade.md#put-v3accountsaccountidtradestradespecifierorders))

### Transaction

- `GET /v3/accounts/{accountID}/transactions` — Get a list of Transactions pages that satisfy a time-based Transaction query. ([doc](endpoints/Transaction.md#get-v3accountsaccountidtransactions))
- `GET /v3/accounts/{accountID}/transactions/{transactionID}` — Get the details of a single Account Transaction. ([doc](endpoints/Transaction.md#get-v3accountsaccountidtransactionstransactionid))
- `GET /v3/accounts/{accountID}/transactions/idrange` — Get a range of Transactions for an Account based on the Transaction IDs. ([doc](endpoints/Transaction.md#get-v3accountsaccountidtransactionsidrange))
- `GET /v3/accounts/{accountID}/transactions/sinceid` — Get a range of Transactions for an Account starting at (but not including) a provided Transaction ID. ([doc](endpoints/Transaction.md#get-v3accountsaccountidtransactionssinceid))
- `GET /v3/accounts/{accountID}/transactions/stream` — Get a stream of Transactions for an Account starting from when the request is made. **Note:** This endpoint is served by the streaming URLs. ([doc](endpoints/Transaction.md#get-v3accountsaccountidtransactionsstream))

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
