// Capturing a live bot as a publishable payload, and turning a published one back
// into a bot the installer owns.
//
// The bot analog of capture.ts / install.ts, and the client half of the privacy
// boundary the server sanitizer (sanitize_bot_payload) enforces independently:
// what identifies the AUTHOR's infrastructure never enters the payload —
// source.connectionId / source.account (a stored broker credential reference),
// source.address (a watched wallet), and the webhook/db sinks. Delivery keeps only
// the targets that work without those sinks (notify / bus).
//
// Installing recreates the bot PAUSED under the installer's account. Candle bots
// come out complete and runnable; account/wallet bots come out needing the
// installer's own connection or address (`botNeedsSetup`), which the guided form
// asks for on first edit.
//
// Pure and DOM-free, like the rest of app/marketplace — unit-tested in
// test/marketplace/botAssets.test.ts.

import {
  PROCESSORS,
  normalizeDeliveries,
  scheduleToMs,
  type BotSpec,
  type Delivery,
  type ProcessorKind
} from '~/bots/contract'
import type { BotAssetArtifact, BotAssetSource } from '~/marketplace/assetTypes'
import type { BotDoc } from '~/bots/source'

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The delivery targets that travel: the rest point at the author's own sinks. */
function publicDeliveries(input: unknown): Delivery[] {
  const kept = normalizeDeliveries(input).filter((d) => d === 'notify' || d === 'bus')
  return kept.length ? kept : ['notify']
}

/** The public slice of a bot source — everything else is deliberately dropped. */
function publicSource(source: Record<string, unknown>): BotAssetSource | null {
  const provider = typeof source.provider === 'string' ? source.provider.trim() : ''
  if (!provider) return null
  return {
    provider,
    ...(typeof source.symbol === 'string' && source.symbol ? { symbol: source.symbol } : {}),
    ...(typeof source.interval === 'string' && source.interval ? { interval: source.interval } : {}),
    ...(typeof source.limit === 'number' && Number.isFinite(source.limit) ? { limit: source.limit } : {}),
    ...(typeof source.chain === 'string' && source.chain ? { chain: source.chain } : {})
  }
}

/**
 * Snapshot a saved bot row as a publishable payload, or null when the row has
 * nothing runnable in it. `spec` and `delivery` arrive as untrusted Json.
 */
export function botAssetPayload(row: {
  title: string
  spec: unknown
  schedule: string
  delivery: unknown
}): BotAssetArtifact | null {
  if (!isObject(row.spec)) return null
  const processor = typeof row.spec.processor === 'string' ? row.spec.processor : ''
  if (!processor) return null
  const source = isObject(row.spec.source) ? publicSource(row.spec.source) : null
  if (!source) return null
  const signal = isObject(row.spec.signal) ? row.spec.signal : {}
  const topic = typeof signal.topic === 'string' && signal.topic.trim() ? signal.topic.trim() : 'alert'
  return {
    kind: 'bot',
    title: row.title,
    processor,
    source,
    params: isObject(row.spec.params) ? row.spec.params : {},
    signal: {
      topic,
      ...(isObject(signal.payload) ? { payload: signal.payload } : {})
    },
    schedule: scheduleToMs(row.schedule) ? row.schedule : '15m',
    delivery: publicDeliveries(row.delivery)
  }
}

/** What an installed bot listing is converted from (fed to the fromBot converter). */
export interface BotInstallPlan {
  title: string
  spec: BotSpec
  schedule: string
  delivery: Delivery[]
}

/**
 * Map a published bot back to a creatable bot, or null when its processor isn't
 * one this build knows how to run. The spec keeps only the payload's public
 * source fields, so even a hand-crafted payload can't plant a connection id or
 * an address into the installer's fleet.
 */
export function botInstallPlan(artifact: BotAssetArtifact, fallbackTitle = ''): BotInstallPlan | null {
  const processor = artifact.processor as ProcessorKind
  if (!PROCESSORS[processor]) return null
  const source = publicSource(artifact.source as unknown as Record<string, unknown>)
  if (!source) return null
  return {
    title: artifact.title || fallbackTitle,
    spec: {
      processor,
      source,
      params: { ...artifact.params },
      signal: {
        topic: artifact.signal.topic || 'alert',
        ...(artifact.signal.payload ? { payload: { ...artifact.signal.payload } } : {})
      }
    },
    schedule: scheduleToMs(artifact.schedule) ? artifact.schedule : '15m',
    delivery: publicDeliveries(artifact.delivery)
  }
}

/**
 * The plan as the converter's input (fromBot): a bot document with no sinks, since the
 * author's never travelled. An installed legacy bot is materialised as an app WIDGET
 * from this — the Bots panel it used to land in is gone (plan Part M5).
 */
export function botPlanToDoc(plan: BotInstallPlan): BotDoc {
  return {
    title: plan.title,
    schedule: plan.schedule,
    spec: plan.spec,
    delivery: plan.delivery,
    dbSink: null,
    webhookSink: null
  }
}

/** True when the installed copy still needs the installer's own connection or
 *  wallet address before it can run (account/wallet processors — the private
 *  source never travels). */
export function botNeedsSetup(artifact: BotAssetArtifact): boolean {
  const def = PROCESSORS[artifact.processor as ProcessorKind]
  return !!def && def.dataKind !== 'candles'
}
