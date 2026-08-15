// A BOT'S SOURCE — the text a bot's code editor edits and its history commits.
//
// A widget's source is obvious: it is the JavaScript module the sandbox runs. A bot has
// no such thing, and cannot: the app deploys to Cloudflare Workers, whose runtime blocks
// eval()/new Function(), so a bot is a DECLARATIVE spec the bundled processor catalog
// executes (see ~/bots/contract). That constraint is load-bearing and this module does
// not try to route around it.
//
// What it does instead is give a bot the one thing it was missing to have the same
// authoring UX as a widget: a single, canonical, human-editable document that IS the bot.
// Everything the user can change about a bot — its title, its cadence, the processor and
// its params, where its signals go — round-trips through this text. So:
//
//   · the code editor edits `bot.json` and nothing else is hidden from it,
//   · a version is a snapshot of that text (hashable, diffable, restorable),
//   · a chat turn commits a new snapshot, exactly as write_widget commits a module.
//
// ── WHY THE SERIALIZER IS HAND-ROLLED ──
// `JSON.stringify(doc, null, 2)` would already round-trip. It would NOT give a stable
// hash: the key order of a spec that came back from Postgres jsonb is not the order it
// went in with (jsonb does not preserve it — the same reason WidgetVersion.files is an
// array, see ~/widgets/files). Two devices holding the same bot would then compute two
// different content hashes for identical bots, and the version rail would call one of
// them tampered. `stableStringify` sorts keys at every level, so the document text is a
// function of the bot's VALUE and nothing else.

import {
  normalizeDbSink,
  normalizeDeliveries,
  normalizeWebhookSink,
  parseSinkTable,
  parseWebhookUrl,
  validateSpec,
  type BotDbSink,
  type BotSpec,
  type BotWebhookSink,
  type Delivery
} from '~/bots/contract'
import type { BotBuilder } from '~/bots/builder'

/** The file the editor shows. Bots are single-document today; the explorer still
 *  renders a tree so the surface matches a widget's and can grow one. */
export const BOT_ENTRY_PATH = 'bot.json'

/**
 * A bot, whole, as an editable value.
 *
 * Deliberately FLATTER than the database row: `spec` is the executable part, but the
 * cadence and the delivery wiring live outside it (schedule is a column; the sinks are
 * their own columns, because delivery config is not part of what the processor runs).
 * A source document that showed only `spec` would be a code editor that silently
 * couldn't change half the bot.
 */
export interface BotDoc {
  title: string
  schedule: string
  spec: BotSpec
  delivery: Delivery[]
  dbSink: BotDbSink | null
  webhookSink: BotWebhookSink | null
}

/** JSON with every object's keys in sorted order, so the text is a pure function of
 *  the value — see the note at the top about jsonb key order. */
function stableStringify(value: unknown, indent = 2, depth = 1): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  const pad = ' '.repeat(indent * depth)
  const closePad = ' '.repeat(indent * (depth - 1))
  if (Array.isArray(value)) {
    if (!value.length) return '[]'
    const items = value.map((v) => `${pad}${stableStringify(v, indent, depth + 1)}`)
    return `[\n${items.join(',\n')}\n${closePad}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (!entries.length) return '{}'
  const items = entries.map(
    ([k, v]) => `${pad}${JSON.stringify(k)}: ${stableStringify(v, indent, depth + 1)}`
  )
  return `{\n${items.join(',\n')}\n${closePad}}`
}

/** The document as the editor shows it. Null sinks are OMITTED rather than written as
 *  `null`: an unwired output is an absent key, which is what a reader expects to see,
 *  and what `parseBotDoc` produces again on the way back. */
export function serializeBotDoc(doc: BotDoc): string {
  const out: Record<string, unknown> = {
    title: doc.title,
    schedule: doc.schedule,
    delivery: normalizeDeliveries(doc.delivery),
    spec: doc.spec
  }
  if (doc.dbSink) out.dbSink = doc.dbSink
  if (doc.webhookSink) out.webhookSink = doc.webhookSink
  return `${stableStringify(out)}\n`
}

export type ParseBotDocResult =
  | { ok: true; doc: BotDoc }
  | { ok: false; error: string }

/**
 * Parse and VALIDATE editor text back into a bot.
 *
 * Every rejection the save path can hit is checked here, in the order the user would
 * hit it: malformed JSON, then an unrunnable spec (validateSpec — the same call the
 * server makes), then delivery config the `bots` table's CHECK constraints would refuse.
 * The editor can therefore say what is wrong before a write is attempted, instead of
 * surfacing a Postgres constraint name.
 */
export function parseBotDoc(text: string): ParseBotDocResult {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Invalid JSON' }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'bot.json must be an object' }
  }
  const obj = raw as Record<string, unknown>

  const check = validateSpec(obj.spec)
  if (!check.ok) return { ok: false, error: check.error }

  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  const schedule = typeof obj.schedule === 'string' && obj.schedule.trim() ? obj.schedule.trim() : '15m'
  const delivery = normalizeDeliveries(obj.delivery)
  const dbSink = normalizeDbSink(obj.dbSink)
  const webhookSink = normalizeWebhookSink(obj.webhookSink)

  const deliveryErr = docDeliveryError({ delivery, dbSink, webhookSink })
  if (deliveryErr) return { ok: false, error: deliveryErr }

  return { ok: true, doc: { title, schedule, spec: check.spec, delivery, dbSink, webhookSink } }
}

/**
 * Why a delivery set can't be saved, as prose — or null when it can.
 *
 * The builder has `deliveryConfigError`, which returns an i18n LEAF because a form field
 * renders it. The editor has no field to hang a message on, so it needs the sentence.
 * Both enforce the same two invariants the `bots` CHECK constraints do, and they are
 * checked in the same order, so the two surfaces cannot disagree about whether a bot
 * is saveable.
 */
export function docDeliveryError(d: Pick<BotDoc, 'delivery' | 'dbSink' | 'webhookSink'>): string | null {
  if (d.delivery.includes('db')) {
    if (!d.dbSink?.connectionId) return 'delivery includes "db" but dbSink.connectionId is missing'
    if (!parseSinkTable(d.dbSink.table)) return 'dbSink.table is not a valid table name'
  }
  if (d.delivery.includes('webhook') && !parseWebhookUrl(d.webhookSink?.url)) {
    return 'delivery includes "webhook" but webhookSink.url is not an https URL'
  }
  return null
}

/** The working draft, as a document. */
export function builderToDoc(b: BotBuilder): BotDoc {
  return {
    title: b.title,
    schedule: b.schedule,
    // Structured-cloned through JSON: the builder is a Vue reactive proxy and the doc
    // is hashed and persisted, so it must be plain (same reason builderToSpec clones).
    spec: JSON.parse(JSON.stringify({
      processor: b.processor,
      source: b.source,
      params: b.params ?? {},
      signal: { topic: b.topic.trim() || 'alert' }
    })) as BotSpec,
    delivery: normalizeDeliveries(b.delivery),
    dbSink: b.dbSink ? { ...b.dbSink } : null,
    webhookSink: b.webhookSink ? { ...b.webhookSink } : null
  }
}

/** A document back into the working draft the guided form edits. `id` is the bot's
 *  row id (null while it has never been saved), not part of the document — an id is
 *  an identity, not source, and copying source must not copy identity. */
export function docToBuilder(doc: BotDoc, id: string | null = null): BotBuilder {
  return {
    id,
    title: doc.title,
    processor: doc.spec.processor,
    source: { ...doc.spec.source },
    params: { ...(doc.spec.params ?? {}) },
    topic: doc.spec.signal?.topic ?? 'alert',
    schedule: doc.schedule,
    delivery: normalizeDeliveries(doc.delivery),
    dbSink: doc.dbSink ? { ...doc.dbSink } : null,
    webhookSink: doc.webhookSink ? { ...doc.webhookSink } : null
  }
}

/** A saved row, as a document — what a bot created before versions existed reads as. */
export function rowToDoc(row: {
  title: string
  schedule: string
  delivery: unknown
  spec: unknown
  db_sink?: unknown
  webhook_sink?: unknown
}): BotDoc {
  return {
    title: row.title,
    schedule: row.schedule || '15m',
    spec: row.spec as BotSpec,
    delivery: normalizeDeliveries(row.delivery),
    dbSink: normalizeDbSink(row.db_sink),
    webhookSink: normalizeWebhookSink(row.webhook_sink)
  }
}

/** The row patch a document writes. The shape `useBots.update()` takes, so a commit
 *  and a form save go through exactly one write path. */
export function docToRowPatch(doc: BotDoc) {
  return {
    title: doc.title || 'Untitled bot',
    schedule: doc.schedule,
    spec: doc.spec,
    delivery: doc.delivery,
    dbSink: doc.dbSink,
    webhookSink: doc.webhookSink
  }
}

/** Two documents are the same bot when their canonical text matches. Compared as text
 *  rather than field-by-field so the editor's notion of "modified" is exactly the one
 *  the hash uses — a draft that differs only in key order or whitespace is not a change. */
export function sameBotDoc(a: BotDoc, b: BotDoc): boolean {
  return serializeBotDoc(a) === serializeBotDoc(b)
}
