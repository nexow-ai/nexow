# Etherscan

Balance and transactions of an Ethereum address. Official API of etherscan.io.

**Keyed, read-only.** The user connects their own Etherscan credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'etherscan', path, params })` — `path` is the REST path on `https://api.etherscan.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `balance` — ETH balance (in wei).

```
GET /v2/api?chainid=1&module=account&action=balance&address={address}&tag=latest
```

- `address` (required) — Address. e.g. `0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe`

```js
const data = await ctx.data.venueGet({ provider: 'etherscan', path: '/v2/api', params: { chainid: '1', module: 'account', action: 'balance', address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', tag: 'latest' } })
```

## Notes

- Credentials: API key. Get them at https://etherscan.io/myapikey
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
