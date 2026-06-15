## Order Endpoints

### POST /v3/accounts/{accountID}/orders

Create an Order for an Account


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |

**Request Body Schema (application/json)**

```
{
    #
    # Specification of the Order to create
    #
    order : (OrderRequest)
}
```

#### Responses

##### HTTP 201 – The Order was created as specified

**Response Headers**

- Location - A link to the Order that was just created
- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that created the Order specified by the request.
    #
    orderCreateTransaction : (Transaction),

    #
    # The Transaction that filled the newly created Order. Only provided when
    # the Order was immediately filled.
    #
    orderFillTransaction : (OrderFillTransaction),

    #
    # The Transaction that cancelled the newly created Order. Only provided
    # when the Order was immediately cancelled.
    #
    orderCancelTransaction : (OrderCancelTransaction),

    #
    # The Transaction that reissues the Order. Only provided when the Order is
    # configured to be reissued for its remaining units after a partial fill
    # and the reissue was successful.
    #
    orderReissueTransaction : (Transaction),

    #
    # The Transaction that rejects the reissue of the Order. Only provided when
    # the Order is configured to be reissued for its remaining units after a
    # partial fill and the reissue was rejected.
    #
    orderReissueRejectTransaction : (Transaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

##### HTTP 400 – The Order specification was invalid

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the creation of the Order as requested
    #
    orderRejectTransaction : (Transaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

##### HTTP 404 – The Order or Account specified does not exist.

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the creation of the Order as requested.
    # Only present if the Account exists.
    #
    orderRejectTransaction : (Transaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request. Only present if the Account exists.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account. Only
    # present if the Account exists.
    #
    lastTransactionID : (TransactionID),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [403](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#403), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Create EUR/USD Market Order to buy 100 units

```
body=$(cat << EOF \
{ \
  "order": { \
    "units": "100", \
    "instrument": "EUR_USD", \
    "timeInForce": "FOK", \
    "type": "MARKET", \
    "positionFill": "DEFAULT" \
  } \
} \
EOF \
) \

curl \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 715
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6367
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6368",
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6367",
    "id": "6367",
    "instrument": "EUR_USD",
    "positionFill": "DEFAULT",
    "reason": "CLIENT_ORDER",
    "time": "2016-06-22T18:41:29.264030555Z",
    "timeInForce": "FOK",
    "type": "MARKET_ORDER",
    "units": "100",
    "userID": <USERID>
  },
  "orderFillTransaction": {
    "accountBalance": "43650.75945",
    "accountID": "<ACCOUNT>",
    "batchID": "6367",
    "financing": "0.00000",
    "id": "6368",
    "instrument": "EUR_USD",
    "orderID": "6367",
    "pl": "0.00000",
    "price": "1.13027",
    "reason": "MARKET_ORDER",
    "time": "2016-06-22T18:41:29.264030555Z",
    "tradeOpened": {
      "tradeID": "6368",
      "units": "100"
    },
    "type": "ORDER_FILL",
    "units": "100",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6367",
    "6368"
  ]
}
```

##### curl: Create EUR/USD Market Order to sell 100 units

```
body=$(cat << EOF \
{ \
  "order": { \
    "units": "-100", \
    "instrument": "EUR_USD", \
    "timeInForce": "FOK", \
    "type": "MARKET", \
    "positionFill": "DEFAULT" \
  } \
} \
EOF \
) \

curl \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 1261
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format, OANDA-Agent, ETag
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/646
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "647",
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "646",
    "id": "646",
    "instrument": "EUR_USD",
    "positionFill": "DEFAULT",
    "reason": "CLIENT_ORDER",
    "requestID": "24396243026631135",
    "time": "2018-03-20T12:51:41.781355167Z",
    "timeInForce": "FOK",
    "type": "MARKET_ORDER",
    "units": "-100",
    "userID": <USERID>
  },
  "orderFillTransaction": {
    "accountBalance": "4999.7608",
    "accountID": "<ACCOUNT>",
    "batchID": "646",
    "commission": "0.0000",
    "financing": "0.0000",
    "fullPrice": {
      "asks": [
        {
          "liquidity": "10000000",
          "price": "1.22821"
        }
      ],
      "bids": [
        {
          "liquidity": "10000000",
          "price": "1.22809"
        }
      ],
      "closeoutAsk": "1.22836",
      "closeoutBid": "1.22794",
      "timestamp": "2018-03-20T12:51:39.665618101Z"
    },
    "gainQuoteHomeConversionFactor": "1.30568",
    "guaranteedExecutionFee": "0.0000",
    "halfSpreadCost": "0.0078",
    "id": "647",
    "instrument": "EUR_USD",
    "lossQuoteHomeConversionFactor": "1.30588",
    "orderID": "646",
    "pl": "0.0000",
    "price": "1.22809",
    "reason": "MARKET_ORDER",
    "requestID": "24396243026631135",
    "time": "2018-03-20T12:51:41.781355167Z",
    "tradeOpened": {
      "guaranteedExecutionFee": "0.0000",
      "halfSpreadCost": "0.0078",
      "initialMarginRequired": "8.3391",
      "price": "1.22809",
      "tradeID": "647",
      "units": "-100"
    },
    "type": "ORDER_FILL",
    "units": "-100",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "646",
    "647"
  ]
}
```

##### curl: Create a Take Profit Order @ 1.6000 for Trade with ID 6368

```
body=$(cat << EOF \
{ \
  "order": { \
    "timeInForce": "GTC", \
    "price": "1.6000", \
    "type": "TAKE_PROFIT", \
    "tradeID": "6368" \
  } \
} \
EOF \
) \

curl \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 349
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6369
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6369",
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6369",
    "id": "6369",
    "price": "1.60000",
    "reason": "CLIENT_ORDER",
    "time": "2016-06-22T18:41:29.277548700Z",
    "timeInForce": "GTC",
    "tradeID": "6368",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "TAKE_PROFIT_ORDER",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6369"
  ]
}
```

##### curl: Create a Limit Order for -1000 USD\_CAD @ 1.5000 with a Stop Loss on Fill\\

```
body=$(cat << EOF \
{ \
  "order": { \
    "price": "1.5000", \
    "stopLossOnFill": { \
      "timeInForce": "GTC", \
      "price": "1.7000" \
    }, \
    "takeProfitOnFill": { \
      "price": "1.14530" \
    }, \
    "timeInForce": "GTC", \
    "instrument": "USD_CAD", \
    "units": "-1000", \
    "type": "LIMIT", \
    "positionFill": "DEFAULT" \
  } \
} \
EOF \
) \

curl \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 552
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format, OANDA-Agent, ETag
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/648
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "648",
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "648",
    "id": "648",
    "instrument": "USD_CAD",
    "partialFill": "DEFAULT",
    "positionFill": "DEFAULT",
    "price": "1.50000",
    "reason": "CLIENT_ORDER",
    "requestID": "24396246169449238",
    "stopLossOnFill": {
      "price": "1.70000",
      "timeInForce": "GTC"
    },
    "takeProfitOnFill": {
      "price": "1.14530",
      "timeInForce": "GTC"
    },
    "time": "2018-03-20T13:04:11.452215503Z",
    "timeInForce": "GTC",
    "triggerCondition": "DEFAULT",
    "type": "LIMIT_ORDER",
    "units": "-1000",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "648"
  ]
}
```

##### curl: Create an Entry Order for 10000 EUR\_CAD @ 1.2000 with Client Extensions

```
body=$(cat << EOF \
{ \
  "order": { \
    "price": "1.2000", \
    "timeInForce": "GTC", \
    "instrument": "EUR_CAD", \
    "units": "10000", \
    "clientExtensions": { \
      "comment": "New idea for trading", \
      "tag": "strategy_9", \
      "id": "my_order_100" \
    }, \
    "type": "MARKET_IF_TOUCHED", \
    "positionFill": "DEFAULT" \
  } \
} \
EOF \
) \

curl \
  -X POST \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 495
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6373
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6373",
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6373",
    "clientExtensions": {
      "comment": "New idea for trading",
      "id": "my_order_100",
      "tag": "strategy_9"
    },
    "id": "6373",
    "instrument": "EUR_CAD",
    "positionFill": "DEFAULT",
    "price": "1.20000",
    "reason": "CLIENT_ORDER",
    "time": "2016-06-22T18:41:29.290139236Z",
    "timeInForce": "GTC",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "MARKET_IF_TOUCHED_ORDER",
    "units": "10000",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6373"
  ]
}
```

### GET /v3/accounts/{accountID}/orders

Get a list of Orders for an Account


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |
| ids | query | List of [OrderID](../definitions/Order.md#orderid) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderID)) (csv) | List of Order IDs to retrieve |
| state | query | [OrderStateFilter](../definitions/Order.md#orderstatefilter) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderStateFilter)) | The state to filter the requested Orders by \[default=PENDING\] |
| instrument | query | [InstrumentName](../definitions/Primitives.md#instrumentname) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#InstrumentName)) | The instrument to filter the requested orders by |
| count | query | integer | The maximum number of Orders to return \[default=50, maximum=500\] |
| beforeID | query | [OrderID](../definitions/Order.md#orderid) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderID)) | The maximum Order ID to return. If not provided the most recent Orders in the Account are returned |

#### Responses

##### HTTP 200 – The list of Orders requested

**Response Headers**

- Link - A link to the next page of results if the results were paginated
- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The list of Order detail objects
    #
    orders : (Array[Order]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

Other Error Responses: [400](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#400), [404](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#404), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Get all Orders for instrument EUR\_CAD

```
curl \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders?instrument=EUR_CAD"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Link: <https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders?beforeID=6375&instrument=EUR_CAD>; rel="next"
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6375",
  "orders": [
    {
      "clientExtensions": {
        "comment": "New idea for trading",
        "id": "my_order_100",
        "tag": "strategy_9"
      },
      "createTime": "2016-06-22T18:41:29.294265338Z",
      "id": "6375",
      "instrument": "EUR_CAD",
      "partialFill": "DEFAULT_FILL",
      "positionFill": "POSITION_DEFAULT",
      "price": "1.30000",
      "replacesOrderID": "6373",
      "state": "PENDING",
      "timeInForce": "GTC",
      "triggerCondition": "TRIGGER_DEFAULT",
      "type": "MARKET_IF_TOUCHED",
      "units": "10000"
    }
  ]
}
```

### GET /v3/accounts/{accountID}/pendingOrders

List all pending Orders in an Account


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |

#### Responses

##### HTTP 200 – List of pending Orders for the Account

**Response Headers**

- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The list of pending Order details
    #
    orders : (Array[Order]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [404](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#404), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Get all Pending Orders

```
curl \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/pendingOrders"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6375",
  "orders": [
    {
      "clientExtensions": {
        "comment": "New idea for trading",
        "id": "my_order_100",
        "tag": "strategy_9"
      },
      "createTime": "2016-06-22T18:41:29.294265338Z",
      "id": "6375",
      "instrument": "EUR_CAD",
      "partialFill": "DEFAULT_FILL",
      "positionFill": "POSITION_DEFAULT",
      "price": "1.30000",
      "replacesOrderID": "6373",
      "state": "PENDING",
      "timeInForce": "GTC",
      "triggerCondition": "TRIGGER_DEFAULT",
      "type": "MARKET_IF_TOUCHED",
      "units": "10000"
    },
    {
      "createTime": "2016-06-22T18:41:29.285982286Z",
      "id": "6372",
      "instrument": "USD_CAD",
      "partialFill": "DEFAULT_FILL",
      "positionFill": "POSITION_DEFAULT",
      "price": "1.50000",
      "state": "PENDING",
      "stopLossOnFill": {
        "price": "1.70000",
        "timeInForce": "GTC"
      },
      "timeInForce": "GTC",
      "triggerCondition": "TRIGGER_DEFAULT",
      "type": "LIMIT",
      "units": "-1000"
    },
    {
      "createTime": "2016-06-22T18:41:29.281617221Z",
      "id": "6371",
      "price": "1.70000",
      "replacesOrderID": "6369",
      "state": "PENDING",
      "timeInForce": "GTC",
      "tradeID": "6368",
      "triggerCondition": "TRIGGER_DEFAULT",
      "type": "TAKE_PROFIT"
    }
  ]
}
```

### GET /v3/accounts/{accountID}/orders/{orderSpecifier}

Get details for a single Order in an Account


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |
| orderSpecifier | path | [OrderSpecifier](../definitions/Order.md#orderspecifier) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderSpecifier)) | The Order Specifier \[required\] |

#### Responses

##### HTTP 200 – The details of the Order requested

**Response Headers**

- Link - A link to the next page of results if the results were paginated
- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The details of the Order requested
    #
    order : (Order),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [404](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#404), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Get Order with ID 6372

```
curl \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6372"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6375",
  "order": {
    "createTime": "2016-06-22T18:41:29.285982286Z",
    "id": "6372",
    "instrument": "USD_CAD",
    "partialFill": "DEFAULT_FILL",
    "positionFill": "POSITION_DEFAULT",
    "price": "1.50000",
    "state": "PENDING",
    "stopLossOnFill": {
      "price": "1.70000",
      "timeInForce": "GTC"
    },
    "timeInForce": "GTC",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "LIMIT",
    "units": "-1000"
  }
}
```

##### curl: Get Order with Client ID “my\_order\_100”

```
curl \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/@my_order_100"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6375",
  "order": {
    "clientExtensions": {
      "comment": "New idea for trading",
      "id": "my_order_100",
      "tag": "strategy_9"
    },
    "createTime": "2016-06-22T18:41:29.294265338Z",
    "id": "6375",
    "instrument": "EUR_CAD",
    "partialFill": "DEFAULT_FILL",
    "positionFill": "POSITION_DEFAULT",
    "price": "1.30000",
    "replacesOrderID": "6373",
    "state": "PENDING",
    "timeInForce": "GTC",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "MARKET_IF_TOUCHED",
    "units": "10000"
  }
}
```

### PUT /v3/accounts/{accountID}/orders/{orderSpecifier}

Replace an Order in an Account by simultaneously cancelling it and creating a replacement Order


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| ClientRequestID | header | [ClientRequestID](../definitions/Transaction.md#clientrequestid) ([OANDA](https://developer.oanda.com/rest-live-v20/transaction-df/#ClientRequestID)) | Client specified RequestID to be sent with request. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |
| orderSpecifier | path | [OrderSpecifier](../definitions/Order.md#orderspecifier) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderSpecifier)) | The Order Specifier \[required\] |

**Request Body Schema (application/json)**

```
{
    #
    # Specification of the replacing Order
    #
    order : (OrderRequest)
}
```

#### Responses

##### HTTP 201 – The Order was successfully cancelled and replaced

**Response Headers**

- Location - A link to the replacing Order
- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that cancelled the Order to be replaced.
    #
    orderCancelTransaction : (OrderCancelTransaction),

    #
    # The Transaction that created the replacing Order as requested.
    #
    orderCreateTransaction : (Transaction),

    #
    # The Transaction that filled the replacing Order. This is only provided
    # when the replacing Order was immediately filled.
    #
    orderFillTransaction : (OrderFillTransaction),

    #
    # The Transaction that reissues the replacing Order. Only provided when the
    # replacing Order was partially filled immediately and is configured to be
    # reissued for its remaining units.
    #
    orderReissueTransaction : (Transaction),

    #
    # The Transaction that rejects the reissue of the Order. Only provided when
    # the replacing Order was partially filled immediately and was configured
    # to be reissued, however the reissue was rejected.
    #
    orderReissueRejectTransaction : (Transaction),

    #
    # The Transaction that cancelled the replacing Order. Only provided when
    # the replacing Order was immediately cancelled.
    #
    replacingOrderCancelTransaction : (OrderCancelTransaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

##### HTTP 400 – The Order specification was invalid

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the creation of the replacing Order
    #
    orderRejectTransaction : (Transaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account.
    #
    lastTransactionID : (TransactionID),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

##### HTTP 404 – The Account or Order specified does not exist.

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the cancellation of the Order to be
    # replaced. Only present if the Account exists.
    #
    orderCancelRejectTransaction : (Transaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request. Only present if the Account exists.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account. Only
    # present if the Account exists.
    #
    lastTransactionID : (TransactionID),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Replace Take Profit Order with ID 6369

```
body=$(cat << EOF \
{ \
  "order": { \
    "timeInForce": "GTC", \
    "price": "1.7000", \
    "type": "TAKE_PROFIT", \
    "tradeID": "6368" \
  } \
} \
EOF \
) \

curl \
  -X PUT \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6369"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 659
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6371
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6371",
  "orderCancelTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6370",
    "id": "6370",
    "orderID": "6369",
    "reason": "CLIENT_REQUEST_REPLACED",
    "replacedByOrderID": "6371",
    "time": "2016-06-22T18:41:29.281617221Z",
    "type": "ORDER_CANCEL",
    "userID": <USERID>
  },
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6370",
    "cancellingTransactionID": "6370",
    "id": "6371",
    "price": "1.70000",
    "reason": "REPLACEMENT",
    "replacesOrderID": "6369",
    "time": "2016-06-22T18:41:29.281617221Z",
    "timeInForce": "GTC",
    "tradeID": "6368",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "TAKE_PROFIT_ORDER",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6370",
    "6371"
  ]
}
```

##### curl: Replace Entry Order with client ID @my\_order\_100

```
body=$(cat << EOF \
{ \
  "order": { \
    "price": "1.3000", \
    "timeInForce": "GTC", \
    "instrument": "EUR_CAD", \
    "units": "10000", \
    "type": "MARKET_IF_TOUCHED", \
    "positionFill": "DEFAULT" \
  } \
} \
EOF \
) \

curl \
  -X PUT \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/@my_order_100"
```

**Response Headers**

```
HTTP/1.1 201 Created
Content-Length: 803
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6375
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6375",
  "orderCancelTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6374",
    "clientOrderID": "my_order_100",
    "id": "6374",
    "orderID": "6373",
    "reason": "CLIENT_REQUEST_REPLACED",
    "replacedByOrderID": "6375",
    "time": "2016-06-22T18:41:29.294265338Z",
    "type": "ORDER_CANCEL",
    "userID": <USERID>
  },
  "orderCreateTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6374",
    "clientExtensions": {
      "comment": "New idea for trading",
      "id": "my_order_100",
      "tag": "strategy_9"
    },
    "id": "6375",
    "instrument": "EUR_CAD",
    "positionFill": "DEFAULT",
    "price": "1.30000",
    "reason": "REPLACEMENT",
    "replacesOrderID": "6373",
    "time": "2016-06-22T18:41:29.294265338Z",
    "timeInForce": "GTC",
    "triggerCondition": "TRIGGER_DEFAULT",
    "type": "MARKET_IF_TOUCHED_ORDER",
    "units": "10000",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6374",
    "6375"
  ]
}
```

### PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/cancel

Cancel a pending Order in an Account


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| ClientRequestID | header | [ClientRequestID](../definitions/Transaction.md#clientrequestid) ([OANDA](https://developer.oanda.com/rest-live-v20/transaction-df/#ClientRequestID)) | Client specified RequestID to be sent with request. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |
| orderSpecifier | path | [OrderSpecifier](../definitions/Order.md#orderspecifier) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderSpecifier)) | The Order Specifier \[required\] |

#### Responses

##### HTTP 200 – The Order was cancelled as specified

**Response Headers**

- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that cancelled the Order
    #
    orderCancelTransaction : (OrderCancelTransaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID)
}
```

##### HTTP 404 – The Account or Order specified does not exist.

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the cancellation of the Order. Only present
    # if the Account exists.
    #
    orderCancelRejectTransaction : (OrderCancelRejectTransaction),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request. Only present if the Account exists.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The ID of the most recent Transaction created for the Account. Only
    # present if the Account exists.
    #
    lastTransactionID : (TransactionID),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Cancel Order 6372 by ID

```
curl \
  -X PUT \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6372/cancel"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6372
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6377",
  "orderCancelTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6377",
    "id": "6377",
    "orderID": "6372",
    "reason": "CLIENT_REQUEST",
    "time": "2016-06-22T18:41:29.320064716Z",
    "type": "ORDER_CANCEL",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6377"
  ]
}
```

##### curl: Cancel Order @my\_order\_100 by Client ID

```
curl \
  -X PUT \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/@my_order_100/cancel"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/@my_order_100
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6378",
  "orderCancelTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6378",
    "clientOrderID": "my_order_100",
    "id": "6378",
    "orderID": "6375",
    "reason": "CLIENT_REQUEST",
    "time": "2016-06-22T18:41:29.323871044Z",
    "type": "ORDER_CANCEL",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6378"
  ]
}
```

### PUT /v3/accounts/{accountID}/orders/{orderSpecifier}/clientExtensions

Update the Client Extensions for an Order in an Account. Do not set, modify, or delete clientExtensions if your account is associated with MT4.


#### Request

##### Request Parameters

| Name | Located In | Type | Description |
| --- | --- | --- | --- |
| Authorization | header | string | The authorization bearer token previously obtained by the client \[required\] |
| Accept-Datetime-Format | header | [AcceptDatetimeFormat](../definitions/Primitives.md#acceptdatetimeformat) ([OANDA](https://developer.oanda.com/rest-live-v20/primitives-df/#AcceptDatetimeFormat)) | Format of DateTime fields in the request and response. |
| accountID | path | [AccountID](../definitions/Account.md#accountid) ([OANDA](https://developer.oanda.com/rest-live-v20/account-df/#AccountID)) | Account Identifier \[required\] |
| orderSpecifier | path | [OrderSpecifier](../definitions/Order.md#orderspecifier) ([OANDA](https://developer.oanda.com/rest-live-v20/order-df/#OrderSpecifier)) | The Order Specifier \[required\] |

**Request Body Schema (application/json)**

```
{
    #
    # The Client Extensions to update for the Order. Do not set, modify, or
    # delete clientExtensions if your account is associated with MT4.
    #
    clientExtensions : (ClientExtensions),

    #
    # The Client Extensions to update for the Trade created when the Order is
    # filled. Do not set, modify, or delete clientExtensions if your account is
    # associated with MT4.
    #
    tradeClientExtensions : (ClientExtensions)
}
```

#### Responses

##### HTTP 200 – The Order’s Client Extensions were successfully modified

**Response Headers**

- RequestID - The unique identifier generated for the request

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that modified the Client Extensions for the Order
    #
    orderClientExtensionsModifyTransaction : (OrderClientExtensionsModifyTransaction),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID])
}
```

##### HTTP 400 – The Order Client Extensions specification was invalid

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the modification of the Client Extensions
    # for the Order
    #
    orderClientExtensionsModifyRejectTransaction : (OrderClientExtensionsModifyRejectTransaction),

    #
    # The ID of the most recent Transaction created for the Account
    #
    lastTransactionID : (TransactionID),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

##### HTTP 404 – The Account or Order specified does not exist.

**Response Body Schema (application/json)**

```
{
    #
    # The Transaction that rejected the modification of the Client Extensions
    # for the Order. Only present if the Account exists.
    #
    orderClientExtensionsModifyRejectTransaction : (OrderClientExtensionsModifyRejectTransaction),

    #
    # The ID of the most recent Transaction created for the Account. Only
    # present if the Account exists.
    #
    lastTransactionID : (TransactionID),

    #
    # The IDs of all Transactions that were created while satisfying the
    # request. Only present if the Account exists.
    #
    relatedTransactionIDs : (Array[TransactionID]),

    #
    # The code of the error that has occurred. This field may not be returned
    # for some errors.
    #
    errorCode : (string),

    #
    # The human-readable description of the error that has occurred.
    #
    errorMessage : (string, required)
}
```

Other Error Responses: [401](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#401), [405](https://developer.oanda.com/rest-live-v20/troubleshooting-errors/#405)

#### Examples

##### curl: Set client extensions for Order 6372

```
body=$(cat << EOF \
{ \
  "clientExtensions": { \
    "comment": "New comment for my limit order" \
  } \
} \
EOF \
) \

curl \
  -X PUT \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer <AUTHENTICATION TOKEN>" \
  -d "$body" \
  "https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6372/clientExtensions"
```

**Response Headers**

```
HTTP/1.1 200 OK
Access-Control-Allow-Headers: Authorization, Content-Type, Accept-Datetime-Format
Content-Encoding: gzip
Transfer-Encoding: chunked
Server: openresty/1.7.0.1
Connection: keep-alive
Location: https://api-fxtrade.oanda.com/v3/accounts/<ACCOUNT>/orders/6372
Date: Wed, 22 Jun 2016 18:41:29 GMT
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: PUT, PATCH, POST, GET, OPTIONS, DELETE
Content-Type: application/json
```

**Response Body**

```
{
  "lastTransactionID": "6376",
  "orderClientExtensionsModifyTransaction": {
    "accountID": "<ACCOUNT>",
    "batchID": "6376",
    "clientExtensionsModify": {
      "comment": "New comment for my limit order"
    },
    "id": "6376",
    "orderID": "6372",
    "time": "2016-06-22T18:41:29.316071246Z",
    "type": "ORDER_CLIENT_EXTENSIONS_MODIFY",
    "userID": <USERID>
  },
  "relatedTransactionIDs": [
    "6376"
  ]
}
```