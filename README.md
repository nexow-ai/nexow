# X by Nexow

<p>
  <a href="https://x.nexow.ai" target="_blank" rel="noopener noreferrer"><img alt="App" src="https://img.shields.io/badge/App-111111?style=for-the-badge"></a>
  <a href="https://x.nexow.ai/docs" target="_blank" rel="noopener noreferrer"><img alt="Docs" src="https://img.shields.io/badge/Docs-22863a?style=for-the-badge"></a>
  <a href="https://x.nexow.ai/?marketplace" target="_blank" rel="noopener noreferrer"><img alt="Marketplace" src="https://img.shields.io/badge/Marketplace-008ECF?style=for-the-badge"></a>
</p>

[![CI](https://github.com/nexow-ai/nexow/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nexow-ai/nexow/actions/workflows/ci.yml)
[![Deploy](https://github.com/nexow-ai/nexow/actions/workflows/deploy.yml/badge.svg)](https://github.com/nexow-ai/nexow/actions/workflows/deploy.yml)
[![Release](https://img.shields.io/badge/release-v0.54.0-22863a)](https://github.com/nexow-ai/nexow/releases/latest)
[![Nuxt](https://img.shields.io/badge/Nuxt-4-00DC82?logo=nuxt&logoColor=white)](https://nuxt.com)
[![Vue](https://img.shields.io/badge/Vue-3-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com)
[![bun](https://img.shields.io/badge/bun-package%20manager-000000?logo=bun&logoColor=white)](https://bun.sh)
[![License](https://img.shields.io/badge/License-Proprietary-111111)](#)
[![Security](https://img.shields.io/badge/Security-policy-B91C1C)](./docs/SECURITY.md)

AI-native workspace for live dashboards, operated as **X by Nexow**.

Describe a widget in plain language and X generates its source, runs it in a
sandboxed iframe, and lays it out on a free-form canvas. Live data arrives
through pluggable connectors — brokers, exchanges, wallets, databases, social
feeds, open data, and more. Cloud bots watch those sources while the tab is
closed. A marketplace, community, and collaboration layer let people share,
sell, and build together. This repository is the full application.

| | |
|---|---|
| Version | [Latest release](https://github.com/nexow-ai/nexow/releases/latest) — semantic-release on `dev` / `main` · [CHANGELOG](./CHANGELOG.md) |
| Product | **X by Nexow** — signed-in SPA dashboard; public profiles and `/docs/**` are SSR |
| Runtime | Node.js ≥ 22 · [Nuxt 4](https://nuxt.com) · Vue 3 · [@nuxt/ui](https://ui.nuxt.com) · Tailwind CSS 4 |
| AI | Anthropic SDK (Claude) — browser BYOK or credit-gated Nitro routes |
| Backend | Supabase (Auth, Postgres, Realtime, Storage) · Stripe · USDC on Solana |
| Where it runs | production [`x.nexow.ai`](https://x.nexow.ai) · staging [`x-stg.nexow.ai`](https://x-stg.nexow.ai) · development [`x-dev.nexow.ai`](https://x-dev.nexow.ai) |
| Deploy | Cloudflare Workers (`cloudflare_module`) · cron for bots, billing, docs purge |
| Package manager | [bun](https://bun.sh) |
| i18n | English · Spanish |
| License | Proprietary |
| Security | [docs/SECURITY.md](./docs/SECURITY.md) · [docs/PRIVACY.md](./docs/PRIVACY.md) |

## Documentation

This file is the product tour. Depth lives next to the subject — start in
[`docs/`](./docs/). In-app docs while the process is up:
[https://x.nexow.ai/docs](https://x.nexow.ai/docs).

### Architecture and product

| Document | Contents |
|---|---|
| [Architecture](./docs/architecture.md) | System context, layers, boot order, storage modes, sync engine, connector data flow |
| [Connectors](./docs/connectors.md) | Venue index, adapter contract, four documentation layers, how to add a venue |
| [Browser-direct connectors](./docs/browser-direct-connectors.md) | CORS-direct authenticated calls, per-venue matrix, security model |
| [Cloud sync](./docs/cloud-sync.md) | Cloud-default vs privacy mode, hydration, outbox, realtime replication |
| [Wires](./docs/wires.md) | Event graph between widgets, loop-free delivery (`scripts/wire-harness.mjs`) |
| [Widget docs and files](./docs/widget-docs-and-files.md) | Per-build README, Docs tab, upload / download of a widget tree |
| [Widget APIs](./docs/widget-apis.md) | Published endpoints under `/{user}/api/widgets/...`, auth scopes, lineage |
| [Widget apps](./docs/widget-apps.md) | Widget app backends and Workers for Platforms dispatch |
| [Web embeds](./docs/web-embeds.md) | iframe → server → remote-browser ladder |
| [Virtual machines](./docs/virtual-machines.md) | Insert PC: cloud VMs streamed as noVNC widgets, metered by time |
| [Phones](./docs/phones.md) | Cloud Android handsets (Genymotion) with optional real numbers (Twilio): lifecycle, persistence, numbers, ops |
| [Deep links](./docs/deep-links.md) | URL contract for panels, workspaces, screens, marketplace listings |
| [Starter widgets](./docs/starter-widgets.md) | How the Examples pack is built, smoked, and seeded |

### Account, commerce, and device

| Document | Contents |
|---|---|
| [Devices](./docs/devices.md) | Session ledger, revocation, IP geolocation / deny list, privacy-mode recording |
| [App Lock](./docs/app-lock.md) | PIN that seals the device vault |
| [Native capabilities](./docs/native-capabilities.md) | PWA device APIs and the capability registry |
| [Desktop app](./docs/desktop-app.md) | The Qt desktop app: downloads, building on macOS / Windows / Linux, publishing |
| [Sharing and selling](./docs/marketplace-payments.md) | Share dialog, what travels per kind, USDC-on-Solana rail |
| [Marketplace social](./docs/marketplace-social.md) | Feed cards, installs, and social surface for listings |
| [Deployment secrets](./docs/deployment-secrets.md) | Worker secrets, env surface, how to list and push keys |

### Measurement and quality

| Document | Contents |
|---|---|
| [Performance telemetry](./docs/performance-telemetry.md) | Client / Worker perf signals |
| [Perf e2e](./docs/perf-e2e.md) | End-to-end performance lane |
| [CHANGELOG](./CHANGELOG.md) | Versions cut by semantic-release |

### Legal

| Document | Contents |
|---|---|
| [SECURITY.md](./docs/SECURITY.md) | Security model, vaults, App Lock, reporting notes |
| [PRIVACY.md](./docs/PRIVACY.md) | What is stored, where, and the privacy-mode choice |

## Contents

- [What you can do](#what-you-can-do)
- [Canvas, workspaces, and screens](#canvas-workspaces-and-screens)
- [Widgets](#widgets)
- [Wires](#wires)
- [Library](#library)
- [Connectors](#connectors)
- [Copilot](#copilot)
- [Bots](#bots)
- [Agents](#agents)
- [Themes](#themes)
- [Marketplace](#marketplace)
- [Community](#community)
- [Live collaboration](#live-collaboration)
- [Sharing and public profiles](#sharing-and-public-profiles)
- [Account, plans, and credits](#account-plans-and-credits)
- [Security and privacy](#security-and-privacy)
- [Device and PWA](#device-and-pwa)
- [Deep links](#deep-links)
- [How AI generation works](#how-ai-generation-works)
- [Stack](#stack)
- [Layout](#layout)
- [Requirements](#requirements)
- [Setup](#setup)
- [Development](#development)
- [Testing](#testing)
- [Branch promotion](#branch-promotion)
- [Releasing](#releasing)

---

## What you can do

X is a single workspace, not a pile of separate tools. Everything below lives in
one chrome: a canvas, a header of panels, a movable dock, and a workspace
sidebar.

- **Build** live widgets from a prompt — charts, maps, tables, tickers, embeds,
  cameras, notes, anything the model can write against your connections.
- **Compose** those widgets into screens, group them, wire them so they react to
  each other, and archive the result as a reusable library item.
- **Connect** 90+ venues (brokers, crypto exchanges, prediction markets, DEXes,
  data vendors, SQL/NoSQL/vector databases, wallets, social platforms, scrapers,
  and keyless open-data APIs).
- **Automate** with cloud bots that fire alerts and push signals into widgets
  while the browser is closed.
- **Ask Copilot** to search the web, read your connections and widgets, and
  build new ones.
- **Design** the whole UI as a theme — colors, fonts, radius, density, canvas
  pattern, splash loader — and publish it.
- **Share or sell** widgets, screens, workspaces, bots, agents, and themes on
  the marketplace (free or USDC-on-Solana, wallet to wallet, no platform cut).
- **Publish** a screen to your public profile, invite contacts to edit it live,
  or post widgets and media to the community feed.
- **Install** the app as a PWA: push notifications, camera, NFC, share-to-Nexow
  from other apps, shake-to-report.

A new account is seeded with an **Examples** workspace — a pack of finished
starter widgets, each carrying the real conversation and version history that
built it, so the first thing you open is something you can take apart.

---

## Canvas, workspaces, and screens

A **workspace** is a named set of screens (the largest unit you can save or
publish). A **screen** is one full dashboard layout. The workspace sidebar
switches between them; you can rename, icon, lock, share, or remove each one.

The canvas is free-form:

- Drag, resize, maximize, minimize, collapse to a tile, hide the header, lock
  a widget so it cannot move.
- Multi-select (Shift-click) to **group** widgets. Groups can be a mosaic or
  tabs, moved as a unit, and archived when closed.
- **Join** widgets into a tighter layout that still keeps each widget's identity.
- Neighbor-aware resize: growing a widget can push adjacent ones instead of
  stopping at their edge.
- Auto-layout from the toolbar: balanced rows, equal grid, one-hero focus,
  full-height columns, or stacked rows. Arranges widgets, images, videos, and
  board elements together.
- Canvas zoom (independent of page zoom), undo/redo, lock the whole dashboard,
  or clean it.
- **Board elements** sit beside widgets: text, sticky notes, rectangles,
  ellipses, lines, arrows, images, and videos — with color, stroke, rotate,
  z-order, and lock.
- Drop images onto the canvas. Open a camera widget. Insert a website (see
  [Web embeds](#web-embeds) below).
- Right-click almost everything — widgets, panels, the header, the dock — for
  context menus.
- Autohide the header and the workspace sidebar. Show or hide the toolbar and
  dock. Full-screen the app. Page zoom in 10% steps.

The **dock** floats along an edge (top, right, bottom, or left). Drag the
handle to move it, right-click to pick what it shows, and shrink it when idle.
It holds panel shortcuts plus notifications and messages.

The **toolbar** is also configurable: add widget, quick insert, auto-layout,
screenshot / record, undo, redo, lock, clean, color mode, credits, cloud sync,
and workspace sidebar.

### Layouts and capture

- **Screenshot** a dashboard (crop before save) or **record video** of the
  screen, the whole tab, or just the canvas — optional camera bubble,
  microphone, and tab audio, up to 10 minutes. Save locally, share, or publish.
- Record a single widget on Chromium desktop.

### Web embeds

A website is a first-class widget. Type a URL (toolbar globe, canvas
right-click, or a prompt that is just an address) and it lands in a normal
widget box — resize, groups, wires, publish.

Not every site allows framing, so embeds climb a ladder:

1. **Direct iframe** — the site itself (Supporter).
2. **Server service** — a script-free copy fetched through the server (Sponsor).
3. **Remote browser** — a real Chrome at Browserbase, streamed in (Sponsor;
   never started automatically).

Links inside widgets and Copilot answers can open as canvas widgets instead of
new tabs (Settings → General). Hold ⌘/Ctrl to force a browser tab.

---

## Widgets

A widget is a live panel: generated JavaScript that runs in a sandboxed iframe
and talks to the host through a `ctx` bridge (data, embeds, events, storage).

### Create

On an empty tile you can:

- **Describe a widget** in natural language (“BTC/USDT 1h candles with a 20-period
  MA”, “map of recent USGS earthquakes”, “table of the latest rows from my
  Postgres”).
- Add a photo, share the camera, insert a website, or drop in something from
  the library.

Generation is a visible tool loop: the model reads venue docs, probes
endpoints, writes code, and a verifier checks the build. Failed checks get
repaired in the same turn. Activity shows as thinking / reading / probing /
writing / verifying.

Follow-up chat edits the same widget. Every successful build is a **version**
with git-style history: jump to the message that produced it, load an older
commit, see forks and marketplace lineage (“remake of @someone’s v3”).

You can also open the generated source, inspect logs, and hand-edit.

### Docs and files

A widget is a folder of files, so it has the two things a folder needs.

- **Docs tab** (before Code) renders the widget's `README.md` and any
  `docs/*.md`, for the version the rail is pointing at. Every build writes and
  updates the README — what the widget shows, where its data comes from, what
  each file is for — enforced by the prompt, by the file tools, and by the
  verifier's repair round.
- **Upload** (Code tab) adds `.js` / `.json` / `.css` / `.md` files from disk;
  **Download** takes the whole tree as a zip. Both work on the version you are
  reading, and an upload commits a real version like any other edit.

Details: [`docs/widget-docs-and-files.md`](docs/widget-docs-and-files.md).

### Its own API

After the Code tab, a widget has an **API** tab: a Swagger-style console over the
endpoints it publishes under your profile.

```
GET  /alice/api/widgets/btc-tracker/quotes/latest?symbol=EUR_USD
POST /alice/api/widgets/btc-tracker/notes/add
```

Each endpoint is `public` (anyone), `user` (any Nexow account) or `owner` (only
you). Handlers are declarative step pipelines, not code — so what an endpoint can
reach is decidable by reading it.

The point is what a `public` endpoint can safely serve: it runs server-side with
**your** stored connection, so someone who has no account at your broker or
database can read the slice you published, and never sees your keys. POST
endpoints let a widget receive data instead of only displaying it, and `ctx.api`
lets one widget call another's endpoints.

Installing a widget keeps its lineage, so an installed copy reads the author's
live endpoints. Forking mints a new one, so a fork gets no reach into the
original author's credentials.

Details: [`docs/widget-apis.md`](docs/widget-apis.md).

### Live on the canvas

- Per-widget zoom, download as image, send image or data to Copilot or to a
  new community post.
- Publish to the marketplace or the community feed from the widget menu.
- **Usage badge** on community widgets that persist scores or progress.
- **Live rooms** on public widgets: a shared board other people can join
  (everyone / followers / friends / a tagged group). Participants see names
  and avatars. Wallet widgets can *propose* transactions; every send still
  needs explicit approval.
- Widgets cannot fetch the network directly. They go through `ctx.data.http()`
  or a connected venue, so credentials never leak into sandbox code.

### Starter pack

New accounts get an Examples workspace covering the keyless venues a brand-new
user can already read: weather, earthquakes, FX, world clock, open-data maps,
prediction markets, crypto public books, social feeds, and more. Each template
is an ordinary marketplace listing under the official account — same lineage,
install path, and royalty chain as anyone else's work.

---

## Wires

A **wire** carries events between two widgets: change a symbol in A and the
chart in B loads it. Turn on **two-way** so they stay in sync.

Describe the wiring in English (“when I pick a row here, filter the other
widget”) or drag from a widget's port onto another. Wires can also attach a
**connection, bot, or agent** so the widget is rebuilt against that source.

Wires compose into a **graph**, not just pairs. Wire A to B and B to C and a
change in A reaches C; wire two widgets to a shared hub and a pick in either
spoke reaches the other. You never have to make a widget echo what it was
given — the app carries a change across the whole graph itself, and follows
causality so a two-way wire can't loop.

Wires have their own generated code, version history, enable/disable, and a
test harness (send a topic/payload as if the source widget emitted it). They
can span screens and workspaces — though a widget in a workspace you are not
looking at isn't running, so it catches up when you switch to it.

How it works: [`docs/wires.md`](docs/wires.md).

---

## Library

The Widgets panel is a personal archive, not just a list of what is on screen.

| Tab | What it holds |
|---|---|
| On canvas | Every widget on every screen of the current workspace — locate, hide, rename |
| Library | Saved widget templates. Close a widget that has code and it lands here. Drag a copy back onto any screen. Full version history per family |
| Groups | Live groups on the canvas, plus archived groups you can drop back |
| Screens | Live screens of this workspace, plus whole dashboards saved for reuse |
| Workspaces | Live workspaces and archived multi-screen setups |

Search, sort (recent / name / versions), multi-select delete, and publish any
saved item to the marketplace from here.

---

## Connectors

A **connector** (also *connection* or *venue*) is any external broker, exchange,
database, spreadsheet, wallet, social platform, or service a widget can read
or act on.

The catalog is organised into Markets, Wallets, Socials, Databases, APIs, and
Services. Filter by capability (market data, trading, SQL, vector, social feed,
web scrape, …), asset class, instrument, region, chain, and connectivity.
Venues show as connected, public (keyless), beta, or coming soon.

**What is already connectable** includes:

- **Brokers** — OANDA, Interactive Brokers, Alpaca, TradeStation, Tradovate,
  tastytrade, Charles Schwab, Robinhood, Saxo, FXCM, Rithmic, …
- **Exchanges** — Binance, Coinbase, Kraken, OKX, Bybit, KuCoin, BitMEX,
  Deribit, LMAX / LMAX Digital
- **Prediction** — Kalshi, PredictIt, Polymarket
- **DEXes / on-chain** — Hyperliquid, Jupiter, Curve, PancakeSwap
- **Market data** — Alpha Vantage, Massive, Twelve Data, Finnhub, Intrinio,
  Databento, EODHD, IQFeed, Trading Economics
- **Aggregators** — CCXT, Dome
- **Databases** — PostgreSQL, MySQL, MongoDB, ClickHouse, Snowflake, BigQuery,
  Google Sheets, and vector stores (Pinecone, Qdrant, Weaviate, Milvus)
- **Wallets** — MetaMask, Phantom, Ledger, Coinbase Wallet, Trust Wallet
- **Social** — X, Bluesky, Mastodon, Reddit, Discord, Telegram, Lemmy, DEV,
  Hacker News, YouTube, Spotify, Strava
- **Services** — Browserbase and other remote browsers, Firecrawl / Apify /
  Bright Data, Tavily, Custom API, Open-Meteo, USGS, World Bank, NASA, GDELT,
  Wikipedia / Wikidata, OpenSky, Overpass, Nominatim, FRED, Frankfurter, …

Keyless venues work with nothing connected. Keyed venues store credentials in
the device vault (privacy mode) or the server-encrypted vault (cloud mode).
Where the venue's CORS policy allows it, authenticated calls can go
**browser-direct** and skip the Nitro proxy — see
[browser-direct connectors](docs/browser-direct-connectors.md).

Connect once; widgets, Copilot, and bots reuse the same account. Cloud bots
need an explicit “enable for cloud” consent so credentials can be used with no
tab open.

The full venue index, adapter contract, and how to add a venue live in
[`docs/connectors.md`](docs/connectors.md).

---

## Copilot

An in-app analyst that runs as a local session. It can:

- Search the web and cite sources
- List, read, and create dashboard widgets
- Query connected databases, market data, social feeds, and accounts
- Optionally use **trade tools** (always confirm before executing)

Controls on every chat: connectors, widgets, web, trading, and reasoning
(fast / balanced / deep). Compact older turns to free context. Attach images
or widget data. CRT mode is optional chrome.

History is a list of threads you can reopen. Skills live on their own tab, and
so does **Kwami** — a live 3D companion (from the `kwami` library) you shape, and
that reacts to your voice.
Copilot uses the same AI billing as widget codegen — platform credits or your
own Anthropic key.

---

## Bots

Cloud automations that keep watching after you close the tab. They check
public or connected data on a heartbeat, fire alerts, and can push signals
straight into widgets.

**Build** from a ready recipe, by describing an alert in English (“tell me
when BTC drops 5% in an hour”), or by wiring the graph by hand. Bots watch
markets, weather, earthquakes, social signals, and similar public sources.
They do not place orders.

**Delivery**

- Inbox notifications (and push, if the device is subscribed)
- The widget event bus
- Append every signal as a row in your own database (Postgres, ClickHouse, …)

**Mission Control** is a fleet view: health, runs, signals, errors, next
heartbeat, and which bots need attention.

Cloud connections are opt-in and encrypted. Privacy mode pauses bots and
removes their cloud rows. Published bots travel as spec only — installers
wire in their own connections; installed bots arrive **paused**.

---

## Agents

AI agents with a **harness**: model, long-term memory, skills, tools,
knowledge sources, and triggers. Configure them on an orbit UI, write
instructions, pick an accent and icon, then test in-browser against your own
key.

Tabs: Build, Test, Runs. Deploy to Cloudflare Workers is coming soon.
Published agents share instructions, tools, and cadence; memory, cloud
connections, and unattended-trading consent never travel. Installed agents
arrive **undeployed**.

---

## Themes

Appearance is a first-class object, not a pile of settings. A theme covers:

- Light / dark / system, accent (solid or gradient), custom neutrals
- Fonts (sans + mono), radius (app and widgets separately), density
- Canvas background, grid pattern and scale, vignette, aurora
- Surfaces, text tones, widget up/down colors, elevation, glass
- Logo (full / icon / none / account upload), splash loader style
- Panel, modal, toast, and profile chrome

Create, duplicate, export, apply, and publish. Installing a marketplace theme
adds it to the library and **never auto-applies** — you choose when to paint
the UI. Themes live in Settings → Themes; community themes are on the
Marketplace's Themes shelf.

---

## Marketplace

One share dialog, six kinds: **widget, screen, workspace, bot, agent, theme**.

- List for free or set a **USDC** price. Buyers pay straight to the seller's
  Solana wallet (Phantom or a pasted address). No escrow, no platform cut.
- Widgets can ship the active version only, or the whole history, and
  optionally the conversation that built them. Credentials, token spend, and
  chat attachments never travel.
- Screens and workspaces ship geometry, widget code, and wires — not prompts
  or chat history.
- Description, category, subcategory, tags, screenshots, and an optional demo
  clip.
- Remakes keep lineage: publishing a copy you installed credits the origin
  author before anything ships.
- Browse by kind, category, connector, or search; sort by installs or recency;
  preview widgets live; install onto the canvas.
- Your listings, purchases, and earnings live under Marketplace → Store.
- Paid listings are not announced on the community feed (a feed card installs
  in one tap, which is the wrong door for something people pay for). Free
  listings can optionally post there.

Details: [`docs/marketplace-payments.md`](docs/marketplace-payments.md).

---

## Community

A social layer beside the canvas — also available as a full-page feed.

- **Discover** — posts from everyone, people you follow, or friends (mutual
  follows). Filter by images, videos, widgets, bots, agents; mosaic and reels
  views.
- **Compose** — text, images, video, an attached widget, mentions, hashtags.
  Send a widget screenshot or its data straight into a new post.
- **Rooms** — public (anyone can join) or private (friends). Shared assets,
  member list, cover image.
- **Messages** — DMs once you follow each other; group chats (up to 12
  friends).
- **Boards** — moodboards of widgets, media, and links. Public or private;
  feature one on your profile. **Share to Nexow** from TikTok, Instagram,
  YouTube, or any app lands a link tile on a board (`/share?url=…`).
- **You** — your posts, an inbox of comments/replies/mentions, and badges.
- **Contacts** — private tags (Friend, Family, Work, …); add by username or
  email invite.
- **Reputation** — points and badges (Pioneer, Storyteller, Crowd pleaser, …)
  from posting, publishing, installing, and being part of the community.
  Levels from Bronze through Legend.
- **DAO** — on-chain governance on Solana (SPL Governance). Your reputation level
  is your vote (soulbound, can't be bought or moved); join with Phantom. Propose
  roadmap items, USDC/credit grants, bounties and creator revenue share; voting is
  free (Nexow pays the fee), proposals cost a refundable SOL deposit. Two
  treasuries: on-chain USDC and a credits pool. A council can veto at launch.
- Report posts, edit within an hour, copy links, native share.

Public profiles are at `/{username}` (server-rendered). Shared dashboards are
at `/{username}/d/{slug}`. Marketplace listings have their own pages.

---

## Live collaboration

Invite contacts onto a **specific screen**. You see each other's cursors;
moves, resizes, and prompts land for everyone at once. Nothing becomes public
— only invited people can open the link.

- Roles: **owner**, **editor** (move, resize, add, prompt), **viewer** (watch
  and point).
- Presence: editing / viewing / idle / away.
- Seat limits follow the host's plan. Guests never need a plan to join.
- Optional: let collaborators spend *your* AI credits, up to a cap.
- End the session and everyone disconnects; the screen stays yours.
- Collaborators see the screen under a Shared workspace.

---

## Sharing and public profiles

Three different “share” paths, on purpose:

| Path | What visitors get |
|---|---|
| **Marketplace listing** | Installable asset (free or paid) |
| **Community post** | A feed card people can like, comment, and (for free widgets) install |
| **Public screen** | A read-only dashboard on your profile |

Public screens publish a snapshot. Widgets that run on keyless data stay
**live** for visitors; widgets that need your API keys show a **frozen**
capture from the last publish. Updating your private screen does not change
the public copy until you publish again.

---

## Account, plans, and credits

The Account panel is profile, reputation, inbox, contacts, usage, notices, and
plans. Your marketplace ledger lives in Marketplace → Store; security in Settings.

**Cloud sync** is the default. Changes on any device converge in realtime
(widgets, layout, settings, connections). The header chip shows live /
syncing / offline / updates / diverged. You can run **realtime** (auto-save)
or **review & confirm**. Revert discards unsaved local edits and restores the
last cloud snapshot.

**Privacy mode** (per account) keeps everything on that device: IndexedDB
only, no cloud workspace copy, bots paused. Switching modes *moves* data, it
does not copy it.

### Plans

| Plan | For |
|---|---|
| **Free** | Unlimited screens, workspaces, widgets, and browser connections; device sync; signup credits; Copilot; community and marketplace |
| **Supporter** | Monthly credits, more bots and agents, a Copilot per workspace, gradient accent, extra appearance options, web embeds |
| **Sponsor** | Large monthly credits, Connector Builder, a Copilot per screen, custom logo, server / remote-browser embeds |
| **Partner** | Private infrastructure, white-glove setup, custom development |

Credits also sell as one-time Stripe packs. Usage is itemised by area
(widgets, wires, titles, bots, agents, Copilot) with input / output / cache
tokens.

---

## Security and privacy

- **Auth wall** on `/` — the dashboard requires a session. Public profiles and
  `/docs/**` stay public.
- **App Lock** — a per-device 4-digit PIN. Not a screensaver: it wraps the
  device vault key so stored secrets (BYOK key, connection credentials, banked
  sessions) are ciphertext while locked. See [`docs/app-lock.md`](docs/app-lock.md).
- **Devices** — Settings → Devices is a session ledger: every browser signed
  in, last seen, IP geolocation, login history. Sign one out (clears its local
  copy), sign out everywhere else, or block an IP / CIDR. Country allow-lists
  are supported. New-device sign-ins raise a notice.
- **Backup & restore** — export a file of the local workspace; optionally
  include connections and API keys, encrypted with a passphrase you choose
  (not stored anywhere). Restore replaces this browser's data.
- **AI keys** — in private mode the Anthropic key lives only in this browser
  and is sent straight to Anthropic, never to Nexow servers.
- Bug reports can attach diagnostics (browser + URL, no personal data). Shake
  the phone to open the form.

---

## Device and PWA

X installs as a Progressive Web App (home screen / taskbar). Settings → This
device tells the truth about what *this* browser can do — support is uneven
across iOS, Android, and desktop, so every capability is probed rather than
assumed.

| Area | Capabilities |
|---|---|
| Notifications | Web push (bots, DMs, community, billing) even when the app is closed; local alerts while a tab is open; icon badge |
| Screen | Wake lock, orientation lock (installed apps) |
| Capture | Camera, microphone, screen recording, barcode / QR scan |
| Input | Speech dictation, haptics, shake-to-report, motion |
| Sharing | Web Share, share files, clipboard, contact picker, NFC write of your profile link |
| Files | File system access, “Open with Nexow” file handling |
| Other | Persistent storage, idle detection, network information, background / periodic sync |

On iOS, push and badging exist only after a home-screen install — the UI says
so instead of “unsupported”.

---

## Deep links

Every addressable surface is a query string, and every one round-trips: what
you see is what a shared link reopens.

```
/?marketplace                Marketplace panel
/?connectors=binance         Connections, focused on Binance
/?account=plans              Account → Plans
/?x=1&y=2                    1st screen of the 2nd workspace
/?market=<id>                one marketplace listing
/?notifications              dock notifications
```

The canvas is addressed as a coordinate — `y` counts down the workspace rail, `x`
across that workspace's screen tabs, both 1-based — and the `?w=`/`?screen=` name
form it replaced is still read.

They compose: `/?x=1&y=2&connectors=binance`. Settings → General
→ Address bar controls whether the URL stays in sync as you navigate (or stays
clean after a shared link is opened).

Full contract: [`docs/deep-links.md`](docs/deep-links.md).

---

## How AI generation works

Two paths, same model loop:

| | **Private (BYOK)** | **Platform** |
|---|---|---|
| Who pays | Your Anthropic key | Nexow credits |
| Where it runs | Your browser, straight to Anthropic | Server routes, credit-gated |
| Key storage | IndexedDB / device vault | Operator key on the worker |

The dashboard requires sign-in. Platform routes authenticate and reserve
credits before any spend: anonymous callers get `401`, empty balances `402`.
You can opt a deployment out of platform codegen (`NEXOW_PLATFORM_CODEGEN=0`)
so it is BYOK-only.

Widget codegen, wires, titles, Copilot, bot descriptions, and agent tests all
draw from the same credit ledger (or the same private key).

---

## Stack

| Layer | |
|---|---|
| App | Nuxt 4, Vue 3, Nuxt UI, Tailwind CSS 4 |
| State | Nuxt `useState`; cloud-default rows in Supabase, or IndexedDB in privacy mode |
| AI | Anthropic SDK (Claude), browser BYOK or credit-gated Nitro routes |
| Data | Pluggable `MarketProvider` adapters + Nitro proxy; optional CORS-direct |
| Sync | Per-entity outbox + Supabase Realtime |
| Commerce | Stripe (plans + credit packs); USDC on Solana for marketplace sales |
| i18n | English and Spanish |
| Deploy | Cloudflare Workers (`cloudflare_module` preset), cron for bot ticks and billing sweep |

---

## Layout

```
app/                 Nuxt app: pages, panels, widgets, connectors, copilot, sync, themes
  connections/       Venue adapters + catalog
  widgets/           Canvas runtime, codegen bridge, docs/files helpers
  sync/              Cloud outbox + realtime hydration
  codegen/           Prompt loop, verifier, tool runners
server/              Nitro API, middleware, scheduled tasks
  api/               HTTP routes (auth-gated platform paths, public profiles, webhooks)
  tasks/             Cron: bots, billing, docs purge, widget builds, agents, VMs
  widgetApps/        Workers for Platforms dispatch helpers
workers/             Sidecar Workers (e.g. widget-apps outbound)
shared/              Cross-boundary types and constants
starter/             Examples workspace pack: templates, build / smoke / seed scripts
supabase/            Schema, migrations, local stack notes
docs/                Architecture and product depth (see Documentation above)
test/                Vitest: unit, components, server, live, performance
scripts/             Ops helpers (secrets, Stripe, official account, harnesses)
extension/           Browser extension companion
i18n/                Locale catalogs (en, es)
wrangler.jsonc       Cloudflare Workers deploy config (envs, crons, custom domains)
```

Single repo — not a monorepo. The signed-in dashboard is client-only; public
profiles and `/docs/**` are server-rendered.

---

## Requirements

- Node.js ≥ 22
- [bun](https://bun.sh) (the package manager for this project)

---

## Setup

```bash
git-crypt unlock ~/.config/git-crypt/nexow.ai/nexow.key   # once per machine
bun install
```

`.env` is committed encrypted with git-crypt. The working tree stays plaintext;
the blob in git is ciphertext. Plaintext `.env.*` overrides stay gitignored, and
the key file is never committed. Without the unlock key, copy from
[`.env.example`](./.env.example).

No operator keys are required to run locally if users bring their own Anthropic
key (Settings → General, private mode). Widget codegen then runs in the
browser — nothing is sent to the server for those calls.

The server-side (platform) codegen path is **on by default**: signed-in users
can spend credits instead of bringing a key. Those routes are credit-gated, so
they cannot drain an operator key for an anonymous caller. Provide a server key
so platform mode has something to spend:

```bash
# .env
NUXT_ANTHROPIC_API_KEY=sk-ant-...   # operator key, only spent in platform mode
# NEXOW_PLATFORM_CODEGEN=0          # opt OUT: BYOK-only deployment (routes return 503)
# NUXT_CODEGEN_SECRET=…             # optional: also require this header on those routes
```

---

## Development

```bash
bun run dev          # http://localhost:3000
bun run build        # production build (Cloudflare Workers preset)
bun run preview      # preview the production build
bun run deploy:dev   # build + wrangler deploy --env dev
bun run deploy:stg   # build + wrangler deploy --env stg
bun run deploy:prod  # build + wrangler deploy (production)
```

Local scheduled sweeps stay off under `nuxt dev` unless `NUXT_DEV_TASKS=1`.

---

## Testing

```bash
bun run typecheck       # nuxt typecheck — what a PR into dev runs
bun run test            # vitest watch
bun run test:ci         # single run
bun run test:coverage   # with coverage (the stg gate merges shards against a floor)
bun run test:live       # opt-in live connectors / codegen (needs real keys)
bun run test:perf       # opt-in UI performance harness
bun run perf:budget     # bundle size budget
```

CI depth follows the promote path: PRs into `dev` typecheck only; PRs into
`stg` typecheck then the full coverage suite. See [Branch promotion](#branch-promotion).

---

## Branch promotion

Work lands only along this path:

```
feature/*  →  PR  →  dev  →  PR  →  stg  →  clone  →  main
```

**Who can open a PR**

- Into **`dev`**: any feature branch.
- Into **`stg`**: only `dev`. The **Branch promotion** workflow closes
  anything else.
- Into **`main`**: only `stg`. Anything else is closed.

**No direct commits** on `main` or `stg`. `.husky/pre-push` rejects
`git push` to those branches. Open a `dev` → `stg` PR instead.

**After `dev` → `stg` merges**, **Sync stg to main** clones `stg` onto
`main` with a merge commit (`chore: promote stg to main`). This org does
not let GitHub Actions open PRs, so the clone is a bot push, not a
`stg` → `main` pull request. Application code stays identical. `main` may
then add a `chore(release):` commit; that version bump comes back onto
`dev` on the next release back-merge.

**CI** is split so a `dev` review is not blocked for ~45 minutes:

| Event | What runs |
|---|---|
| PR into `dev` | Typecheck only |
| PR into `stg` | Typecheck + full coverage suite (the production gate) |
| Push to `stg` / `main` | No suite — already gated on the `stg` PR. Deploy (and the `main` release) proceed from that result. |

Native GitHub rulesets / classic branch protection need Pro/Team on a
private repo (this org is on Free), so the hook + workflows are the
enforce path. After upgrading, add matching rulesets (block direct
pushes / force-pushes on `main` and `stg`, require the promotion check)
so the server rejects them too.

---

## Releasing

Releases are **commit-driven** via
[semantic-release](https://semantic-release.gitbook.io/) — there is no manual
changelog or version bump. Commit messages follow
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`chore:`, …). Version math lives in `.releaserc.cjs`.

| Promote | Bump | Example |
|---|---|---|
| **`dev`** (every releasable push) | **+0.0.1** patch, as a prerelease | `0.8.11` → `0.8.12-dev.1` → `0.8.12-dev.2` |
| **`stg` → `main`** (the clone) | **+0.1.0** minor, stable | `0.8.11` → `0.9.0` |

`stg` does not cut a version of its own. The +0.1.0 happens when **Sync
stg to main** clones `stg` onto `main` and Release runs there.

- **`dev`** is the **prerelease** line. GitHub Releases are marked
  Pre-release. Further pushes on the same patch keep incrementing the
  `-dev.N` suffix until the next +0.0.1.
- **`main`** is the **stable** line. That +0.1.0 publishes on the default
  channel, then back-merges `main` into `dev` so both branches share the
  same baseline. `package.json` / `CHANGELOG.md` conflicts during that
  back-merge are resolved in CI by keeping `dev`'s package contents while
  adopting `main`'s released version. The suite is not run again on
  `main` — it already passed on the `dev` → `stg` PR.

While the product is pre-1.0, neither line cuts a **major**. Reserve
`1.0.0` for the deliberate stable launch — change `.releaserc.cjs` when
you are ready to promote majors again.

Never edit `CHANGELOG.md` by hand.
