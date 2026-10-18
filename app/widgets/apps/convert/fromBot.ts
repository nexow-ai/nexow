// Bot → app widget. PURE: a BotDoc in, a five-file tree out, no I/O, no clock.
//
// A bot was one mutable row run by a Nitro cron: a declarative processor spec, a cadence,
// and a delivery set. An app widget holds exactly the same information as FILES — the
// manifest declares the cadence, the grants and the collection; the backend module
// carries the spec as constants and runs the processor through `@nexow/processors`
// (the same library the cron used, so the edge-triggered semantics do not move); the
// frontend is the monitor template that used to be two separate widgets.
//
// Everything a reader could want to know about the converted bot is in the tree: the
// original `bot.json` is kept verbatim under docs/legacy/, and the README says what it
// watches, how often, and where its signals go.
//
// DETERMINISM IS A REQUIREMENT, not a nicety: the migration runner (plan M3) uses
// widgetId = botId and re-runs on every boot until every row is marked, so the same
// doc must produce byte-identical files (hence no Date.now(), stable JSON, path-sorted
// tree) — a second pass must hash to the same version, not mint a new one.

import { PROCESSORS, type ProcessorDataKind } from '~/widgets/apps/processors'
import { SINK_COLUMNS, type Delivery } from '~/bots/contract'
import { serializeBotDoc, type BotDoc } from '~/bots/source'
import { stableStringify } from '~/widgets/apps/stableJson'
import {
  HOST_RE,
  formatManifestIssues,
  validateManifest,
  type AppManifest,
  type AppPermissions
} from '~/widgets/apps/manifest'
import { BACKEND_ENTRY, ENTRY_PATH, MANIFEST_PATH, normalizeFiles, type WidgetFile } from '~/widgets/files'
import type { LineageActor } from '~/widgets/lineage'
import { combinedMonitorCode, monitorConfig, sourceSummary } from './botMonitorTemplate'
import type { ConvertedWidget } from './types'

export const LEGACY_BOT_DOC_PATH = 'docs/legacy/bot.json'
export const README_PATH = 'README.md'

/** The bus topic a bot's signals ride on — unchanged from the legacy runner, so monitor
 *  widgets built by buildBotMonitor keep receiving. */
export function botTopic(botId: string): string {
  return `bot:${botId}`
}

/** `bot-` + the first 8 chars of the id, coerced into SLUG_RE. */
export function botSlug(botId: string): string {
  const head = botId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'legacy'
  return `bot-${head}`
}

export interface FromBotInput {
  botId: string
  doc: BotDoc
  /** The row's `enabled` flag — recorded in the README and `legacy` block so the
   *  migration can carry it to the deployment. */
  enabled: boolean
  author?: LineageActor
}

function cap(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) : s
}

/** The hostname a webhook URL points at, when it is one the manifest can declare
 *  (HOST_RE: a real hostname, not an IP literal). */
function webhookHost(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname.toLowerCase()
    return HOST_RE.test(host) ? host : null
  } catch {
    return null
  }
}

/** The manifest for a bot. Exported so the versions converter's fallback tree can reuse
 *  the shape with only the parts an unparseable spec still has (name + schedule). */
export function botManifest(input: FromBotInput): AppManifest {
  const { botId, doc } = input
  const proc = PROCESSORS[doc.spec.processor]
  const delivery = doc.delivery
  const name = cap(doc.title.trim() || 'Untitled bot', 80)

  // ctx.connections.* refuses any id not declared here — and that includes the
  // KEYLESS venue id a candle/wallet processor reads through (binance, metamask…),
  // which the host resolves to the public feed rather than to a stored credential.
  const connections = new Set<string>()
  if (proc.dataKind === 'account') {
    if (doc.spec.source.connectionId) connections.add(doc.spec.source.connectionId)
  } else {
    connections.add(doc.spec.source.provider)
  }
  if (delivery.includes('db') && doc.dbSink?.connectionId) connections.add(doc.dbSink.connectionId)

  const permissions: AppPermissions = {}
  if (connections.size) permissions.connections = [...connections]
  const host = delivery.includes('webhook') ? webhookHost(doc.webhookSink?.url) : null
  if (host) permissions.egress = [host]
  if (delivery.includes('notify')) permissions.notify = true

  return {
    version: 1,
    slug: botSlug(botId),
    name,
    jobs: { tick: { schedule: doc.schedule } },
    events: [],
    collections: {
      // 'members' is the narrowest read the manifest grammar offers that still lets the
      // owner's own frontend hydrate through ctx.db.query (owner ⊃ member).
      signals: { read: 'members', schema: { topic: 'string', payload: 'json', at: 'number' } }
    },
    permissions,
    legacy: {
      kind: 'bot',
      id: botId,
      processor: doc.spec.processor,
      delivery,
      enabled: input.enabled
    }
  }
}

/** The data fetch a processor kind needs, as source text for the backend. */
function fetchSource(kind: ProcessorDataKind): string {
  switch (kind) {
    case 'candles':
      return `  const candles = await ctx.connections.history(SPEC.source.provider, { symbol: SPEC.source.symbol, interval: SPEC.source.interval, limit: SPEC.source.limit || 200 })
  return { candles: Array.isArray(candles) ? candles : [] }`
    case 'account':
      return `  const trades = await ctx.connections.account(SPEC.source.connectionId, SPEC.source.account ? { account: SPEC.source.account } : {})
  return { candles: [], trades: Array.isArray(trades) ? trades : [] }`
    case 'wallet':
      return `  const wallet = await ctx.connections.wallet(SPEC.source.provider, { address: SPEC.source.address, chain: SPEC.source.chain })
  return { candles: [], wallet: wallet || null }`
  }
}

/**
 * The backend module. Reads like the legacy runner, in order: state → fetch → process →
 * persist state → deliver. Every delivery mirrors server/utils/botRunner.ts
 * byte-for-byte where an outside system reads it (the webhook body, the sink columns,
 * the push summary line + collapse tag) — those have readers the converter cannot see.
 */
export function botBackendCode(input: FromBotInput): string {
  const { doc } = input
  const proc = PROCESSORS[doc.spec.processor]
  const webhook = doc.delivery.includes('webhook') ? doc.webhookSink?.url ?? null : null
  const sink = doc.delivery.includes('db') && doc.dbSink ? { connectionId: doc.dbSink.connectionId, table: doc.dbSink.table } : null
  return `// Converted from a Nexow bot (${doc.spec.processor} · ${sourceSummary(doc.spec.source)}).
// The processor library is the same one the bot runner used; this module only does the
// I/O around it: read state, fetch the data the processor wants, run it, persist state,
// deliver whatever it fired. Edit SPEC/DELIVERY to retune — or replace this file entirely.
import { PROCESSORS, runProcessor } from '@nexow/processors'

const SPEC = ${JSON.stringify(doc.spec)}
const DELIVERY = ${JSON.stringify(doc.delivery)}
const WEBHOOK = ${JSON.stringify(webhook)}
const SINK = ${JSON.stringify(sink)}
const SINK_COLUMNS = ${JSON.stringify(SINK_COLUMNS)}

const proc = PROCESSORS[SPEC.processor]

/** Fetch what the processor reads (dataKind '${proc.dataKind}'). */
async function fetchInput(ctx) {
${fetchSource(proc.dataKind)}
}

/** One lock-screen line for a run's signals — the same rendering the bot runner pushed. */
function summarize(signals) {
  const first = signals[0]
  if (!first) return ''
  const scalars = Object.entries(first.payload || {})
    .filter(([, v]) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    .slice(0, 3)
    .map(([k, v]) => k + ': ' + v)
  const head = scalars.length ? first.topic + ' — ' + scalars.join(', ') : first.topic
  return signals.length > 1 ? head + ' (+' + (signals.length - 1) + ' more)' : head
}

async function tick(ctx) {
  const now = Date.now()
  const botId = ctx.app.legacyId
  const topic = 'bot:' + botId
  const prior = await ctx.state.get()
  const state = prior && typeof prior === 'object' ? prior : {}

  const input = await fetchInput(ctx)
  const out = runProcessor(SPEC, input.candles, state, now, input.trades, input.wallet)
  await ctx.state.set(out.state)
  for (const line of out.logs) ctx.log(line)

  const signals = out.signals
  if (!signals.length) return { signals: 0 }
  const firedAt = new Date(now).toISOString()

  // The app's own feed: every signal, whatever else it is delivered to.
  for (const s of signals) {
    await ctx.db.insert('signals', { topic: s.topic, payload: s.payload, at: now })
  }
  if (DELIVERY.includes('bus')) {
    for (const s of signals) await ctx.emit(topic, { topic: s.topic, ...s.payload })
  }
  if (DELIVERY.includes('notify')) {
    const first = signals[0]
    await ctx.notify({
      title: ctx.app.name || 'Bot alert',
      body: summarize(signals),
      tag: topic,
      data: { botId, topic: first.topic, ...first.payload }
    })
  }
  if (DELIVERY.includes('webhook') && WEBHOOK) {
    for (const s of signals) {
      try {
        const res = await ctx.http(WEBHOOK, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ botId, bot: ctx.app.name, topic: s.topic, firedAt, payload: s.payload })
        })
        if (!res.ok) ctx.log('error', 'webhook: endpoint answered ' + res.status)
      } catch (err) {
        ctx.log('error', 'webhook: ' + (err && err.message ? err.message : 'request failed'))
      }
    }
  }
  if (DELIVERY.includes('db') && SINK) {
    const rows = signals.map((s) => ({ bot_id: botId, topic: s.topic, fired_at: firedAt, payload: JSON.stringify(s.payload || {}) }))
    try {
      await ctx.connections.sinkInsert(SINK.connectionId, { table: SINK.table, columns: SINK_COLUMNS, rows })
    } catch (err) {
      ctx.log('error', 'db sink: ' + (err && err.message ? err.message : 'write failed'))
    }
  }
  return { signals: signals.length }
}

export default { jobs: { tick } }
`
}

const DELIVERY_LABEL: Record<Delivery, string> = {
  notify: 'a notification (Account › Notices + push)',
  bus: 'the widget bus (topic `bot:<id>`, for wired widgets)',
  webhook: 'an HTTPS webhook',
  db: 'a row in your own database table'
}

export function botReadme(input: FromBotInput, manifest: AppManifest): string {
  const { doc } = input
  const proc = PROCESSORS[doc.spec.processor]
  const lines: string[] = [
    `# ${manifest.name}`,
    '',
    `Converted from a Nexow bot (\`${input.botId}\`). ${proc.label}: ${proc.description}`,
    '',
    `- **Watches:** ${sourceSummary(doc.spec.source)}`,
    `- **Runs:** every ${doc.schedule} (job \`tick\` in \`app.json\`)`,
    `- **Signal topic:** \`${doc.spec.signal.topic}\``,
    `- **Delivers to:** ${doc.delivery.map((d) => DELIVERY_LABEL[d]).join('; ')}`,
    `- **Was ${input.enabled ? 'running' : 'paused'}** at conversion time.`
  ]
  if (doc.delivery.includes('webhook') && doc.webhookSink?.url) {
    lines.push(`- **Webhook:** ${doc.webhookSink.url}${manifest.permissions?.egress?.length ? '' : ' — its host cannot be declared in `permissions.egress`, so `ctx.http` will refuse it until you point the webhook at a hostname.'}`)
  }
  if (doc.delivery.includes('db') && doc.dbSink) {
    lines.push(`- **Database sink:** table \`${doc.dbSink.table}\` through connection \`${doc.dbSink.connectionId}\` (columns ${SINK_COLUMNS.join(', ')})`)
  }
  if (input.author?.authorUsername) lines.push(`- **Author:** @${input.author.authorUsername}`)
  lines.push(
    '',
    '## Files',
    '',
    `- \`${ENTRY_PATH}\` — the monitor: latest signal + live feed, hydrated from the \`signals\` collection.`,
    `- \`${BACKEND_ENTRY}\` — the scheduled job: fetches the data, runs the processor from \`@nexow/processors\`, delivers signals.`,
    `- \`${MANIFEST_PATH}\` — schedule, connections, egress and the \`signals\` collection.`,
    `- \`${LEGACY_BOT_DOC_PATH}\` — the original bot source, verbatim.`,
    ''
  )
  return lines.join('\n')
}

/**
 * Convert one bot into an app widget tree.
 *
 * Throws only on a CONVERTER bug (a manifest this module built that its own validator
 * refuses) — user input has already been validated by parseBotDoc, and the versions
 * converter catches the unparseable case before calling here.
 */
export function fromBot(input: FromBotInput): ConvertedWidget {
  const manifest = botManifest(input)
  const check = validateManifest(manifest)
  if (!check.ok) {
    throw new Error(`fromBot built an invalid manifest for bot ${input.botId}: ${formatManifestIssues(check.issues)}`)
  }
  const cfg = monitorConfig({ id: input.botId, title: input.doc.title, spec: input.doc.spec, schedule: input.doc.schedule })
  const files: WidgetFile[] = normalizeFiles([
    { path: ENTRY_PATH, code: combinedMonitorCode(cfg) },
    { path: MANIFEST_PATH, code: `${stableStringify(manifest)}\n` },
    { path: BACKEND_ENTRY, code: botBackendCode(input) },
    { path: LEGACY_BOT_DOC_PATH, code: serializeBotDoc(input.doc) },
    { path: README_PATH, code: botReadme(input, manifest) }
  ])
  return { title: manifest.name, files, manifest: check.manifest, legacyTopic: botTopic(input.botId) }
}
