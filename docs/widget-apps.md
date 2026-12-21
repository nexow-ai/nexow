# Widget apps

A widget that carries an `app.json` manifest and a `backend/` folder is an **app widget**:
the frontend half still runs in the sandbox iframe exactly as any widget does, and the
backend half runs on the server as the widget's own Worker — crons, alerts, cloud agents, a
public HTTP API, its own database, its own members, verified payments and realtime channels.
Bots and agents were folded into this model; their panels are gone and existing ones are
converted into app widgets on first boot (see "Migration").

## The problem

Everything a widget could do server-side was declarative: bot *processors* configured by a
spec, widget-API *steps* over a closed set of operations. Both exist because the Cloudflare
Workers runtime blocks `eval`, so authored code could not run inside our Worker. Workers for
Platforms removes that constraint without weakening it: each deployment is its *own* Worker
in a dispatch namespace, invoked by ours, with nothing bound to it but its declared secrets
and its manifest. Its calls back to us leave through the outbound Worker, which alone holds
a service binding to our Worker.

## The shape

```
index.js, lib/…        frontend (unchanged contract: export function render(ctx))
app.json               the manifest — what the backend declares
backend/index.js       export default { api, jobs, events, tools }
backend/…              modules; relative imports only, plus '@nexow/processors'
README.md, docs/…      unchanged
```

`app/widgets/apps/manifest.ts` is the contract: `validateManifest` is total, hand-rolled,
and shared by the file tools (an invalid `app.json` is refused at `write_file`), the deploy
route, the Backend tab and the prelude. Bounds and field grammars live there; the one line
to remember is that **only a public GET may be cached**, for the same reason as widget-API
rule 3.

```jsonc
{ "version": 1, "slug": "btc-desk", "name": "BTC Desk",
  "api": { "quotes": { "method": "GET", "auth": "public", "ttlSeconds": 15 } },   // public|user|member|owner
  "jobs": { "poll": { "schedule": "5m" } },                                       // ^\d+[mhd]$ — no cron
  "collections": { "orders": { "read": "members", "schema": { "qty": "number" } } },  // writes are backend-only
  "membership": { "join": "open" },
  "channels": { "ticks": { "subscribe": "members", "publish": "backend" } },
  "permissions": { "egress": ["api.exchange.com"], "connections": ["<id>"], "ai": {}, "notify": true },
  "secrets": ["EXCHANGE_KEY"] }
```

## Identity and hosting

| | |
|---|---|
| **Deployment** | `(lineage_id, deployer_id)` — one running backend, script `w-<deploymentId>` |
| **Canonical** | the lineage originator's deployment, else the oldest (`widget_app_canonical`) |
| **Target** | which deployment a canvas copy talks to: canonical (installed copies) or *own* |

A backend runs under the account that deploys it — its connections, its database, its
jobs, its credits. The author's deployment is the service every installed copy reaches
through `ctx.backend.call`; an installer may "run my own copy" for private automations.
Unlike rooms and widget APIs, a deployment exists *before* publishing: the deployments table
is the ownership record (`private.widget_lineage_originator` only knows published lineages).

## Runtime

```
iframe ──postMessage──▶ host bridge ──▶ Nitro
   /api/widgets/apps/*  (deploy, status, call, join, data, secrets, members)
   /<username>/apps/<slug>/<route>  (public API, widget-API refusal rules)
   widgets:apps sweep  (jobs, re-drives, retention, plan floors)
                       ▼ env.DISPATCHER.get('w-<id>', {}, { limits, outbound }).fetch(Request + token)
      user Worker = prelude (server/widgetApps/prelude) + backend/* modules
                       ▼ fetch('https://nexow.internal/_wa/<op>')  — db, state, connection, ai, notify, emit, realtime, members, wallet
      outbound Worker  — forwards _wa/* to our Worker (its HOST binding); for the rest, egress allow-list
                         (permissions.egress), no private ranges, never our hosts
```

`invokeDeployment` (`server/utils/widgetApps/deployments.ts`) is the one way to run a
handler: it mints a 60 s HMAC **invocation token** `{ deployment, trigger, name, caller,
role, exp, jti, budget }`, builds `https://w.internal/<kind>/<name>`, hands it to the
engine and parses the envelope `{ ok, status?, result?, error?, logs, usage }`. The prelude
verifies nothing; it forwards the token on every `_wa` call and Nitro re-checks the token,
the deployment status and the **manifest grant** for that op on every call. The user Worker
holds no Supabase, Anthropic or vault access. In `nuxt dev` and vitest the same prelude runs
in a `worker_threads` engine (`nodeEngine.ts`); `NEXOW_WIDGET_APPS_ENGINE=off` is the kill
switch.

### Backend ctx (the prelude)

`db` (collections, bounded query DSL, 16 KB rows, tombstone deletes) · `state` (one blob per
job in `_state`) · `secrets` (declared names, bound as `secret_text`) · `connections`
(the deployer's venues; keyless venues by provider id; the only writes are `sinkInsert` and, on a GitHub connection whose Access allows background changes, `venueSend` / `mcpCall`) ·
`http` (declared hosts) · `ai.chat` / `ai.agent` (the shared loop, deployer's credits, backend
`tools` executed with `depth+1` tokens, refused at 2) · `notify` (Account Notices + push) ·
`emit` (widget bus, topic verbatim) · `realtime.publish` (private topic
`widget-app:<id>:<channel>`, envelope `{ payload, from, at }`) · `members` ·
`wallet.createIntent` / `wallet.verify` (memo `nexow:<paymentId>`; a verified transition fires
the backend's `payment.verified` event after the reply, with the payer as `ctx.auth`, when the
manifest declares it) · `auth` · `app` · `log`. Every AI call also lands in the deployer's
Account → Usage under "Backends".

### Frontend ctx (sandbox-v38)

`ctx.backend.call(name, input)` (host-made, viewer session) · `ctx.app.me/join/members/
target` · `ctx.realtime.subscribe(channel, handler)` · `ctx.db.query(collection, q)` (an
RLS-gated select through the viewer's client; collections whose `read` admits them).
Environmental states resolve `null/[]/false`; program errors reject with the backend's
message — the room convention and the API convention, by cause.

On a channel declared `publish: 'members'`, members also talk to each other without a
backend round trip: `ctx.realtime.publish(channel, event, payload)` sends on the same
private socket subscribe uses (the 0166 insert policy admits it; the host also checks the
manifest and the viewer's active membership first and resolves `false` otherwise), and
`ctx.realtime.presence(channel, handler)` pushes the live roster `[{ id, username, name,
avatarUrl }]` — the viewer is tracked only there and only as a member. A member's `from` is
their own claim, as in `ctx.room`: state that must be trusted (moves, scores) goes through a
backend route that checks `ctx.auth` and publishes from the server, where `from` is null.

## The rules that keep it safe

- **Grants are read from the manifest on every `_wa` call**, never from the code: an
  undeclared host, connection, channel or collection is refused by Nitro and, for egress, by
  the outbound Worker as well.
- **The caller's identity is the token's**, minted by Nitro from the session; `ctx.auth` is
  trustworthy and request input is not.
- **Secrets never appear in a file.** Names in the manifest, values in `widget_app_secrets`
  (sealed with `NUXT_SECRETS_KEY`), bound at deploy; changing one redeploys the bindings.
- **No `nodejs_compat` for user Workers**: Web APIs only. The upload refuses `node:*`.
- **`_wa/*` routes are public** and guarded only by the signing key, which is as sensitive
  as `NUXT_SECRETS_KEY`.
- The public route copies every widget-API refusal rule: 404 for everything, 401 only when a
  tier needs a caller, CORS `*` only on public GET, `nxw_` tokens scoped by lineage.

## Plans

`app/widgets/apps/plans.ts` is the one registry: deployments 10 / 30 / 300, AI deployments
3 / 10 / 100 (the counts bots and agents already advertised, so converted fleets fit), and
per-tier `cpuMs`, `subRequests`, schedule floor, rows and daily job/AI counts, snapshotted
onto the deployment row and handed to the dispatcher on every call.

## Migration of bots and agents

`app/widgets/apps/convert/{fromBot,fromAgent,versions}.ts` are pure: a bot becomes an app
widget whose `backend/index.js` imports `@nexow/processors` and reproduces the bot's
deliveries (same `bot:<id>` topic, same webhook body, same external sink rows), with its
monitor as the frontend and every bot version re-rendered onto the rail; an agent becomes a
job that calls `ctx.ai.agent` with its memory in a collection. On first boot after the
release the runner creates the widgets (widgetId = source id, so it is idempotent) on an
"Automations" screen and asks the server to deploy them, copy runs and health, move
`bot_connections` into the vault and mark the source rows `migrated_to`. The old sweeps skip
migrated rows and keep ticking stragglers for one release.

The runner drains the outbox for the records it just created before calling the migrate
route (the route deploys from the cloud copy of the widget; an undrained first boot answers
"Widget not found"), and one run is in flight at a time even when both boot paths start it.

## Files

| | |
|---|---|
| `app/widgets/apps/{manifest,tree,plans,record,health,processors}.ts` | the contract |
| `server/widgetApps/prelude/{index,ctx,nodeHost}.mjs` | the user Worker's runtime |
| `server/widgetApps/prelude/processors.mjs` | `@nexow/processors`, GENERATED from `processors.ts` — `bun run gen:processors` after editing it (a drift test fails otherwise); both engines ship it at the deployment root and `platformImports.ts` rewrites the bare import to it |
| `server/utils/widgetApps/*` | engines, deployments, deploy service, job runner, `_wa` auth, rows, connections, AI, realtime |
| `server/routes/_wa/*`, `server/api/widgets/apps/*`, `server/routes/[username]/apps/…` | the three route families |
| `server/tasks/widgets/apps.ts` | the sweep |
| `supabase/migrations/0166_widget_apps.sql` | tables, RPCs, realtime policies |
| `workers/widget-apps-outbound/` | the egress Worker |
| `app/components/widgets/app/*`, `app/composables/widgets/useWidgetApp*.ts` | Backend and Data tabs |
| `app/codegen/{backendPrompt,backendLint}.ts` | what the builder is told, and what the verifier checks |

Operator steps before the first deploy: enable Workers for Platforms; create the dispatch
namespaces (one, shared by every environment: `wrangler dispatch-namespace create nexow-widgets`); the outbound
Worker deploys first (the workflow does it); set `NUXT_CF_ACCOUNT_ID`, `NUXT_CF_API_TOKEN`
(namespace-scoped) and `NUXT_WIDGET_APPS_SIGNING_KEY` per Worker; apply migration 0166.
Related: [widget APIs](./widget-apis.md) (the declarative predecessor, still served),
[wires](./wires.md), [widget traceability](./widget-traceability.md), [SECURITY](./SECURITY.md).
