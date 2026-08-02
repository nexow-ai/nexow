# Nexow architecture

Complete system overview for developers. Nexow is an **AI-native dashboard builder**: users
describe widgets in natural language, Nexow generates code, runs it in sandboxed iframes,
and routes live market data through pluggable venue connectors.

**Stack:** Nuxt 4 (Vue 3) full-stack app deployed to **Cloudflare Workers**, with
**Supabase** as the cloud backend (Auth, Postgres, Realtime, Storage). Single-repo layout
— not a monorepo.

For sync-engine detail see [cloud-sync.md](./cloud-sync.md). For privacy policy see
[PRIVACY.md](./PRIVACY.md).

---

## 1. System context

```mermaid
flowchart TB
    subgraph Users["Users"]
        Browser["Browser PWA<br/>(dashboard + widget sandboxes)"]
        Visitor["Public visitor<br/>(profile pages)"]
    end

    subgraph Nexow["Nexow — Nuxt 4 on Cloudflare Workers"]
        SPA["Client SPA<br/>/ workspace (SSR off)"]
        SSR["SSR pages<br/>/[username] profiles"]
        Nitro["Nitro API<br/>55 routes + middleware"]
        Cron["Scheduled tasks<br/>bots:tick · billing:sweep"]
    end

    subgraph Supabase["Supabase"]
        Auth["Auth (PKCE, cookies)"]
        PG[("Postgres<br/>user_docs · bots · billing · community")]
        RT["Realtime<br/>postgres_changes"]
        Storage["Storage<br/>avatars · banners"]
    end

    subgraph AI["AI providers"]
        Anthropic["Anthropic API<br/>(platform key or BYOK)"]
    end

    subgraph Commerce["Commerce"]
        Stripe["Stripe<br/>subscriptions + credits"]
    end

    subgraph Data["Market data & embeds"]
        Venues["30+ venues<br/>OANDA · Binance · Alpaca · …"]
        Browserbase["Browserbase / remote browser<br/>(Level-3 web embeds)"]
    end

    Browser --> SPA
    Browser --> Nitro
    Visitor --> SSR
    SSR --> Nitro
    SPA --> Auth
    SPA --> PG
    SPA --> RT
    Nitro --> PG
    Nitro --> Auth
    Nitro --> Anthropic
    Nitro --> Stripe
    Nitro --> Venues
    Nitro --> Browserbase
    Cron --> PG
    SPA -.->|"BYOK direct"| Anthropic
    SPA -.->|"browser-direct (CORS)"| Venues
```

---

## 2. Deployment topology

```mermaid
flowchart LR
    subgraph CF["Cloudflare"]
        Worker["Worker<br/>.output/server/index.mjs"]
        Assets["Static assets<br/>.output/public"]
        Crons["Cron triggers<br/>* * * * * · */5 * * * *"]
    end

    subgraph Build["Build pipeline"]
        Nuxt["nuxt build<br/>--preset cloudflare_module"]
        Wrangler["wrangler deploy<br/>no_bundle + ESModule rules"]
    end

    subgraph Remote["Managed services"]
        SB[("Supabase<br/>Postgres + Auth + RT + Storage")]
        Anthropic["Anthropic"]
        Stripe["Stripe webhooks"]
        Venues["Upstream APIs"]
    end

    Nuxt --> Wrangler --> Worker
    Nuxt --> Assets
    Worker --> Assets
    Crons --> Worker
    Worker --> SB
    Worker --> Anthropic
    Worker --> Stripe
    Worker --> Venues
```

| Environment | Worker name | URL |
|---|---|---|
| Production | `nexow` | `app.nexow.ai` |
| Dev / staging | `nexow-dev` | `x.nexow.ai` |

---

## 3. Application layers

```mermaid
flowchart TB
    subgraph Presentation["Presentation (app/)"]
        Pages["pages/<br/>/ · /[username] · /docs/**"]
        Components["components/<br/>AppWorkspace · panels · modals"]
        Composables["composables/<br/>useAuth · useAppBoot · useCredits · …"]
    end

    subgraph Domain["Domain modules (app/)"]
        Widgets["widgets/<br/>db · sandbox iframe · links · themes"]
        Connections["connections/<br/>30+ provider adapters"]
        Sync["sync/<br/>cache · outbox · replicator · vault"]
        Codegen["codegen/<br/>AI prompts · tool loops"]
        Bots["bots/<br/>declarative processors"]
        Agents["agents/<br/>harness config"]
        Copilot["copilot/<br/>in-app assistant"]
        Billing["billing/<br/>credit pricing"]
        Backup["backup/<br/>export/import bundles"]
        Accounts["accounts/<br/>multi-account registry"]
    end

    subgraph Server["Server (server/)"]
        API["api/<br/>auth · widgets · connections · billing · vault · bots · …"]
        Middleware["middleware/0.guard.ts<br/>rate limits · body caps · kill-switch"]
        Tasks["tasks/<br/>bots/tick · billing/sweep"]
        Utils["utils/<br/>secretBox · billing/stripe · …"]
    end

    subgraph Persistence["Persistence"]
        Cloud[("Supabase<br/>user_docs · user_secrets · bots · credits")]
        Local[("Device<br/>IndexedDB + localStorage")]
    end

    Pages --> Components --> Composables
    Composables --> Domain
    Domain --> Sync
    Widgets --> Sync
    Connections --> Sync
    Composables --> API
    API --> Middleware --> Utils
    Tasks --> Utils
    Sync --> Cloud
    Sync --> Local
    API --> Cloud
```

---

## 4. Client plugins & boot order

```mermaid
flowchart LR
    P0["00.accounts-restore<br/>multi-account registry"]
    P1["01.accounts-switch-toast"]
    Auth["supabase-auth.client.ts<br/>boot orchestrator"]
    Splash["splash.client.ts<br/>hydration overlay"]
    Conn["connections-applier<br/>replicator appliers"]
    Bots["bot-signals.client.ts<br/>Realtime → widgets"]
    Other["locale-persist · storage-persist<br/>window-scope · notify · ai-provider-auth"]

    P0 --> P1 --> Auth
    Auth --> Splash
    Auth --> Conn
    Auth --> Bots
    Auth --> Other
```

---

## 5. Storage modes

Nexow is **cloud-default**. Privacy mode is opt-in per account (`profiles.storage_mode`).

```mermaid
flowchart TD
    SignIn["User signs in"]
    SignIn --> Profile["Load profiles.storage_mode"]

    Profile -->|"cloud (default)"| Cloud["Cloud mode"]
    Profile -->|"local (privacy)"| Local["Privacy mode"]

    subgraph CloudMode["Cloud mode"]
        CloudDocs[("Supabase user_docs<br/>per-entity rows")]
        CloudSecrets[("user_secrets<br/>server-encrypted vault")]
        CloudCache["In-memory cache<br/>+ localStorage mirrors"]
        CloudRT["Realtime multi-device sync"]
        CloudBots["Cloud bots run normally"]
    end

    subgraph LocalMode["Privacy mode"]
        LocalIDB[("IndexedDB<br/>widgets · connections · settings")]
        LocalLS["localStorage<br/>layout · prefs"]
        DeviceVault["deviceVault<br/>non-extractable AES key"]
        NoCloud["No cloud workspace copy"]
        BotsStash["Bots paused<br/>specs stashed locally"]
    end

    Cloud --> CloudMode
    Local --> LocalMode
```

| | Cloud (default) | Privacy (opt-in) |
|---|---|---|
| Durable home | `user_docs` + `user_secrets` | IndexedDB + localStorage |
| IndexedDB | not used | original local-first stack |
| Multi-device | realtime sync | device is the only copy |
| Connector keys | server vault | deviceVault in IndexedDB |
| Logout | wipes device; cloud keeps data | banks workspace per account |
| Bots | run on schedule | paused; cloud rows deleted |

---

## 6. Sync engine

Authoritative reference: [cloud-sync.md](./cloud-sync.md).

```mermaid
flowchart TB
    subgraph Writers["Write sources"]
        Stores["Composables / stores"]
        Mirror["localMirror.ts<br/>Storage.setItem patch"]
    end

    subgraph Engine["app/sync/"]
        CloudDb["cloudDb.ts<br/>40-function driver"]
        Cache["cache.ts<br/>working set + watermark"]
        Outbox["outbox.ts<br/>debounced batch queue"]
        Replicator["replicator.ts<br/>hydrate · feed · delta pull · apply"]
        Shred["shred.ts<br/>workspaces blob ↔ tree+screen docs"]
        Vault["vault.ts + vaultCache.ts"]
        Mode["mode.ts · session.ts"]
    end

    subgraph Cloud["Supabase"]
        Docs[("user_docs")]
        Secrets[("user_secrets")]
        Channel["Realtime channel<br/>user-docs:&lt;uid&gt;"]
    end

    subgraph VaultAPI["Nitro /api/vault/*"]
        SecretBox["secretBox.ts AES-GCM"]
    end

    Stores --> CloudDb
    Mirror --> Shred --> Outbox
    CloudDb --> Cache
    CloudDb --> Outbox
    Outbox -->|"batched upsert<br/>400ms–5s tiers"| Docs
    Replicator -->|"hydrate / delta pull"| Docs
    Channel -->|"advisory event"| Replicator
    Replicator --> Cache
    Replicator -->|"withMirrorSuppressed"| Mirror
    Replicator -->|"fan-out: store pings · settings reload"| Stores
    Stores --> Vault --> VaultAPI --> SecretBox --> Secrets
    Mode -.-> Engine
```

### `user_docs` collections

```mermaid
erDiagram
    USER_DOCS {
        uuid user_id PK
        text collection PK
        text doc_id PK
        jsonb data
        bool deleted
        text origin
        timestamptz updated_at
    }

    USER_DOCS ||--o{ WORKSPACES : "collection=workspaces"
    USER_DOCS ||--o{ SCREEN : "collection=screen"
    USER_DOCS ||--o{ WIDGET : "collection=widget"
    USER_DOCS ||--o{ LIBRARY : "collection=library"
    USER_DOCS ||--o{ GROUP : "collection=group"
    USER_DOCS ||--o{ LINK : "collection=link"
    USER_DOCS ||--o{ STATE : "collection=state"
    USER_DOCS ||--o{ THUMBNAIL : "collection=thumbnail"
    USER_DOCS ||--o{ SETTINGS : "collection=settings"
    USER_DOCS ||--o{ CONNECTION : "collection=connection"
    USER_DOCS ||--o{ AGENT : "collection=agent"
    USER_DOCS ||--o{ COPILOT : "collection=copilot"
    USER_DOCS ||--o{ BOTS_STASH : "collection=bots-stash"
```

---

## 7. Cloud boot workflow

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Splash as splash.client.ts
    participant SBAuth as @nuxtjs/supabase
    participant Boot as supabase-auth.client.ts
    participant Migrate as migrateLegacyIfNeeded
    participant Rep as replicator.ts
    participant SB as Supabase

    User->>SBAuth: Open /
    Splash->>User: Show boot overlay
    SBAuth->>SBAuth: Restore cookie session (PKCE)
    alt No session
        Boot->>User: bootState = wall → AccountAuthWall
    else Has session
        Boot->>SB: loadProfile() → storage_mode
        alt cloud mode
            Boot->>Migrate: First boot? Rescue legacy snapshot + device
            Migrate->>SB: Batched upserts (if needed)
            Boot->>Rep: installLocalMirrorReplication()
            Boot->>Rep: hydrateFromCloud()
            Rep->>SB: SELECT user_docs (paginated)
            SB-->>Rep: all rows
            Rep->>Rep: cache + localStorage mirrors
            Boot->>Boot: rehydrateWorkspace()
            Boot->>Rep: startDocFeed(uid)
            Rep->>SB: Subscribe postgres_changes
            Boot->>User: bootState = ready → AppWorkspace
            Splash->>User: Fade out (after hydration)
        else privacy mode
            Boot->>User: bootState = ready (IndexedDB path)
            Splash->>User: Fade out
        end
    end
```

**Boot states** (`useAppBoot`): `pending → wall | hydrating → ready | error`

---

## 8. Write path (cloud mode)

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Store as Composable / store
    participant CloudDb as cloudDb.ts
    participant Cache as cache.ts
    participant Mirror as localMirror.ts
    participant Outbox as outbox.ts
    participant SB as Supabase user_docs

    User->>Store: Edit widget / layout / settings
    Store->>CloudDb: isCloudMode() → cloud branch
    CloudDb->>Cache: Optimistic write
    CloudDb->>Outbox: enqueueDoc (account-stamped)
    Note over Mirror: Settings / workspaces blob<br/>also intercepted via setItem
    Mirror->>Outbox: shred → doc(s)
    Outbox->>Outbox: Coalesce per doc_id<br/>debounce per collection tier
    Outbox->>SB: ONE batched upsert
    Note over Outbox,SB: Widget delete cascade<br/>(record + state + thumbnail + links)<br/>commits atomically
```

**Flush tiers:** layout 400ms → … → thumbnails 5s. Writes stamped with account ID;
flush drops writes whose stamp ≠ live session.

---

## 9. Read & multi-device sync

```mermaid
sequenceDiagram
    autonumber
    participant TabA as Tab A (editor)
    participant OutboxA as outbox (Tab A)
    participant SB as user_docs
    participant RT as Realtime
    participant TabB as Tab B (peer)

    TabA->>OutboxA: Local edit → enqueue
    OutboxA->>SB: Batched upsert (debounced)
    SB->>RT: postgres_changes (advisory)
    RT->>TabB: Event notification
    Note over TabB: Payload may truncate —<br/>never consumed directly
    TabB->>SB: Delta pull (updated_at > watermark)
    SB-->>TabB: Changed rows
    alt hasPendingWrite for same doc
        TabB->>TabB: Skip (local edit wins)
    else no pending write
        TabB->>TabB: applyRemoteRows → store pings
    end
```

**Cross-tab optimization:** `storage` events + `nexow-crosstab` BroadcastChannel still fire
for instant same-device feel; realtime feed is the authoritative convergence path
(~100–300ms).

---

## 10. Auth & multi-account switching

```mermaid
flowchart TB
    subgraph Auth["Authentication"]
        Email["Email + password"]
        Google["Google OAuth"]
        PKCE["PKCE flow → cookie session"]
    end

    subgraph MultiAcct["Multi-account (useAccounts)"]
        Registry["Sealed refresh tokens<br/>per account"]
        Switch["Reload-free switch"]
    end

    subgraph CloudSwitch["Cloud account switch"]
        S1["flush outbox"]
        S2["stop realtime feed"]
        S3["teardown cache"]
        S4["activate target session"]
        S5["hydrateFromCloud(target uid)"]
        S6["rehydrateWorkspace()"]
        S7["startDocFeed(target uid)"]
        S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7
    end

    subgraph PrivacySwitch["Privacy account switch"]
        Bank["Banked snapshot swap<br/>(legacy path)"]
    end

    Email --> PKCE
    Google --> PKCE
    PKCE --> Registry
    Switch -->|"cloud mode"| CloudSwitch
    Switch -->|"privacy mode"| Bank
```

**Auth wall:** `/` requires a session. `AccountAuthWall` is non-dismissible. Public routes:
`/[username]`, `/docs/**`.

---

## 11. Privacy mode toggle

```mermaid
flowchart TD
    subgraph Activate["Activation: cloud → local"]
        A1["flush outbox"]
        A2["fetch + decrypt vault"]
        A3["assemble bundle from cache"]
        A4["recovery snapshot<br/>(abort if fails)"]
        A5["importBundle → IndexedDB"]
        A6["verify read-back"]
        A7["stash + delete cloud bots"]
        A8["profiles.storage_mode = local"]
        A9["user_docs_wipe() RPC"]
        A10["teardown replication"]
        A1 --> A2 --> A3 --> A4 --> A5 --> A6 --> A7 --> A8 --> A9 --> A10
    end

    subgraph Deactivate["Deactivation: local → cloud"]
        D1["export local bundle"]
        D2["batched upserts + vault writes<br/>(abort if upload fails)"]
        D3["restore stashed bots (disabled)"]
        D4["wipe device"]
        D5["hydrateFromCloud()"]
        D1 --> D2 --> D3 --> D4 --> D5
    end

    Toggle["User toggles privacy mode"] -->|"enable privacy"| Activate
    Toggle -->|"disable privacy"| Deactivate
```

---

## 12. Widget runtime & AI codegen

```mermaid
flowchart TB
    subgraph Canvas["Dashboard canvas"]
        Grid["Free-form layout<br/>widgets · groups · links"]
        Iframe["Sandboxed iframe<br/>per widget"]
        Bridge["postMessage bridge<br/>useWidgetBridge"]
    end

    subgraph Codegen["AI codegen"]
        Prompt["Natural language prompt"]
        Platform["Platform mode<br/>/api/widgets/generate"]
        BYOK["Private / BYOK mode<br/>browser → Anthropic direct"]
        ToolLoop["Widget tool loop<br/>venue docs · web search"]
        Versions["Widget versions<br/>saved via widgets/db"]
    end

    subgraph Credits["Billing gate"]
        Gate["openCreditGate<br/>reserve hold → settle"]
    end

    Prompt --> Platform
    Prompt --> BYOK
    Platform --> Gate --> ToolLoop
    BYOK --> ToolLoop
    ToolLoop --> Versions
    Versions --> Iframe
    Iframe <-->|"theme · state · market data"| Bridge
    Bridge --> Connections
```

```mermaid
sequenceDiagram
    participant Browser
    participant Guard as 0.guard.ts
    participant API as /api/widgets/generate
    participant Credits as credit ledger
    participant AI as Anthropic
    participant DB as widgets/db → cloudDb

    Browser->>Guard: POST (authenticated)
    Guard->>Guard: Rate limit + body cap
    API->>Credits: openCreditGate (reserve hold)
    Credits-->>API: hold OK
    API->>AI: Stream widget tool loop
    AI-->>Browser: Code chunks (SSE)
    API->>Credits: Settle hold (actual tokens)
    Browser->>DB: addVersion(code)
    DB->>DB: outbox → user_docs
```

---

## 13. Connector data flow

```mermaid
flowchart LR
    subgraph Widget["Widget sandbox"]
        Code["Generated widget code"]
    end

    subgraph Bridge["Parent frame"]
        WB["useWidgetBridge"]
        Adapter["Provider adapter<br/>app/connections/providers/*"]
        VaultCache["vaultCache<br/>(cloud) or deviceVault (privacy)"]
    end

    subgraph Paths["Request paths"]
        Direct["Browser-direct<br/>venue API (CORS-permitting)"]
        Proxy["Nitro proxy<br/>POST /api/connections/&lt;venue&gt;"]
    end

    subgraph Upstream["Upstream"]
        Venue["Market venue API"]
    end

    Code --> WB --> Adapter
    Adapter --> VaultCache
    Adapter --> Direct --> Venue
    Adapter --> Proxy --> Venue
```

See [browser-direct-connectors.md](./browser-direct-connectors.md) for the CORS matrix.

---

## 14. Bots (cloud automations)

```mermaid
flowchart TB
    subgraph Scheduler["Cloudflare Cron * * * * *"]
        Tick["server/tasks/bots/tick.ts"]
        Claim["claimBot()<br/>lease · attempts · budget"]
    end

    subgraph Engine["Bot engine"]
        Contract["bots/contract.ts<br/>Tier-1 processors"]
        Run["runAndPersistBot()"]
        Health["bots/health.ts<br/>backoff · auto-pause"]
        Signals["bot_signals table"]
        Sink["botSink.ts<br/>INSERT into user's DB"]
    end

    subgraph Client["Browser"]
        Plugin["bot-signals.client.ts"]
        Widgets["Widgets receive signals"]
    end

    subgraph Privacy["Privacy mode"]
        Stash["nexow-bots-stash<br/>localStorage"]
        Paused["Cloud bots deleted · paused"]
    end

    Tick --> Claim --> Run --> Contract
    Run --> Health
    Run -->|"notify · bus"| Signals
    Run -->|"db"| Sink
    Signals -->|"Supabase Realtime"| Plugin --> Widgets
    Privacy -.-> Stash
    Privacy -.-> Paused
```

**Processor types:** threshold, crossover, digest, new-trade. Bots use encrypted
credentials (`bot_connections`) separate from the widget connector vault — brokers to
read an account, databases to write to.

**Exactly-one-runner.** Every execution path — the sweep and the manual `/api/bots/run`
— takes a lease first (`claimBot`, `bots.lease_until`/`attempts`, migration 0112). A
sweep whose fetches straddle the minute boundary is still running when the next cron
fires, and `next_run_at` only advances when a run FINISHES, so without the claim both
invocations ran the same bots: duplicate webhook POSTs, duplicate rows in the user's
database, duplicate pushes, and a processor state advanced twice from one input. The
claim uses PLAIN filters — PostgREST answers an `or=` logic tree on UPDATE with 42703.
Apply the migration BEFORE deploying: a schema that is behind stops the sweep (loudly,
naming the migration) rather than running bots whose settle writes would all fail.

**Bounded everywhere.** The source fetch has a deadline (`FETCH_TIMEOUT_MS`), the
webhook sink a total budget, the db sink a deadline, and the sweep a wall-clock budget
that stops it CLAIMING work it cannot finish (an abandoned claim still costs an
attempt). Runs and signals age out on their own retention windows each sweep.

**Failing gracefully** (`app/bots/health.ts`, shared by the executor and the UI): each
consecutive failure doubles the wait before the next try (capped at 6h, never shorter
than the bot's own cadence), and after ten in a row the bot is paused with
`pause_reason = 'failing'` and the user is told — in the alert inbox and by push,
whatever the bot's own delivery is. The panel renders the same numbers: why it's
paused, when the next try is, how many tries are left, and a Resume that clears the
streak and makes it due now.

**Delivery targets** (`bots.delivery`, a set): `notify` → alert inbox, `bus` → widget
bus, `db` → rows appended to the user's own PostgreSQL/ClickHouse table named by
`bots.db_sink`. Only the first two produce `bot_signals` rows; `db` is delivered inline
during the run, so a sink failure lands in the run log instead of failing the run.

The `db` sink is the only path where a stored credential WRITES. It stays separate from
the widget query proxies (`/api/connections/{postgres,clickhouse}`), which remain the
authoritative read-only boundary for AI-generated widget SQL. `botSink.ts` accepts no
caller SQL: it builds one fixed INSERT, binds every value, and admits a table name only
through a strict identifier allow-list (`parseSinkTable`).

---

## 15. Billing & credits

```mermaid
flowchart TB
    subgraph Client["Browser"]
        UI["Settings → billing"]
        UseCredits["useCredits composable"]
    end

    subgraph API["Nitro /api/billing/*"]
        Checkout["checkout · checkout-credits"]
        Portal["portal"]
        Webhook["webhook (Stripe events)"]
        Balance["balance · transactions"]
    end

    subgraph Ledger["Supabase credit ledger"]
        Accounts["credit_accounts"]
        Lots["credit_lots"]
        Holds["credit_holds"]
        Usage["credit_usage"]
        Txns["billing_transactions"]
    end

    subgraph Sweep["Cron */5 * * * *"]
        BillingSweep["billing:sweep<br/>release stale holds · expire lots"]
    end

    UI --> Checkout
    UI --> Portal
    UseCredits --> Balance
    Checkout --> Stripe["Stripe"]
    Stripe --> Webhook --> Ledger
    API --> Ledger
    Sweep --> Ledger
```

Platform codegen, copilot, and agents consume credits via `openCreditGate`.

---

## 16. Public profile workflow

```mermaid
sequenceDiagram
    participant Visitor
    participant Nuxt as Nuxt SSR
    participant API as /api/public-profile/[username]
    participant SB as Supabase
    participant Client as AccountPublicProfile

    Visitor->>Nuxt: GET /username
    Nuxt->>API: useAsyncData (SSR)
    API->>SB: Public snapshot query
    SB-->>API: Profile + feed fields
    API-->>Nuxt: JSON snapshot
    Nuxt-->>Visitor: HTML with profile content (SEO)
    Visitor->>Client: Hydrate
    Client->>SB: Supabase Realtime (live feed updates)
```

| Route | Rendering | File |
|---|---|---|
| `/` | SPA (`ssr: false`) | `app/pages/index.vue` |
| `/<username>` | SSR (SEO) | `app/pages/[username].vue` |
| `/docs/**` | Public | `app/pages/docs/*.vue` |

---

## 17. Nitro API surface (grouped)

```mermaid
mindmap
  root((Nitro API))
    auth
      exists.post
      username.post
    widgets
      generate.post
      title.post
    links
      generate.post
    connections
      25+ venue proxies
      iqfeed stream
    billing
      checkout
      webhook
      balance
      portal
    vault
      set · list · delete
    bots
      run · generate · connections
    agents
      run.post
    copilot
      stream.post
    community
      report.post
    embeds
      web server · check · remote-browser
    public-profile
      username.get
    sync legacy
      credentials seal · open
```

**Middleware** (`0.guard.ts`): rate limits, request body caps, platform codegen kill-switch
(`NEXOW_PLATFORM_CODEGEN=0`).

---

## 18. Legacy migration (first cloud boot)

```mermaid
flowchart LR
    Boot["First cloud boot<br/>user_docs empty?"]
    Legacy["Legacy snapshot<br/>user_sync + sync bucket"]
    Device["Device IndexedDB<br/>uncaptured edits"]
    Union["Union by doc id<br/>device wins ties"]
    Upsert["Batched upserts<br/>+ credentials → vault"]
    Done["migrateLegacyIfNeeded<br/>no-op on subsequent boots"]

    Boot --> Legacy
    Boot --> Device
    Legacy --> Union
    Device --> Union
    Union --> Upsert --> Done
```

---

## Related docs

| Doc | Topic |
|---|---|
| [cloud-sync.md](./cloud-sync.md) | Sync engine, outbox, replicator, privacy mode |
| [deep-links.md](./deep-links.md) | The URL contract: panels, workspace/screen, listings |
| [marketplace-payments.md](./marketplace-payments.md) | Sharing, listing pages, USDC checkout |
| [PRIVACY.md](./PRIVACY.md) | User-facing data handling |
| [SECURITY.md](./SECURITY.md) | BYOK, proxy hardening, v-html sinks |
| [browser-direct-connectors.md](./browser-direct-connectors.md) | CORS-direct venue calls |
| [web-embeds.md](./web-embeds.md) | Web elements: the iframe → server → remote-browser ladder |
| [public-profile-rendering.md](./public-profile-rendering.md) | Hybrid SSR/SPA routing |
| [provider-capabilities.md](./provider-capabilities.md) | Adapter data-shape seams |
| [supabase/README.md](../supabase/README.md) | Migrations, auth config |
