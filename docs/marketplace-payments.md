# Sharing and selling: the marketplace

Everything a person builds in Nexow can be shared, and any of it can carry a price.
This document covers both halves — the one share dialog, and the USDC payment rail
underneath the paid half.

## One dialog, six kinds

There is exactly one way to share anything: **`MarketplaceShareAssetModal`**
(`app/components/marketplace/ShareAssetModal.vue`). It opens from six places, always
under the same label and the same share-arrow icon:

| Kind | Where you share it from |
| --- | --- |
| `widget` | Library → Saved → a widget's menu |
| `screen` | Library → Screens → a saved screen's menu |
| `workspace` | Library → Workspaces → a saved workspace's menu |
| `bot` | Bots panel → a bot's menu |
| `agent` | Agents panel → footer → **Share** |
| `theme` | Themes panel → My themes → a theme's menu |

The dialog asks three questions, in the order people actually ask them:

1. **Where does it go?** Always listed in the Marketplace. The community-feed
   announcement is a separate, opt-in act — and the dialog says *why* when the feed
   isn't available (bots/agents/themes have no feed card; paid listings skip it
   because a feed attachment installs in one tap, which is the wrong affordance for
   something people pay for). It never promises a post the server will silently drop.
2. **What does it cost?** Free (default) or a USDC price. Setting a price reveals
   the payout wallet, because a price with nowhere to send the money is refused
   server-side — better to make it part of the same step than a later surprise.
3. **How is it found?** Description, category, tags.

Above all three sits the **lineage banner**: if this copy came from the marketplace,
publishing it is a remake, and the dialog names whose work it descends from *before*
anything ships. Credit is never a thing you discover afterwards.

`useShareDialog()` holds what all six surfaces share — the sign-in gate, the
"is this parent version mine?" test, and the remembered payout address — so their
behaviour cannot drift.

## What travels, per kind

The privacy boundary is enforced twice: the capture module never collects the
private parts, and the SQL sanitizer independently refuses to store them.

| Kind | Travels | Never travels |
| --- | --- | --- |
| `widget` | the active version's code | prompts, chat history, older versions |
| `screen` / `workspace` | geometry, widget code, links | prompts, chat history |
| `bot` | processor, public source, params, schedule | connection ids, wallet addresses, webhook/db sinks |
| `agent` | model, instructions, skills, tool grants, cadence, notes | cloud connection ids, the agent's memory, unattended-trading consent |
| `theme` | colours, fonts, radius, density | nothing account-related exists in a theme |

Installed bots arrive **paused**; installed agents arrive **undeployed** with their
grants intact but no connections behind them; installed themes are added to the
library but **never auto-applied**. In each case the first run is something the new
owner chose.

## Paid listings

A sale is a direct SPL-token transfer on Solana from the buyer's wallet to the
author's. **There is no escrow, no platform custody and no platform cut** — Nexow
never touches the money, and the only thing it stores is the bookkeeping both sides
need to trust the result.

### Entitlement

`marketplace_has_asset_access(asset_id)` says yes when:

- the asset is free, **or**
- you are its author, **or**
- you hold a settled order for any version of the same lineage **by the same author**

The last clause is the interesting one: buying v1 includes that author's v2 —
updates are free to people who already paid — while somebody else's *remake* of the
same root is a separate product with its own price, exactly as the lineage model
already says.

### The paywall is real

Two enforcement points, both server-side:

- **`browse_marketplace_assets`** hands out a *locked* preview for anything priced
  the viewer hasn't bought. A widget's code, an agent's instructions, a bot's
  parameters and a theme's look are the product, so they never ship in a catalogue
  card. What's left is the pitch: title, category, model/cadence, a theme's
  four-colour swatch.
- **`marketplace_asset_install`** returns `{ error: 'payment_required', … }` instead
  of the payload, and does not count an install — because nothing was installed.

### The purchase flow

```
create_marketplace_order(asset_id)        ← server reads the price; the client never names it
        ↓  { orderId, amountUsdc, sellerWallet }
payWithPhantom()                          ← wallet signs + submits; memo carries the order id
        ↓  signature  (written to localStorage BEFORE anything else)
POST /api/marketplace/confirm             ← server reads the transaction back off the chain
        ↓  status: paid
marketplace_asset_install(asset_id)       ← now entitled; ordinary install path
```

`server/utils/solana.ts` is where the trust boundary lives. "I sent signature X" is
never taken at face value; the chain has to agree on four things at once:

1. the transaction succeeded and is confirmed
2. it carries **this order's** memo (so one transfer can't settle a different sale)
3. the seller's USDC balance went **up** by at least the quoted amount
4. the mint moved is the USDC this deployment recognises

(3) is read from the transaction's own pre/post token balances rather than by
decoding instructions, which keeps it robust to however the wallet chose to build
the transfer. Replay is blocked by a unique index on `tx_signature`: one signature
pays for exactly one order.

### Nobody pays and gets nothing

The signature is persisted to `localStorage` the instant the wallet returns it,
**before** the first verification attempt. If the tab closes, the network drops, or
verification needs retrying tomorrow, reopening checkout finds the receipt and
offers **Finish purchase** instead of asking for money again. Settlement also
accepts an order whose one-hour window lapsed mid-payment — the money is on the
chain, and refusing to deliver over a timer would be taking it for nothing.

### Repricing

Price and payout address are the only columns an author may change after publishing
(Marketplace → **Mine**). Everything describing what the asset *is* stays frozen by
the immutability trigger, so history can't be rewritten. Anyone who already bought a
version keeps it.

## Configuration

Everything is optional — the defaults settle on mainnet with Circle's USDC. See
`.env.example`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXOW_SOLANA_RPC_URL` | public endpoint | RPC for the verifier and the browser proxy. Point at a paid provider for real traffic; it never reaches the client. |
| `NEXOW_SOLANA_CLUSTER` | `mainnet-beta` | `devnet` for a staging deployment that moves play money. |
| `NEXOW_USDC_MINT` | Circle's, per cluster | Overrides the mint counted as USDC. |
| `NEXOW_MARKET_RPM` | 120 | Per-IP budget for `/api/marketplace/*`. |

The browser reaches Solana through **`/api/marketplace/rpc`**, a narrow allow-listed
proxy: public endpoints CORS-block and rate-limit browser origins, and a paid
provider's URL must not ship in the client bundle. Only read methods are allowed
through — `sendTransaction` is deliberately absent, because Phantom broadcasts, not
us. `@solana/web3.js` and `@solana/spl-token` are dynamically imported so the ~200 kB
they cost is paid only by someone actually at checkout.

## Files

| Concern | File |
| --- | --- |
| Money primitives (amounts, addresses, memos) | `app/marketplace/usdc.ts` |
| Phantom + the USDC transfer | `app/marketplace/solana.ts` |
| Purchase state machine + stranded-receipt recovery | `app/composables/marketplace/useMarketplaceCheckout.ts` |
| Wallet, shared by seller and buyer surfaces | `app/composables/marketplace/useSolanaWallet.ts` |
| On-chain verification | `server/utils/solana.ts`, `server/api/marketplace/confirm.post.ts` |
| Agent / theme capture + install | `app/marketplace/agentAssets.ts`, `app/marketplace/themeAssets.ts` |
| Schema, entitlement, locked previews, orders | `supabase/migrations/20260729090000_marketplace_paid_assets.sql` |
