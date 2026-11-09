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
| `theme` | Settings → Themes → a theme's menu |

The dialog asks five questions, in the order people actually ask them:

1. **How much of it?** Widgets only — see [Publish scope](#publish-scope-widgets).
   The active version alone (the default) or the whole build history, and whether
   the conversation goes with the code. First, because it is the only question about
   the *thing*; everything below it is about the listing.
2. **Where does it go?** Always listed in the Marketplace. The community-feed
   announcement is a separate, opt-in act — and the dialog says *why* when the feed
   isn't available (bots/agents/themes have no feed card; paid listings skip it
   because a feed attachment installs in one tap, which is the wrong affordance for
   something people pay for). It never promises a post the server will silently drop.
3. **What does it cost?** Free (default) or a USDC price. Choosing *Paid* for the
   first time opens the [seller terms](#setting-up-to-sell); after that it reveals
   the payout wallet, because a price with nowhere to send the money is refused
   server-side — better to make it part of the same step than a later surprise.
4. **How is it found?** Description, category, **subcategory**, tags.
5. **How does it look?** Screenshots and a demo clip, by link — the gallery the
   [listing page](#a-listing-is-a-page) leads with. Up to 8; the first is the cover.

…and then it **stops and asks**. Publishing is append-only and public, the lineage
records it forever, and a price points real money at a real wallet, so the last
step is a plain-words summary — what ships, to whom, at what price, into which
wallet — and a button that confirms it. Media are URLs rather than uploads: the
payload boundary below stays narrow precisely because nothing large or opaque
travels through it, and the server refuses anything that isn't `https`.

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
| `widget` | the active version's code — plus older versions and/or the conversation, [if the author says so](#publish-scope-widgets) | token spend, AI mode, attachments, reasoning traces |
| `screen` / `workspace` | geometry, widget code, links | prompts, chat history |
| `bot` | processor, public source, params, schedule | connection ids, wallet addresses, webhook/db sinks |
| `agent` | model, instructions, skills, tool grants, cadence, notes | cloud connection ids, the agent's memory, unattended-trading consent |
| `theme` | colours, fonts, radius, density | nothing account-related exists in a theme |

Installed bots arrive **paused**; installed agents arrive **undeployed** with their
grants intact but no connections behind them; installed themes are added to the
library but **never auto-applied**. In each case the first run is something the new
owner chose.

### Publish scope (widgets)

A widget is the one kind with a *history*: a rail of versions, and the conversation
that argued them into shape. So the dialog asks what SHAPE it is handed over in —
three answers, because they are genuinely three different products:

| Shape | What travels | What an installer can do |
| --- | --- | --- |
| **Public** | the code **and** the build conversation (with the prompt on each version) | read the argument that produced it, and carry on from there |
| **Source** (default) | the code — one version or every version — and nothing anyone typed | change it and republish it |
| **Compiled** | exactly ONE runnable version, no source rail, no conversation | run it; the app offers no editor, no build chat and no version rail |

`Source` is the boundary every widget published before this control existed already
had, which is why it is the default: changing that would retroactively reinterpret
thousands of listings.

The prompt and the transcript are deliberately **one** disclosure. A prompt *is* what
the author typed; blanking it while publishing the thread would be a distinction with
no difference to whoever reads it. That is why `Public` carries both and neither of
the others carries either.

**Compiled is a disclosure floor, not copy protection**, and it must never be
described as one. Code that runs in a browser can be read by whoever runs it — the
sandbox executes it on their machine. What compiling guarantees is narrower and still
worth having: the build history and the words behind it were never published, and
this app will not offer to edit, re-chat or re-version the copy. It is enforced at the
store seam (`useWidgetVersions`, which refuses every mutator while
`isCompiledWidget()` holds) rather than by hiding buttons, and the marker rides the
install's `AssetOrigin` so a copy of a copy is still compiled.

Compiling strips the source, **not the credit**: `lineage` and `history` travel under
every shape. They are metadata — who committed what, when, of which code hash — and
they are what keeps the asset traceable and its royalty chain honest.

#### Who said what

A published conversation names its speakers. A thread stops being single-author the
moment the widget is installed and iterated on by someone else, and the whole reason
to ship it is that the next reader can follow the argument. Without a per-turn author
the merged transcript collapses into one anonymous voice and credits every word —
including the original creator's — to whoever forked it last.

So each turn carries the profile id, the username **as it was when the turn was
sent**, and an avatar; the username is also the profile link (`/<username>`). It is
denormalized for the same reason version provenance is: usernames are user-settable,
and a live join would rewrite the record of who said what every time somebody renamed
themselves. Turns typed signed-out or in privacy mode carry no stamp, which is honest
— there is no account to attribute them to. The chat UI shows the byline only when a
thread actually has more than one voice in it.

The prompt and the transcript are deliberately **one** switch. A prompt *is* what the
author typed; blanking it while publishing the thread would be a distinction with no
difference to whoever reads it.

Both halves of the boundary enforce this:

* **Author-side**, `publishWidgetArtifact()` (`app/utils/community/widgetArtifact.ts`)
  projects the payload *before it is uploaded*, so what wasn't ticked never leaves the
  device.
* **Server-side**, `sanitize_widget_artifact` (migration `0098`) rebuilds the payload
  from a whitelist, reading the author's answer out of `scope` on the payload. Token
  spend, AI mode, attachment metadata, reasoning traces, lint output and streaming
  state have no route out whatever the client sends and whichever switch is on.

Two properties matter more than the feature:

* **Absent scope means the old answer.** Migration `0065` re-sanitizes artifacts at
  rest through an insert trigger and backfilled every existing row, so a change of
  default would have retroactively published thousands of prompts nobody offered.
* **Sanitizing is idempotent.** `scope` is echoed into the output rather than
  consumed, so the second pass over an already-sanitized payload can see what the
  first one was told and does not erode it.

An installed copy gets what was published: the whole rail lands in the version list,
and a published conversation is restored as the widget's thread — so someone can read
how it was built and carry on from there.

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

That only helps somebody who knows to go back to the exact listing, though, which is
a fine plan for whoever wrote the code and no plan at all for a buyer — so
**`MarketplacePendingPayments`** names any stranded receipt at the top of the
catalogue, above the shelf tabs, and one tap reopens the listing it belongs to.
Mobile is what made that necessary rather than tidy: a deep-link payment leaves the
browser entirely and returns on a cold load, so an interrupted trip could otherwise
leave money spent with no thread back to it. Receipts expire after 30 days on their
own, so the banner cannot become permanent furniture.

### Repricing and re-dressing

Price, payout address, media and subcategory are the only columns an author may
change after publishing (Marketplace → **Mine**). They are all *presentation* —
everything describing what the asset **is** stays frozen by the immutability
trigger, so history can't be rewritten. Adding a screenshot to last month's listing
should not require republishing its code. Anyone who already bought a version
keeps it.

### Entitlement arrives live

`marketplace_orders` is published to Supabase Realtime, and RLS scopes the stream to
rows where the caller is the buyer or the seller. A settled order therefore
announces itself to every one of the buyer's sessions: the catalogue behind the
checkout dialog, the same listing open on a phone, a second tab left on the shelf —
all flip from **Buy** to **Install** without a poll or a refresh.
`useEntitlements()` holds that as ONE subscription for the whole app (a dozen cards
each opening a websocket would be a dozen websockets), and the checkout also marks
its own settlement locally so the surface behind it updates without waiting for the
round trip.

## Royalties on remakes

The marketplace has always modelled a widget as a *lineage*: install someone's work,
change it, publish it, and the new listing records the one it descends from. What
that lineage could not do was carry **value**. A remake sold for 20 USDC paid 20 USDC
to the remaker, and the author of the thing it was built on got a credit line on a
card.

So an author may attach a royalty to what they publish — **at most 30%** — collected
on sales of listings *descended* from it. Never on their own sales: a royalty is a
claim on derivative work, and charging yourself one is a rounding error with extra
steps. It applies to every kind, not just widgets — a bot, an agent or a theme can be
installed, changed and resold exactly as a widget can.

The control sits under the price and is **independent of it**. Giving something away
free and asking for a share when it is built on and sold is a coherent (and common)
position; tying the royalty to your own price would make it unstateable.

### How the split is decided

At checkout `create_marketplace_order` walks the parent chain upward from the listing
being bought, nearest ancestor first, and collects each distinct upstream author's
royalty. Then:

* **The 30% ceiling is on the TOTAL**, not per ancestor. Five ancestors at 30% each
  would otherwise be 150% of a sale. The budget is spent nearest-first: the ancestor
  whose work is most present in what is being sold is paid first, and a deep chain
  exhausts the budget before it reaches the distant past. That also makes each
  author's setting predictable for whoever forks them *directly* — the relationship
  they can actually see.
* **An author is paid once.** A chain passing through the same account twice collects
  at the nearest position and skips the rest.
* **The seller is never their own ancestor.** If they appear upstream that link is
  skipped; the remainder is already theirs.
* **A royalty nobody can be paid is not collected.** An upstream author with no payout
  wallet is skipped and their share stays with the seller. The alternative is charging
  a buyer for money that goes nowhere.

Amounts are computed in whole cents off the order total and **the seller takes the
remainder**, so the legs always sum to exactly what the buyer was quoted. Deriving the
seller's cut independently would leave rounding dust that either overcharges the buyer
or underpays somebody by a cent, forever.

`royalty_bps` is **frozen at publication**, like everything else describing what an
asset *is*. An author who could raise it after somebody forked them would be rewriting
a deal already struck; the way to change terms is to publish a new version, which is
what everyone forking from then on sees.

### How it is enforced

The split is written into `marketplace_order_payouts` — one row per leg — when the
buyer is quoted. The browser then builds **ONE** Solana transaction carrying every
leg, and `/api/marketplace/confirm` checks that **each** recipient's balance rose by
at least its own amount before the order settles.

A payment that pays the seller and skips the royalty does **not** unlock the asset. It
is not a partial success; it is a transaction that did not do what it was quoted to
do, and settling it would hand over the goods while quietly cancelling the royalty.

Atomic by construction — one transaction, all legs or none. No escrow, no custody, no
sweep to go wrong later: the same shape the rest of this marketplace already has. The
buyer pays the listed price and nothing on top; the checkout dialog shows the
breakdown before they sign, because a payment should never name its recipients only in
a wallet popup.

Two details the verifier depends on: legs that share a wallet are **folded by address**
before comparison (two claims on one balance would otherwise let one credit satisfy
both), and the split is read back **from the database**, never from the request body —
a buyer who could describe their own split could cancel a royalty by omitting it.

`marketplace_royalties_earned()` gives an author their settled royalty income: which
sale, of whose listing, for how much, and the transaction that paid it.

## Connecting a wallet

Four surfaces need a wallet — the checkout (*paying from*), the seller terms
(*payout wallet*), the share dialog (*paid to*) and repricing — and they all go
through **one** control, `MarketplaceWalletRow` / `MarketplaceWalletButton`, which
knows the four situations a viewer can be in:

| Situation | What is offered |
| --- | --- |
| connected | **Change** — hand it back, pick another account |
| provider injected | **Connect Phantom** — one click, nothing to type |
| phone, no provider | **Connect Phantom** — same button, reaches the app (below) |
| desktop, no provider | **Get Phantom** — install the extension |

A phone deliberately gets the *same label and the same button* as a desktop:
connecting is the same act, and `wallet.connect()` already knows whether it has a
provider to call or an app to leave for. Anything that pays or signs must gate on
**`installed || canLink`**, never on `installed` alone — that is exactly what left
every phone looking at a permanently disabled *Pay*.

Connecting is the path; **typing an address is the escape hatch**, folded behind
*Enter an address by hand* in the share and reprice dialogs. It still exists — a
hardware wallet, a treasury or someone else's address cannot be connected from this
browser — but a hand-typed payout address is the one field here where a typo
silently redirects every future sale, so it is not what the dialog puts in front of
you.

### Mobile

**No phone browser can inject a wallet provider.** Extensions do not exist on iOS or
Android, so "install Phantom" is advice that leads nowhere: the app installs and the
page still cannot talk to it. The marketplace used to end there on every phone — a
disabled *Pay* button and a link to a Chrome extension store.

There are two ways through, and both ship.

#### 1 · The deep link (the default)

`app/marketplace/phantomLink.ts` speaks Phantom's universal-link protocol, so the
phone's **own** browser keeps its tabs and its Nexow session:

```
this app → phantom.app/ul/v1/<connect | signAndSendTransaction | signMessage>
                              ?dapp_encryption_public_key&nonce&payload&redirect_link
        ← redirect_link?phantom=<action>&nonce&data      (encrypted answer)
```

The payload is encrypted with x25519-xsalsa20-poly1305 (NaCl `box`, via `tweetnacl`)
between a keypair this browser generates and one Phantom returns on connect — not
optional and not ours to choose, because a query string travels through the OS,
browser history and anything watching the redirect, and one of its fields is the
session token. That x25519 secret is **not** a spending key and cannot sign
anything, which is why `localStorage` is the right home for it: it has to outlive a
full page load, and that *is* the mechanism.

Everything else follows from one fact: **the app is not running for the middle
step.** So whatever must survive is on disk before we leave —

- `rememberIntent` / `takeIntent` — *why* we left. Phantom returns a signature and no
  idea what it was for; without this, a page coming back from a payment knows money
  moved and not which order it settled. Consumed exactly once (a reload must never
  re-settle), 20-minute TTL.
- `app/marketplace/receipts.ts` — the signature itself. Lifted out of the checkout
  composable precisely so `plugins/phantom-link.client.ts` can bank a receipt from a
  cold load with no dialog, no Supabase client and no component in sight, on the same
  tick it decrypts. After that the mobile and desktop paths are identical:
  `checkout.start()` re-quotes the same order, finds the receipt, and settles.

There is no separate mobile state machine, because *"the wallet signed and we haven't
settled yet"* was already a state this had to survive.

Phantom will not sign anything without a session, so buying (or accepting the terms)
from a phone that has never linked is **two** trips, not one. The connect intent
carries `resume: 'pay' | 'terms'`, which is what lets the second trip start by
itself — the listing page reopens its checkout, the seller dialog reopens on the step
that is now possible. Without it the first trip ends with someone connected, on a
page that has forgotten what they were doing.

#### 2 · The browse hand-off (the fallback)

```
https://phantom.app/ul/browse/<url-encoded current URL>?ref=<url-encoded origin>
```

Reopens the page inside **Phantom's own in-app browser**, which injects the provider
exactly as the extension does, after which every function in
`app/marketplace/solana.ts` runs unchanged. The current URL is carried verbatim and
every marketplace surface is addressable (`/?market=<asset-id>`), so the buyer lands
on the listing they left. Its cost is why it is the fallback: Phantom's browser is a
separate browser with its own storage, so signing in to Nexow happens again inside
it. Offered as a quiet secondary link under the wallet row, for people who would
rather browse from inside the wallet — or whose Nexow sign-in already lives there.

### Detection is state, not a snapshot

Whether a wallet is reachable was a `computed` with no reactive dependency: it
answered once, at the first render of the first surface that asked, and never again.
A provider that finished injecting a moment later stayed invisible for the rest of
the session — most sharply inside Phantom's in-app browser, where the provider and
the page race. It is now `useState` plus `waitForPhantom()`, which polls briefly and
resolves as soon as one appears.

The wallet's own events (`accountChanged`, `disconnect`) are followed too, because
neither goes through `connect()`. Without that, switching account in Phantom leaves
the app naming an address the user has left — as a **payout** address, which is
money.

## Setting up to sell

Listing something for money is a different act from sharing it, and it used to be
the same one: a price field, and no moment where anyone said what selling here
means. It means the buyer's wallet pays yours **directly**, on chain, with no
escrow, no cut, no chargeback and no refund button. `MarketplaceSellerSetupModal`
says exactly that, once, the first time someone chooses *Paid*.

The acceptance is a **wallet signature**, not a checkbox: Phantom signs a short
plain-text message naming the terms version and the payout address, and the
signature is what gets stored (`accept_marketplace_terms`). It costs nothing,
touches no chain and moves nothing — but unlike a checkbox it proves the holder of
the payout key agreed to be paid at it, which is the actual claim being made. The
message is deterministic (no timestamp, no nonce) so the signed text can be
reconstructed and checked years later, and bumping `TERMS_VERSION` requires
everyone to sign again.

## A listing is a page

Every published asset is addressable at **`/?market=<asset-id>`**
(`MarketplaceAssetPage`). A card in a scrolling catalogue and a link someone posted
are not the same object: the card is a glance among fifty, the link is the *only*
thing its recipient will see, usually with no Nexow account. So the page carries the
whole pitch — the gallery, a live preview (a widget really runs there), the
description, category · subcategory, tags, the venues it connects to, the price,
one button that buys or installs, the creator with a link to their profile, and — on
a paid listing — the payout address with a block-explorer link, so the "pays you
directly" claim is checkable rather than merely stated.

`marketplace_asset_detail` is public, so the page loads for a stranger; the paywall
is the server's, exactly as it is for the catalogue. Unlisted versions still open
(somebody's link points at them, and they may already own it) and say so.

## An empty shelf is a surface, not an error

A young marketplace is mostly empty shelves, and for a while the empty state is the
most-seen screen in the panel — six kinds plus the seller's two ledgers. It gets
treated as a real surface (`MarketplaceEmptyShelf`, `MarketplaceEmptyArt`):

- **Animated art per kind.** Cards stacking for widgets, tiles assembling for
  screens, a deck shuffling for workspaces, a bot blinking, an agent's tools in
  orbit, a palette drifting through hue, a price tag on an empty hook, a receipt
  printing. CSS-only motion; every animation stops under `prefers-reduced-motion`,
  and the pointer-lean is gated on the same query in JS because a transform written
  to a style attribute is not something a media query can switch off. The art is a
  `<button>` — it leans toward the pointer and throws sparks when clicked.
- **Two states, told apart.** *Filtered* (the shelf has things, this view doesn't)
  shows the filters themselves, each liftable on its own, plus clear-everything.
  *Unpublished* (nobody has made one) shows the way to publish THIS kind — the
  library tab for widgets/screens/workspaces, Settings → Themes for themes, since a
  catalogue panel cannot publish anything itself.
- **Where else to look.** While a shelf is empty the catalogue probes every other
  kind under the *current* filters (capped at 9, cached per filter combination) and
  offers the ones with hits. So searching "binance" on Widgets can answer "2 on
  Screens" instead of nothing at all, and a bare shelf can say whether the whole
  marketplace is empty or only this corner.

Loading is card-shaped ghosts rather than a spinner, so the shelf keeps its shape
while it fills and nothing jumps when the real cards land.

## Configuration

Everything is optional — the defaults settle on mainnet with Circle's USDC. See
`.env.example`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXOW_SOLANA_RPC_URL` | public endpoint | RPC for the verifier and the browser proxy. Point at a paid provider for real traffic; it never reaches the client. |
| `NEXOW_SOLANA_CLUSTER` | `mainnet-beta` | `devnet` for a staging deployment that moves play money. Orders do not settle on devnet unless `NEXOW_MARKET_ALLOW_DEVNET` is set. |
| `NEXOW_MARKET_ALLOW_DEVNET` | unset | `1` settles orders on devnet. Only for a deployment with its own database: a paid order in a shared one unlocks the asset in every environment. |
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
| What a widget publish actually sends (the scope projection) | `app/utils/community/widgetArtifact.ts` |
| Money primitives (amounts, addresses, memos) | `app/marketplace/usdc.ts` |
| Phantom + the USDC transfer | `app/marketplace/solana.ts` |
| Purchase state machine + stranded-receipt recovery | `app/composables/marketplace/useMarketplaceCheckout.ts` |
| Wallet, shared by seller and buyer surfaces | `app/composables/marketplace/useSolanaWallet.ts` |
| The one connect control (four states, both mobile routes) | `app/components/marketplace/WalletButton.vue`, `app/components/marketplace/WalletRow.vue` |
| Mobile deep link (encryption, intents, return parsing) | `app/marketplace/phantomLink.ts`, `app/plugins/phantom-link.client.ts` |
| Stranded-payment receipts (written from a cold load) | `app/marketplace/receipts.ts` |
| Surfacing a stranded payment so it can be finished | `app/components/marketplace/PendingPayments.vue` |
| Solana / Phantom brand marks | `app/components/ui/SolanaMark.vue`, `app/components/ui/PhantomMark.vue` |
| On-chain verification | `server/utils/solana.ts`, `server/api/marketplace/confirm.post.ts` |
| Agent / theme capture + install | `app/marketplace/agentAssets.ts`, `app/marketplace/themeAssets.ts` |
| Live entitlement (one shared realtime subscription) | `app/composables/marketplace/useEntitlements.ts` |
| The listing page + its loader | `app/components/marketplace/AssetPage.vue`, `app/composables/marketplace/useMarketItem.ts` |
| Empty shelves (two states, publish routing) | `app/components/marketplace/EmptyShelf.vue` |
| The per-kind animated art | `app/components/marketplace/EmptyArt.vue` |
| Seller terms (message, signature, acceptance) | `app/composables/marketplace/useSellerSetup.ts`, `app/components/marketplace/SellerSetupModal.vue` |
| Schema, entitlement, locked previews, orders | `supabase/migrations/0081_marketplace_paid_assets.sql` |
| Media, subcategory, public detail RPC, orders realtime, seller terms | `supabase/migrations/0087_marketplace_listing_pages.sql` |
| Publish scope: version history + conversation | `supabase/migrations/0102_widget_publish_scope.sql` |
| Visibility (public/source/compiled) + chat authors | `supabase/migrations/0110_widget_visibility_and_chat_authors.sql` |
| Royalties: chain, payout legs, split at quote time | `supabase/migrations/0111_marketplace_royalties.sql` |
| Compiled read-only enforcement | `app/widgets/compiled.ts` |
