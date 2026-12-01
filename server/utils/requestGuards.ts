// Request-shape guards for the AI codegen + connection proxy routes.
//
// These routes are unauthenticated today (real session auth is the deferred phase
// two), so the cheapest, highest-value protection against the operator's Anthropic
// key being drained — or the shared egress IP being banned — is to bound what a
// single request can carry. This module holds the tunable limits and the pure,
// testable validators the routes call after parsing the body. The Nitro middleware
// adds the coarse per-IP rate limit and the body byte cap on top.
// See SCALABILITY_FINDINGS.md #1-4.

export type GuardScope = 'codegen' | 'title' | 'connection' | 'community' | 'auth' | 'bot' | 'embed' | 'embedSession' | 'billing' | 'vault' | 'market' | 'device' | 'security' | 'buildReport' | 'buildLike' | 'scrape' | 'rum' | 'errors' | 'widgetApp' | 'widgetAppTicket' | 'vm' | 'phone' | 'dao' | 'copilotRuns' | 'roomLive' | 'calls' | 'widgetActivity'

export interface RateRule {
  limit: number
  windowMs: number
}

/** Default per-IP request budgets. Codegen is the expensive (Opus, 64k-token)
 *  path, so it gets a tighter budget than the connection proxies. Auto-naming
 *  (title) is its own scope on a looser budget so it doesn't share — and halve —
 *  the codegen budget (every generation also fires one title call). Every scope's
 *  limit is overridable via a NEXOW_<SCOPE>_RPM env var (see .env.example). */
export const RATE_RULES: Record<GuardScope, RateRule> = {
  codegen: { limit: 20, windowMs: 60_000 },
  title: { limit: 40, windowMs: 60_000 },
  connection: { limit: 120, windowMs: 60_000 },
  // Community submissions (bug reports) are user-initiated and infrequent; a
  // tight budget keeps the endpoint from being a spam funnel into our store.
  community: { limit: 10, windowMs: 60_000 },
  // Auth routes (email-existence lookup) are an enumeration oracle by design —
  // the email-first sign-in UX needs them — so keep the per-IP budget tight.
  auth: { limit: 30, windowMs: 60_000 },
  // Manual bot runs (dry-runs from the editor + one-off runs). Each does a keyless
  // data fetch, so it's connection-like — a moderate budget. (The bot CODEGEN route
  // maps to the codegen scope, not this one.)
  bot: { limit: 60, windowMs: 60_000 },
  // Web embed checks/previews perform server-side egress to arbitrary public HTTPS
  // pages. Keep them separate from connector BYOK budgets.
  embed: { limit: 60, windowMs: 60_000 },
  // Cloud-browser bookkeeping — release, the tab poll, the session history. No egress
  // to arbitrary pages, and a release refused for budget leaves a browser billing, so
  // it gets its own, looser bucket instead of competing with the checks above.
  embedSession: { limit: 120, windowMs: 60_000 },
  // Billing (checkout/portal) — auth-gated, each creates a Stripe object, so a modest
  // per-IP budget. The webhook is exempt (returns null from guardScope): it's inbound
  // from Stripe's egress IPs and is protected by signature verification instead.
  billing: { limit: 30, windowMs: 60_000 },
  // Secrets vault (cloud mode) — auth-gated, user-initiated (saving a connection's
  // credentials / the BYOK key, deleting on disconnect). Infrequent by nature, so a
  // tight auth-like budget keeps the encrypt/decrypt path from being hammered.
  vault: { limit: 30, windowMs: 60_000 },
  // Marketplace checkout: the Solana RPC proxy (a purchase makes ~4 calls) plus the
  // payment verifier, which polls while a transaction confirms. Connection-like,
  // because that is what it is — an outbound proxy to a third-party endpoint.
  market: { limit: 120, windowMs: 60_000 },
  // Device heartbeats + the Devices tab's actions. The heartbeat is the busiest of
  // them (one per tab at boot, on wake, and every few minutes), and several tabs on
  // one machine share an IP, so the budget is per-tab-ish rather than tight.
  device: { limit: 120, windowMs: 60_000 },
  // Settings → Security: the overview read, policy saves and the corroborated
  // event reports. All user-initiated and infrequent, so an auth-like budget. The
  // recovery-code endpoints are guarded twice — this per-IP budget plus their own
  // per-ACCOUNT attempt limit, which is the one that matters against guessing.
  security: { limit: 30, windowMs: 60_000 },
  // "Report this build" / "Report a problem" from widget chat and Copilot chat —
  // user-initiated and infrequent, same shape as the community report budget.
  // The DB-side rate guard (0125/0130, reused from 0043) backstops this
  // per-account at 5/min, 30/hour.
  buildReport: { limit: 10, windowMs: 60_000 },
  // "Went well" feedback — one click, no free text, so cheaper to send than a
  // report. A bit looser than buildReport's budget. The DB-side rate guard
  // (0126/0130, reused from 0043) backstops this per-account at 10/min, 60/hour.
  buildLike: { limit: 20, windowMs: 60_000 },
  // ctx.data.scrape (Firecrawl) — carved out of the generic `connection` scope
  // on purpose: unlike a trading call (gated behind a human confirmation modal
  // — see requestOrderConfirm in useWidgetBridge.ts), nothing stops a buggy or
  // adversarially-generated widget from calling scrape in a tight loop with
  // zero human interaction. Sharing `connection`'s 120/min bucket would let
  // that loop exhaust the SAME budget real trading calls on the same
  // dashboard/IP depend on — a scrape spam bug shouldn't be able to 429 a
  // position close. Tight and separate; the system prompt also tells the
  // model not to poll scrape like a live feed.
  scrape: { limit: 20, windowMs: 60_000 },
  // One anonymous sample per session, sent on tab-hide: a person with several tabs open
  // (or a reload loop) still fits, a script hammering it does not.
  rum: { limit: 20, windowMs: 60_000 },
  // Anonymous error reports: a session sends at most ten reports, five to a beacon, so a few
  // broken tabs behind one address still fit; a script replaying them does not.
  errors: { limit: 30, windowMs: 60_000 },
  // Widget app backends (`/api/widgets/apps/*`): deploy / call / status / members —
  // auth-gated, and the `call` path is what a running canvas copy hits, so a
  // connection-like budget rather than codegen's. Carved out of the generic
  // widgets prefix so a platform-codegen kill-switch cannot block a deploy.
  widgetApp: { limit: 60, windowMs: 60_000 },
  // One-time sign-in links for installed widgets. A person installs a handful at a time;
  // anything faster is someone probing, and the peek and redeem routes answer anonymously.
  widgetAppTicket: { limit: 20, windowMs: 60_000 },
  // Launching/suspending a PC provisions a real paid machine — a tight per-IP budget.
  vm: { limit: 30, windowMs: 60_000 },
  // Phones: the busiest call is the viewer heartbeat (one per streaming phone every
  // 30 s) plus a 3–5 s /sync poll while a phone starts or stops. The Twilio
  // webhooks are exempt (signature-authenticated, Twilio's egress IPs).
  phone: { limit: 90, windowMs: 60_000 },
  // DAO: linking a wallet, building/submitting votes and proposals, refreshing a
  // proposal from chain. Each refresh or submit costs Solana RPC calls (and a
  // sponsored vote costs Nexow SOL), so a moderate per-IP budget; the routes add
  // their own per-account caps on top.
  dao: { limit: 60, windowMs: 60_000 },
  // A Copilot server run's housekeeping routes: Stop, the trade confirmation, a crew
  // lane's Stop, and the browser calls of the app tools (one claim + one answer per
  // call — a spoken "open settings, go to the forex screen, dark mode" is six of
  // them in a few seconds). None spends tokens, so they are carved out of codegen's
  // tight 20/min bucket and its platform kill-switch.
  copilotRuns: { limit: 240, windowMs: 60_000 },
  // Room live sessions: start / end (rare), the host's 30 s heartbeat, a viewer's join
  // token. No media passes through here — LiveKit carries it — so a modest budget.
  roomLive: { limit: 120, windowMs: 60_000 },
  // DM calls: start / answer / token / heartbeat (every 30 s per joined tab) / Kwami mode.
  calls: { limit: 120, windowMs: 60_000 },
  // The Stats tab's network report: each open widget's host batches its data calls and
  // posts them every ~15 s. No tokens; carved out of codegen's 20/min so a busy screen
  // cannot spend the builder's budget.
  widgetActivity: { limit: 120, windowMs: 60_000 }
}

/** Hard cap on the declared request-body size, per scope. Codegen bodies carry
 *  prompt + previous code (+ for links, two widget sources), so they get more
 *  headroom; title and connection bodies are tiny (a prompt / keys + path + query). */
export const MAX_BODY_BYTES: Record<GuardScope, number> = {
  // Headroom for widget-chat attachments (a screenshot / PDF spec staged on a turn)
  // on top of the prompt + previous code. The client downscales images and refuses
  // anything past FIELD_CAPS.attachmentsBase64Total, and the per-field validators
  // re-check it after parsing — this cap only has to bound what gets buffered.
  codegen: 3 * 1024 * 1024,
  title: 32 * 1024,
  connection: 32 * 1024,
  vm: 32 * 1024,
  community: 32 * 1024,
  // Auth bodies carry just an email — keep the cap small.
  auth: 4 * 1024,
  // A run body is an id + optional inline spec — small.
  bot: 32 * 1024,
  // A web embed body carries only the target URL.
  embed: 8 * 1024,
  // Session ids, widget ids and a short list of pages.
  embedSession: 8 * 1024,
  // A checkout/portal body is a tiny { plan, interval }.
  billing: 8 * 1024,
  // A vault body is one secret value (≤ 32KB per-field cap) plus JSON envelope,
  // or a small list of names to delete.
  vault: 64 * 1024,
  // A JSON-RPC envelope (method + a couple of base58 params) or an order id plus a
  // transaction signature — all tiny.
  market: 16 * 1024,
  // A device key plus user-agent labels, or an id and an IP string.
  device: 8 * 1024,
  // A policy patch (a couple of booleans + up to 24 two-letter country codes), a
  // recovery code, or an event kind — all tiny.
  security: 8 * 1024,
  // A build/Copilot report's message is tiny, but the optional debug payload
  // carries a prompt + reply (+ generated code / event timeline) — give it
  // headroom similar to codegen's previousCode, without codegen's 3MB ceiling.
  buildReport: 512 * 1024,
  // A like body is just a few short ids — tiny like the auth scope.
  buildLike: 8 * 1024,
  // A scrape body is a key + a url + a couple of small options — tiny.
  scrape: 8 * 1024,
  // A sample is ~400 bytes of numbers and enums.
  rum: 2 * 1024,
  // Up to five reports of ≤ 300 chars of message and ≤ 2 KB of frames; the client keeps a beacon under 7 KB.
  errors: 8 * 1024,
  // `secrets` carries one secret value (the vault's 32KB per-field cap applies) and
  // `call` carries a route input; neither is a code tree (the server reads the
  // widget's files from user_docs itself, never from the body).
  widgetApp: 64 * 1024,
  // A widget id and a kind, or a ticket. Nothing here is ever larger than that.
  widgetAppTicket: 2 * 1024,
  // A phone body is a country code + terms version, or a power state — tiny.
  phone: 8 * 1024,
  // A proposal (title + ≤8000-char body + payload) or a couple of signed
  // transactions in base64 — comfortably under this.
  dao: 48 * 1024,
  // A browser call's answer can carry up to four widget captures (≤520 KB JPEG each,
  // see copilotBrowserCalls.ts); everything else here is a few ids.
  copilotRuns: 3 * 1024 * 1024,
  roomLive: 8 * 1024,
  calls: 8 * 1024,
  // ≤200 network events of a few hundred bytes each.
  widgetActivity: 128 * 1024
}

/** Overall wall-clock budget for a streaming codegen request. Past this the route
 *  aborts the Anthropic call so an abandoned or stalled generation can't keep
 *  spending tokens with no consumer. See SCALABILITY_FINDINGS.md #7. */
export const CODEGEN_TIMEOUT_MS = 120_000

/**
 * A widget build's WALL CLOCK is per SLICE, not per turn.
 *
 * A build turn's cost is dominated by output, and a large widget — many modules, several
 * build agents, an integration pass, a review — legitimately takes longer than any single
 * worker should live. The turn used to be one request with one ceiling (300s), and a build
 * that did not fit failed with "did not finish inside the time limit — try asking for a
 * smaller change". That was the wrong answer: nothing was wrong with the request.
 *
 * So a build runs as SLICES. The tool loop checkpoints after every round (the
 * conversation so far, the file tree, the timeline, the spend) onto the job row; once a
 * slice has run WIDGET_BUILD_SLICE_MS it stops opening new rounds and hands the turn to a
 * fresh worker, which resumes from the checkpoint with a fresh clock (and a fresh CPU
 * budget, and a fresh credit hold). Completed rounds are never re-run.
 *
 * WIDGET_BUILD_TIMEOUT_MS is the per-slice BACKSTOP: a round still running then (a hung
 * upstream) is aborted and the turn resumes from its last checkpoint — never failed for
 * running long. It stays under the 15-minute wall-time cap of a Cloudflare Cron
 * invocation, so the widgets:build sweep can run any slice the route can.
 */
export const WIDGET_BUILD_SLICE_MS = 8 * 60_000
export const WIDGET_BUILD_TIMEOUT_MS = 12 * 60_000

/**
 * An ATTACHED slice — one a tab is streaming (the generate route, /jobs/:id/continue) — has
 * no platform wall clock: an HTTP request on Workers runs as long as its client stays
 * connected. So it is never cut for a ROUND being long (a builder writing eight detailed
 * agent specs legitimately takes ~10 minutes in one round, measured live), only for being
 * STUCK: no stream activity at all for WIDGET_BUILD_STALL_MS — no token, no reasoning, no
 * tool or agent event (the longest legitimate silent wait, a browser tool, is 30 s).
 * WIDGET_BUILD_ATTACHED_MAX_MS bounds a runaway. A cron-run slice (the widgets:build sweep)
 * keeps WIDGET_BUILD_TIMEOUT_MS, because Cloudflare ends a cron invocation at 15 minutes.
 */
export const WIDGET_BUILD_STALL_MS = 3 * 60_000
export const WIDGET_BUILD_ATTACHED_MAX_MS = 60 * 60_000

/** The stall window in force; NEXOW_WIDGET_BUILD_STALL_MS overrides it ('0' disables the
 *  watchdog — tests that move fake time across a long silence). */
export function widgetBuildStallMs(): number {
  const raw = process.env.NEXOW_WIDGET_BUILD_STALL_MS
  if (raw === undefined || raw === '') return WIDGET_BUILD_STALL_MS
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : WIDGET_BUILD_STALL_MS
}

/**
 * The slice length in force: WIDGET_BUILD_SLICE_MS, or a SHORTER one from the
 * NEXOW_WIDGET_BUILD_SLICE_MS env var (an ops knob — e.g. to hand over sooner on a host
 * with a tight CPU budget, or to exercise hand-overs in a test). Never longer than the
 * default and never under 20s, so a typo cannot turn a build into a hand-over per round.
 */
/** The front door (see turnPlanner) runs unless NEXOW_BUILD_PLANNER turns it off: an ops
 *  kill switch, and the speed tests' way of timing a turn without it. */
export function buildPlannerEnabled(): boolean {
  const raw = (process.env.NEXOW_BUILD_PLANNER ?? '').trim().toLowerCase()
  return raw !== 'off' && raw !== '0' && raw !== 'false'
}

/** NEXOW_BUILD_MODEL / NEXOW_BUILD_EFFORT: the speed tests' knobs, server env only, so no
 *  request can pin a model the allow-list refuses. Every lane and pre-warm reads the same
 *  value, which keeps their cached prefixes matching. */
export function buildModelOverride(): string | null {
  return (process.env.NEXOW_BUILD_MODEL ?? '').trim() || null
}

/** `effort` unless NEXOW_BUILD_EFFORT overrides it ('default' = send none, the API's own). */
export function buildEffortOverride(effort: string | undefined): string | undefined {
  const raw = (process.env.NEXOW_BUILD_EFFORT ?? '').trim().toLowerCase()
  if (!raw) return effort
  return raw === 'default' ? undefined : raw
}

export function widgetBuildSliceMs(): number {
  const raw = Number(process.env.NEXOW_WIDGET_BUILD_SLICE_MS)
  if (!Number.isFinite(raw) || raw <= 0) return WIDGET_BUILD_SLICE_MS
  return Math.min(WIDGET_BUILD_SLICE_MS, Math.max(20_000, Math.floor(raw)))
}

/**
 * On a client disconnect, only attempt to finish an ALREADY-IN-FLIGHT generation
 * detached (inside event.waitUntil) rather than aborting it and handing the job to
 * the once-a-minute widgets:build sweep — when this little of the build's
 * WIDGET_BUILD_TIMEOUT_MS budget remains. Cloudflare Workers' waitUntil() extends execution roughly 30s past
 * the response ending, shared across every waitUntil call for the request — NOT "as
 * long as the request needs" — so this must stay small enough to comfortably finish
 * (persist writes included) inside that window. A disconnect earlier than this still
 * falls back to the unchanged abort+requeue+sweep path; that is intentional, not a
 * gap — fixing the early-disconnect case needs checkpointed progress or a
 * faster-than-a-minute sweep, a materially bigger change.
 *
 * Starting value is a reasoned guess (30s cap minus margin for the persist round trip
 * and scheduling jitter) — tune from observed p95/p99 finish latency once this has run
 * in production.
 */
export const DETACH_MAX_REMAINING_MS = 15_000

/** Per-field caps applied to the parsed codegen bodies (characters / item counts).
 *  Generous enough for real use; they exist to reject a single pathological field
 *  that slips under the total byte cap and would inflate the Anthropic call. */
export const FIELD_CAPS = {
  prompt: 16_000,
  code: 200_000, // previousCode, source.code, target.code
  // One TEXT content block. Separate from `code` because this one carries an
  // IMPORTED file (a CSV / markdown brief inlined by useWidgetChatAttachments),
  // not a widget's source — and the client's MAX_TEXT_CHARS must fit under it or
  // every large import 413s instead of arriving truncated (#117).
  text: 400_000,
  historyItems: 100,
  historyPrompt: 16_000,
  providers: 64,
  docIndex: 256,
  docPaths: 512,
  reportTitle: 200,
  reportDescription: 8_000,
  reportVersion: 64,
  reportDiagnostics: 4_000,
  // Marketing-site contact form. These mirror the maxlength attributes the form
  // itself sets, so a normal submission can never trip them.
  contactName: 120,
  contactEmail: 254,
  contactMessage: 4_000,
  vaultValue: 32 * 1024, // one secret's plaintext (a connection's credential JSON / BYOK key)
  vaultNames: 100, // names per delete request
  // Widget-chat attachments (images / PDFs the user staged on a turn). The client
  // downscales images and refuses anything past these numbers before it posts
  // (useWidgetChatAttachments); these are the server's own copy of that contract.
  messageBlocks: 8, // content blocks in one turn (media + the built text)
  attachmentBase64: 1_600_000, // one encoded file
  attachmentsBase64Total: 2_200_000, // all media in one request
  // "Report this build" (widget chat). The message mirrors the DB check
  // constraint (0125); debug.prompt/debug.code reuse the `prompt`/`code` caps
  // above — a build report's version is the same shape as a codegen turn's.
  reportMessage: 4_000,
  reportResponse: 20_000, // debug.response — the assistant's visible reply text
  // Widget chat `previousFiles` — the file tree the route's file tools edit. Mirrors
  // MAX_FILES / MAX_FILE_CHARS / MAX_TREE_CHARS in app/widgets/files.ts (this module
  // stays import-free on purpose); a test pins the three pairs equal.
  fileCount: 48,
  file: 300_000,
  filesTotal: 300_000,
  // Widget chat @-mentions — paths of the tree the user pointed at (inlined server-side).
  mentionedFiles: 16,
  mentionedPath: 120,
  reportThinking: 20_000, // debug.thinking — persisted reasoning summary
  reportLogs: 200, // debug.logs — recent runtime log lines
  reportLogMessage: 2_000, // one log line's message
  // Copilot "Report a problem" debug.events — compact timeline of tool/search
  // steps (not the full JSON of every tool I/O).
  reportEvents: 20_000,
  // Link planner (/api/links/plan). The inventory is account-wide, so it is bounded
  // by item count rather than by bytes alone; the client already caps the widget
  // shortlist (useLinkInventory.describeWidgets) well below these numbers.
  planCandidates: 400, // widgets / sources in one planning request
  planLabel: 400 // one candidate's title or summary
} as const

/** Map a request path to the scope it falls under, or null if it isn't guarded.
 *  Title is matched before the generic widgets prefix so it lands in its own
 *  (looser) scope rather than the codegen budget. */
export function guardScope(path: string): GuardScope | null {
  const p = path.split('?')[0] ?? path
  if (p.startsWith('/api/widgets/title')) return 'title'
  // "Report this build" spends no AI tokens (no operator key involved) — carve it
  // out of the generic /api/widgets/ codegen scope before that catch-all below,
  // same as title.
  if (p.startsWith('/api/widgets/report')) return 'buildReport'
  // "Went well" build feedback also spends no AI tokens — same carve-out as report,
  // matched before the generic widgets prefix.
  if (p.startsWith('/api/widgets/like')) return 'buildLike'
  // Widget app deployments spend no AI tokens; matched BEFORE the generic widgets
  // prefix so the platform-codegen kill-switch (NEXOW_PLATFORM_CODEGEN=off) cannot
  // take deploys and backend calls down with it.
  if (p.startsWith('/api/widgets/apps/')) return 'widgetApp'
  // The Stats tab's network report spends no tokens either.
  if (p.startsWith('/api/widgets/activity/')) return 'widgetActivity'
  if (p.startsWith('/api/widget-app/')) return 'widgetAppTicket'
  if (p.startsWith('/api/widgets/') || p.startsWith('/api/links/')) return 'codegen'
  // Bot codegen spends the operator key, so it shares the codegen scope (and its
  // platform-mode off-switch); the run path is its own lighter scope. Match the
  // specific generate prefix first, like title-before-widgets above.
  if (p.startsWith('/api/bots/generate')) return 'codegen'
  if (p.startsWith('/api/bots/')) return 'bot'
  // Copilot turn feedback spends no AI tokens — carve like/report out of the
  // generic /api/copilot/ codegen scope (which inherits the platform-mode
  // off-switch) before that catch-all below, same as widgets report/like.
  if (p.startsWith('/api/copilot/report')) return 'buildReport'
  if (p.startsWith('/api/copilot/like')) return 'buildLike'
  // /api/copilot/runs/:id/{cancel,confirm,lanes,calls} spend no tokens (see RATE_RULES).
  if (p.startsWith('/api/copilot/runs/')) return 'copilotRuns'
  // Live sessions in community rooms (server/api/rooms/[id]/live/*).
  if (p.startsWith('/api/rooms/')) return 'roomLive'
  // DM calls. The LiveKit webhook and the Kwami agent's routes arrive from LiveKit's / the
  // agent host's egress and authenticate by signature / shared secret — unguarded, like the
  // Stripe webhook (a per-IP budget would throttle a transcript stream).
  if (p === '/api/calls/livekit-webhook' || p.startsWith('/api/calls/agent/')) return null
  if (p.startsWith('/api/calls/')) return 'calls'
  // The Copilot stream spends the operator key (platform mode), so it shares the
  // codegen scope — inheriting the platform-mode off-switch, per-IP budget and body
  // cap. Its loop runs client-side; each round is one operator-keyed Anthropic turn.
  if (p.startsWith('/api/copilot/')) return 'codegen'
  // The Agents run stream also spends the operator key in platform mode (one turn per
  // POST, credit-gated), so it shares the codegen scope / platform-mode off-switch too.
  if (p.startsWith('/api/agents/')) return 'codegen'
  // Image / video generation spends the operator key (credit-gated) too.
  if (p.startsWith('/api/ai/')) return 'codegen'
  if (p === '/api/embeds/web/release' || p === '/api/embeds/web/pages' || p === '/api/embeds/web/sessions') return 'embedSession'
  if (p.startsWith('/api/embeds/')) return 'embed'
  // Virtual machines: launch/console/power/remove/terms — provisions paid infra.
  if (p.startsWith('/api/vms/')) return 'vm'
  // The Twilio webhooks arrive from Twilio's egress IPs and are authenticated by
  // signature — unguarded, like the Stripe webhook. Everything else under
  // /api/phones/ is user-initiated and auth-gated by the routes themselves.
  if (p.startsWith('/api/phones/twilio/')) return null
  if (p === '/api/phones' || p.startsWith('/api/phones/')) return 'phone'
  // The Stripe webhook must NOT be per-IP rate limited (it arrives from Stripe's
  // egress IPs and is authenticated by signature) — leave it unguarded. Checkout /
  // portal (auth-gated, user-initiated) get the modest `billing` budget.
  if (p.startsWith('/api/billing/webhook')) return null
  if (p.startsWith('/api/billing/')) return 'billing'
  // Badge credit rewards: auth-gated, grants into the same ledger — same modest budget.
  if (p.startsWith('/api/reputation/')) return 'billing'
  // The DAO: wallet links, proposals, sponsored votes, chain refreshes.
  if (p.startsWith('/api/dao/')) return 'dao'
  if (p.startsWith('/api/vault/')) return 'vault'
  if (p.startsWith('/api/devices/')) return 'device'
  if (p.startsWith('/api/security/')) return 'security'
  // Account deletion: user-initiated, rare and irreversible — the security budget.
  if (p.startsWith('/api/account/')) return 'security'
  // The MFA recovery routes sit under /api/auth/ but are security surface, not the
  // email-lookup oracle the `auth` budget is sized for — match them first.
  if (p.startsWith('/api/auth/mfa/')) return 'security'
  if (p.startsWith('/api/marketplace/')) return 'market'
  // ctx.data.scrape (Firecrawl) — carved out of the generic connection catch-all
  // below, same shape as buildReport/buildLike above, so a spamming scrape loop
  // can't exhaust the SAME per-IP budget a real trading call on this dashboard
  // depends on. Matched before the /api/connections/ prefix it would otherwise fall under.
  if (p.startsWith('/api/connections/firecrawl')) return 'scrape'
  if (p.startsWith('/api/connections/')) return 'connection'
  if (p.startsWith('/api/community/')) return 'community'
  // "@nexow, start now" — runs only the caller's own queued reply, paid from their
  // credits; the community budget keeps a client from hammering it.
  if (p.startsWith('/api/nexow/')) return 'community'
  // Marketing-site newsletter signup + contact form.
  if (p === '/api/newsletter') return 'community'
  if (p === '/api/contact') return 'community'
  if (p.startsWith('/api/auth/')) return 'auth'
  // Anonymous performance samples (no account behind them, so no auth scope to share).
  if (p === '/api/rum') return 'rum'
  // Anonymous error reports — the same shape: no account, its own budget.
  if (p === '/api/errors') return 'errors'
  return null
}

export interface Violation {
  statusCode: number
  message: string
}

function capString(label: string, value: unknown, max: number): Violation | null {
  if (typeof value === 'string' && value.length > max) {
    return { statusCode: 413, message: `${label} exceeds the ${max}-character limit` }
  }
  return null
}

function capArray(label: string, value: unknown, max: number): Violation | null {
  if (Array.isArray(value) && value.length > max) {
    return { statusCode: 413, message: `${label} exceeds the ${max}-item limit` }
  }
  return null
}

const asRecord = (v: unknown): Record<string, unknown> => (v ?? {}) as Record<string, unknown>

/** Validate a POST /api/widgets/generate body. Returns the first violation, or
 *  null if every field is within its cap. */
export function validateWidgetGenerateBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('prompt', b.prompt, FIELD_CAPS.prompt),
    capString('previousCode', b.previousCode, FIELD_CAPS.code),
    capArray('history', b.history, FIELD_CAPS.historyItems),
    capArray('providers', b.providers, FIELD_CAPS.providers),
    capArray('docIndex', b.docIndex, FIELD_CAPS.docIndex)
  ]
  if (Array.isArray(b.history)) {
    for (const h of b.history) checks.push(capString('history.prompt', asRecord(h).prompt, FIELD_CAPS.historyPrompt))
  }
  if (Array.isArray(b.docIndex)) {
    for (const d of b.docIndex) checks.push(capArray('docIndex.paths', asRecord(d).paths, FIELD_CAPS.docPaths))
  }
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/widgets/generate body in CHAT mode (carries `messages`).
 *  Bounds the conversation size — turn count and each turn's length — plus the same
 *  docIndex caps as one-shot generation, so a chat request can't inflate the
 *  (operator-key-spending) call any more than one-shot can.
 *
 *  A turn's `content` is either the plain built text or, when the user attached
 *  files, a list of Anthropic content blocks; the block form is capped by count and
 *  by encoded payload size (per file and per request) so an attachment can't be used
 *  to smuggle an arbitrarily large upstream call past the per-field text cap. */
export function validateWidgetChatBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    // +1 for the synthetic leading context message. A chat request is
    // [stable context, ...the thread, this turn], so capping the ARRAY at
    // historyItems would silently cost the user one turn of conversation compared
    // with before that message existed — a 413 arriving a turn early, on a thread
    // nothing trims. The budget being spent here is thread length, so the frame the
    // client adds around it must not come out of the user's share.
    capArray('messages', b.messages, FIELD_CAPS.historyItems + 1),
    capArray('docIndex', b.docIndex, FIELD_CAPS.docIndex),
    capString('label', b.label, FIELD_CAPS.reportTitle),
    // Background-build job fields (durable widget builds).
    capString('widgetId', b.widgetId, 128),
    capString('userText', b.userText, FIELD_CAPS.prompt),
    capArray('previousFiles', b.previousFiles, FIELD_CAPS.fileCount),
    capArray('mentionedFiles', b.mentionedFiles, FIELD_CAPS.mentionedFiles)
  ]
  if (Array.isArray(b.mentionedFiles)) {
    for (const path of b.mentionedFiles) checks.push(capString('mentionedFiles.path', path, FIELD_CAPS.mentionedPath))
  }
  if (Array.isArray(b.previousFiles)) {
    let treeTotal = 0
    for (const f of b.previousFiles) {
      const file = asRecord(f)
      checks.push(capString('previousFiles.path', file.path, 120))
      checks.push(capString('previousFiles.code', file.code, FIELD_CAPS.file))
      if (typeof file.code === 'string') treeTotal += file.code.length
    }
    if (treeTotal > FIELD_CAPS.filesTotal) {
      checks.push({ statusCode: 413, message: `previousFiles exceeds the ${FIELD_CAPS.filesTotal}-character limit` })
    }
  }
  if (Array.isArray(b.messages)) {
    let mediaTotal = 0
    for (const m of b.messages) {
      const content = asRecord(m).content
      if (!Array.isArray(content)) {
        checks.push(capString('messages.content', content, FIELD_CAPS.code))
        continue
      }
      checks.push(capArray('messages.content', content, FIELD_CAPS.messageBlocks))
      for (const block of content) {
        const bl = asRecord(block)
        checks.push(capString('messages.content.text', bl.text, FIELD_CAPS.text))
        const data = asRecord(bl.source).data
        if (typeof data !== 'string') continue
        checks.push(capString('messages.content.source.data', data, FIELD_CAPS.attachmentBase64))
        mediaTotal += data.length
      }
    }
    if (mediaTotal > FIELD_CAPS.attachmentsBase64Total) {
      checks.push({
        statusCode: 413,
        message: `attachments exceed the ${FIELD_CAPS.attachmentsBase64Total}-character limit`
      })
    }
  }
  if (Array.isArray(b.docIndex)) {
    for (const d of b.docIndex) checks.push(capArray('docIndex.paths', asRecord(d).paths, FIELD_CAPS.docPaths))
  }
  return checks.find((c): c is Violation => c !== null) ?? null
}

/**
 * Character weight of a chat conversation, for the credit gate's input estimate.
 *
 * Plain-text turns count their own length. Media blocks do NOT: base64 is ~50x
 * denser per token than prose, so counting it verbatim would reserve tens of
 * thousands of credits for one screenshot. The divisors convert encoded length to
 * the equivalent number of PROSE characters the gate's chars-per-token maths
 * expects — an image near the resolution cap is ~1.6k tokens, a PDF page ~2-3k.
 */
export function chatInputChars(messages: unknown): number {
  if (!Array.isArray(messages)) return 0
  let chars = 0
  for (const m of messages) {
    const content = asRecord(m).content
    if (typeof content === 'string') {
      chars += content.length
      continue
    }
    if (!Array.isArray(content)) continue
    for (const block of content) {
      const bl = asRecord(block)
      if (typeof bl.text === 'string') chars += bl.text.length
      const data = asRecord(bl.source).data
      if (typeof data !== 'string') continue
      chars += bl.type === 'document' ? data.length / 8 : data.length / 52
    }
  }
  return Math.ceil(chars)
}

/** Validate a POST /api/links/generate body. */
export function validateLinkGenerateBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const src = asRecord(b.source)
  const tgt = asRecord(b.target)
  const checks: (Violation | null)[] = [
    capString('prompt', b.prompt, FIELD_CAPS.prompt),
    capString('previousCode', b.previousCode, FIELD_CAPS.code),
    capArray('history', b.history, FIELD_CAPS.historyItems),
    capString('source.code', src.code, FIELD_CAPS.code),
    capString('target.code', tgt.code, FIELD_CAPS.code),
    capArray('source.history', src.history, FIELD_CAPS.historyItems),
    capArray('target.history', tgt.history, FIELD_CAPS.historyItems)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/links/plan body (the natural-language wiring request plus
 *  the id/title inventory it is resolved against — no widget code, unlike
 *  /api/links/generate, so the caps are about item COUNT rather than payload size. */
export function validateLinkPlanBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('request', b.request, FIELD_CAPS.prompt),
    capString('self.title', asRecord(b.self).title, FIELD_CAPS.planLabel),
    capString('self.summary', asRecord(b.self).summary, FIELD_CAPS.planLabel),
    capArray('widgets', b.widgets, FIELD_CAPS.planCandidates),
    capArray('sources', b.sources, FIELD_CAPS.planCandidates)
  ]
  for (const w of Array.isArray(b.widgets) ? b.widgets : []) {
    checks.push(capString('widgets.title', asRecord(w).title, FIELD_CAPS.planLabel))
    checks.push(capString('widgets.summary', asRecord(w).summary, FIELD_CAPS.planLabel))
  }
  for (const s of Array.isArray(b.sources) ? b.sources : []) {
    checks.push(capString('sources.title', asRecord(s).title, FIELD_CAPS.planLabel))
  }
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/widgets/title body (prompt only). */
export function validateTitleBody(body: unknown): Violation | null {
  return capString('prompt', asRecord(body).prompt, FIELD_CAPS.prompt)
}

/** The widget chat's compaction turn. `transcript` is the older half of a build
 *  conversation rendered as one block, so it is bounded by the same ceiling as a
 *  module rather than by `prompt` — a thread that has grown enough to need folding is
 *  far longer than any single request the user typed. */
export function validateWidgetSummarizeBody(body: unknown): Violation | null {
  const b = asRecord(body)
  return (
    capString('transcript', b.transcript, FIELD_CAPS.code)
    ?? capString('model', b.model, 128)
  )
}

/** /api/widgets/prewarm: the stable context block is one text content block, so it
 *  takes the same cap as one in a chat turn — a block a turn may send can be warmed. */
export function validateWidgetPrewarmBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const turn = asRecord(b.turn)
  return (
    capString('stable', b.stable, FIELD_CAPS.text)
    ?? capString('model', b.model, 128)
    // A `turn` is read the way generate reads one: the same caps, before the route
    // spends a connections read on it.
    ?? capString('turn.text', turn.text, FIELD_CAPS.prompt)
    ?? capString('previousCode', b.previousCode, FIELD_CAPS.code)
    ?? (b.previousFiles === undefined ? null : validateWidgetChatBody({ previousFiles: b.previousFiles }))
  )
}

/** Valid names for rows in the cloud-mode secrets vault (user_secrets):
 *  `connection:<connectionId>` for a connection's credentials, or `anthropic`
 *  for the BYOK key. Anything else is rejected so the vault can't be used as
 *  arbitrary key/value storage. */
export const VAULT_NAME_PATTERN = /^(connection:[A-Za-z0-9-]{1,64}|anthropic)$/

/** Whether a value is a well-formed vault secret name. */
export function isVaultSecretName(name: unknown): name is string {
  return typeof name === 'string' && VAULT_NAME_PATTERN.test(name)
}

/** Validate a POST /api/community/report body (bug report). Required-ness is
 *  enforced by the route; this only bounds the size of each field. */
export function validateReportBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('title', b.title, FIELD_CAPS.reportTitle),
    capString('description', b.description, FIELD_CAPS.reportDescription),
    capString('version', b.version, FIELD_CAPS.reportVersion),
    capString('diagnostics', b.diagnostics, FIELD_CAPS.reportDiagnostics)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/widgets/report body ("Report this build" from widget
 *  chat). Required-ness of widgetId/message is enforced by the route; this only
 *  bounds the size of every field, including the optional debug payload (a
 *  version's prompt + generated code, the reply text/reasoning, and recent
 *  runtime log lines) so an opted-in report can't smuggle an arbitrarily large
 *  write past the scope's body-byte cap. */
export function validateWidgetReportBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const debug = asRecord(b.debug)
  const checks: (Violation | null)[] = [
    capString('widgetId', b.widgetId, 128),
    capString('messageId', b.messageId, 128),
    capString('turnId', b.turnId, 128),
    capString('versionId', b.versionId, 128),
    capString('message', b.message, FIELD_CAPS.reportMessage),
    capString('debug.prompt', debug.prompt, FIELD_CAPS.prompt),
    capString('debug.code', debug.code, FIELD_CAPS.code),
    capString('debug.response', debug.response, FIELD_CAPS.reportResponse),
    capString('debug.thinking', debug.thinking, FIELD_CAPS.reportThinking),
    capArray('debug.logs', debug.logs, FIELD_CAPS.reportLogs)
  ]
  if (Array.isArray(debug.logs)) {
    for (const l of debug.logs) checks.push(capString('debug.logs.message', asRecord(l).message, FIELD_CAPS.reportLogMessage))
  }
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/widgets/like body ("Went well" build feedback from widget
 *  chat). No free text — just four short ids — so this only bounds their length;
 *  required-ness of widgetId/versionId is enforced by the route. */
export function validateWidgetLikeBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('widgetId', b.widgetId, 128),
    capString('messageId', b.messageId, 128),
    capString('turnId', b.turnId, 128),
    capString('versionId', b.versionId, 128)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/copilot/report body ("Report a problem" from Copilot
 *  chat). Required-ness of conversationId/messageId/message is enforced by the
 *  route; this only bounds the size of every field, including the optional
 *  debug payload (preceding prompt, reply text/reasoning, compact event
 *  timeline). */
export function validateCopilotReportBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const debug = asRecord(b.debug)
  const checks: (Violation | null)[] = [
    capString('conversationId', b.conversationId, 128),
    capString('messageId', b.messageId, 128),
    capString('message', b.message, FIELD_CAPS.reportMessage),
    capString('debug.prompt', debug.prompt, FIELD_CAPS.prompt),
    capString('debug.response', debug.response, FIELD_CAPS.reportResponse),
    capString('debug.thinking', debug.thinking, FIELD_CAPS.reportThinking),
    capString('debug.events', debug.events, FIELD_CAPS.reportEvents)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/copilot/like body ("Went well" from Copilot chat). No
 *  free text — just two short ids — so this only bounds their length;
 *  required-ness of conversationId/messageId is enforced by the route. */
export function validateCopilotLikeBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('conversationId', b.conversationId, 128),
    capString('messageId', b.messageId, 128)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}

/** Validate a POST /api/contact body (marketing-site contact form). Required-ness,
 *  the email shape and the minimum message length are enforced by the route; this
 *  only bounds the size of each field. */
export function validateContactBody(body: unknown): Violation | null {
  const b = asRecord(body)
  const checks: (Violation | null)[] = [
    capString('name', b.name, FIELD_CAPS.contactName),
    capString('email', b.email, FIELD_CAPS.contactEmail),
    capString('message', b.message, FIELD_CAPS.contactMessage)
  ]
  return checks.find((c): c is Violation => c !== null) ?? null
}
