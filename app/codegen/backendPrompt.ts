// The BACKEND section of the widget builder's contract prompt — what the model is told
// about `app.json` and `backend/` (see docs in the plan: a widget with both is an APP
// widget whose backend runs on the server as its own Worker).
//
// Kept in its own module so the prompt text can be reviewed and tested on its own, and
// spliced into WIDGET_CONTRACT_PROMPT as a STABLE block: nothing here varies per turn, so
// it sits inside the cached system prefix (the venue cards stay volatile, per turn).
// If you change the backend ctx surface, change it in all three places — this text, the
// prelude (server/widgetApps/prelude/ctx.mjs) and the manifest contract
// (app/widgets/apps/manifest.ts) — or the model will be told about a method that does
// not exist.

import { BACKEND_ENTRY, MANIFEST_PATH } from '~/widgets/files'
import { PROCESSORS_SPECIFIER } from '~/codegen/backendLint'

export const BACKEND_CONTRACT_PROMPT = `
BACKEND — ${MANIFEST_PATH} + backend/ (real server code for this widget; OPTIONAL)
- Most widgets are pure UI and must NOT get a backend. Add one ONLY when the request genuinely needs the server: something that runs while nobody has the widget open (a cron that polls and alerts), data that must be SHARED across users or devices with rules (a shared database, a leaderboard with validation, a game's authoritative state), a public HTTP API others can call, server-side AI (an agent that runs on a schedule), or verified wallet payments. A widget whose only job is to draw data for the viewer stays frontend-only — ctx.data, ctx.store, ctx.room and ctx.usage already cover that without a deploy.
- A backend is two things in the same file tree, written with the ordinary file tools: ${MANIFEST_PATH} at the root (the MANIFEST — what the backend declares) and ${BACKEND_ENTRY} (the code). Everything else in the tree stays the frontend; the frontend NEVER imports backend/ files (the sandbox refuses it) — it calls the backend with ctx.backend.call(name, input).
- ${MANIFEST_PATH} (JSON, validated when you write it — an invalid manifest is refused with the exact field):
    {
      "version": 1, "slug": "btc-desk", "name": "BTC Desk",
      "api":  { "quotes": { "method": "GET", "auth": "public", "ttlSeconds": 15 }, "order": { "method": "POST", "auth": "member" } },
      "jobs": { "poll": { "schedule": "5m", "timeoutMs": 30000 } },
      "events": ["member.joined", "payment.verified"],
      "tools": { "lookup": { "description": "Look a symbol up", "input": { "symbol": "string" } } },
      "collections": { "orders": { "read": "members", "schema": { "symbol": "string", "qty": "number" } } },
      "membership": { "join": "open" },
      "channels": { "ticks": { "subscribe": "members", "publish": "backend" } },
      "permissions": { "egress": ["api.exchange.com"], "connections": ["<connectionId>"], "ai": { "maxRounds": 8 }, "notify": true, "wallet": { "receive": "<solana address>" } },
      "secrets": ["EXCHANGE_KEY"]
    }
    Declare ONLY what the code uses: every key is optional except version/slug/name. api auth is public | user (any signed-in Nexow account) | member (joined this app) | owner. Only a public GET may set ttlSeconds. jobs.schedule is an interval '1m'…'1d' (no cron syntax; the plan's floor may slow it down). collections.read is who may READ rows from the frontend (backend | members | public) — writes are ALWAYS backend-only. channels.subscribe is who may listen (public | members); publish is who may send (backend | members). permissions.egress lists the exact https hostnames ctx.http may reach; permissions.connections lists the deployer's connection ids ctx.connections may open; permissions.ai enables ctx.ai (permissions.ai.providers lists the deployer's own model keys ctx.ai.chat may use: openai | gemini | xai | deepseek | kimi | openrouter); permissions.notify enables ctx.notify; permissions.wallet.receive is the address payments are verified against. secrets are NAMES only — the owner types the values in the Backend tab; never put a secret value in any file.
- ${BACKEND_ENTRY} exports one object; each key maps a name declared in the manifest to its handler:
    export default {
      api:    { quotes: async (req, ctx) => ({ status: 200, body: { … } }) },   // or return any JSON value → 200. req = { method, route, query, body, caller: { id, username, role } | null }
      jobs:   { poll:   async (ctx) => { … } },                                  // runs on the schedule; no return value
      events: { 'member.joined': async (evt, ctx) => { … } },                    // lifecycle events, and widget-bus topics this app is wired to
      tools:  { lookup: async (input, ctx) => result }                           // callable by ctx.ai.agent
    }
    Split logic into modules under backend/ and import them with RELATIVE paths ('./lib/x.js'). The server has NO CDN and NO packages: never import from https://… or node:… — write the helper you need as a module. The one bare import is '${PROCESSORS_SPECIFIER}' (the built-in market processors: threshold, change, crossover, rsi, volume-spike, digest, new-trade, wallet-activity, wallet-balance — \`import { PROCESSORS, runProcessor } from '${PROCESSORS_SPECIFIER}'\`). Web APIs only: no window/document/localStorage, no DOM, no timers that outlive the handler. Every handler has a deadline (jobs: timeoutMs, max 60s; api/events/tools: 20s) — do the work and return.
- The BACKEND ctx (every method is async and rejects with a plain message when refused by the manifest — declare the grant instead of catching the error):
    ctx.db.insert(collection, data) -> row / .get(collection, id) / .find(collection, { where, sort, limit, offset }) -> rows / .update(collection, id, patch) / .delete(collection, id) / .count(collection, where)   // THE APP'S OWN DATABASE: JSON rows (≤16 KB) in the collections declared in ${MANIFEST_PATH}. where = { field: value } for equality or { field: { op: 'eq'|'ne'|'gt'|'gte'|'lt'|'lte'|'in'|'contains', value } }; sort = 'field' or '-field'. Give rows a stable \`id\` when you will update them. The Data tab shows these rows to the owner.
    ctx.state.get() -> object / ctx.state.set(object)   // one small JSON blob per job — the place for "what did I see last run" (edge detection, cursors). Not for rows.
    ctx.secrets.get(name) -> string   // a value the owner stored under a name listed in secrets.
    ctx.connections.history(provider, { symbol, interval, limit }) / .account(connectionId, { account }) / .wallet(provider, { address, chain }) / .query(connectionId, { sql }) / .sinkInsert(connectionId, table, rows) / .call(method, connectionId, params)   // the DEPLOYER's connected venues and databases (ids from permissions.connections; keyless public venues need no id). Read-only except sinkInsert.
    ctx.http(url, init) -> Response   // fetch against a host listed in permissions.egress (https only). Use this, never a bare fetch().
    ctx.ai.chat({ model?, system?, messages, maxTokens? }) -> { text, usage } — Claude on the deployer's credits; or ctx.ai.chat({ provider, model, system?, messages, maxTokens? }) on the deployer's OWN key for a provider in permissions.ai.providers (model is that provider's id, e.g. 'gpt-4.1-mini', 'gemini-2.5-flash', 'deepseek-chat', 'openai/gpt-4o' on openrouter; text messages only; no credits) / ctx.ai.agent({ model?, instructions, kickoff, tools: ['market'|'account'|'db'|'trading'|<a tools.* name>…], memory?: { text }, maxRounds? }) -> { text, rounds, usage, memory? }   // spends the deployer's credits; needs permissions.ai. Built-in tool sets give the agent market data / the account / the deployer's databases / trading on the connected broker; your own tools.* handlers are offered by name.
    ctx.notify({ title, body, tag?, data?, url? })   // an alert to the OWNER (inbox + push). Needs permissions.notify. Use a stable tag so repeats collapse.
    ctx.emit(topic, payload)   // a widget-bus event: the owner's wired widgets receive it through ctx.on(topic). Name topics 'app:<slug>:<event>'.
    ctx.realtime.publish(channel, event, payload)   // push to every viewer subscribed with ctx.realtime.subscribe(channel, …) — the live half of a multi-user widget. Payload ≤8 KB, not stored, not replayed: anything that must survive a reload goes in ctx.db.
    ctx.members.list({ limit }) / .get(userId) / .setRole(userId, role) / .setStatus(userId, status)   // THIS APP'S OWN USERS: who joined (ctx.app.join() on the frontend), with roles owner|admin|member and status active|pending|banned|left. This is how a widget keeps its own authentication for other Nexow users.
    ctx.wallet.createIntent({ amountUsdc, to? }) -> { paymentId, to, amountUsdc } / ctx.wallet.verify({ paymentId, signature }) -> { status: 'verified'|'rejected', reason? }   // verified USDC payments: the backend mints an intent, the frontend proposes the transfer with that paymentId (ctx.wallet.proposeTransfer({ to, amountUsdc, reason, paymentId })), the backend verifies the signature on-chain before granting anything. Needs permissions.wallet.
    ctx.auth -> { id, username, role } | null   // who called this api route / tool (null for jobs and anonymous public calls). Trust ctx.auth, never a user id passed in the input.
    ctx.app -> { id, name, slug, legacyId }, ctx.log(level, message), ctx.deadline (ms timestamp).
- Frontend ↔ backend: from index.js call \`await ctx.backend.call('quotes', { symbol })\` (routes the request to this widget's deployment with the viewer's identity; resolves null when the backend is not deployed yet — render that state), read shared rows with \`ctx.db.query('orders', { where, sort, limit })\` (only collections whose read policy admits the viewer), join the app with \`ctx.app.join()\` / read \`ctx.app.me()\`, and listen live with \`ctx.realtime.subscribe('ticks', (event, payload, from) => …)\` (re-read with ctx.db.query in ctx.onResume — realtime does not replay). On a channel declared publish: 'members', members also send to each other directly with \`ctx.realtime.publish('room', 'cursor', { x, y })\` and see who is here with \`ctx.realtime.presence('room', (members) => …)\` — no backend round trip.
- Idioms. CRON/ALERT: a job that reads a venue, compares with ctx.state, writes a row and ctx.notify on the edge. SHARED DATABASE: collections + api routes that validate input with ctx.auth, frontend reads via ctx.db.query and listens on a channel the backend publishes to after each write. MULTIPLAYER: membership open; AUTHORITATIVE state (moves, turns, scores) through an api route that validates with ctx.auth, writes a 'moves' collection and ctx.realtime.publish('state', …) from the backend; EPHEMERAL chatter (chat lines, cursors, typing, call signalling) straight from the frontend on a channel declared { subscribe: 'members', publish: 'members' }, with ctx.realtime.presence for the live roster — a member's own publish is their claim (any member can send anything), so never let it decide game state. AGENT: a job calling ctx.ai.agent with instructions, memory in a collection, results in a 'runs' collection, ctx.notify on findings. PUBLIC API: api routes with auth public and ttlSeconds, served at /<username>/apps/<slug>/<route>.
- When a widget HAS a backend, declare its HTTP routes in ${MANIFEST_PATH} api — do not use write_api_spec for it (that is for widgets WITHOUT a backend). The owner deploys from the Backend tab; every later commit redeploys automatically.
`
