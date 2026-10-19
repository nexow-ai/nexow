// The bot executor — the cloud analogue of the widget sandbox's
// boot(). Given one bot (its spec + prior state), it fetches the keyless
// source candles, runs the declarative processor (pure, no eval), and returns the
// new state, any emitted signals, and buffered logs. It performs NO database I/O:
// the caller (the scheduler tick task or the manual /run route) persists the
// outcome, so this stays a pure function of (bot, now, fetchHistory) and is
// unit-testable with an injected fetcher (test/bots/runtime.test.ts).
//
// Why declarative and not arbitrary code: the Cloudflare Workers runtime blocks
// eval()/new Function(), so Tier-1 bots can only be one of the bundled
// processors in app/bots/contract.ts. Arbitrary run(ctx) code is the
// Tier-2 Workers-for-Platforms path.

import {
  validateSpec,
  runProcessor,
  PROCESSORS,
  type BotSpec,
  type BotSource,
  type EmittedSignal,
  type WalletSnapshot
} from '~/widgets/apps/processors'
import type { OpenTrade } from '~/connections/contract'
import { scheduleToMs } from '~/bots/contract'
import { KEYLESS_PROVIDERS } from '~/connections/keylessProviders'
import { withDeadline } from './withDeadline'
import { fetchEvmWalletSnapshot } from '~/connections/providers/lib/evmWallet'
import { fetchPhantomWalletSnapshot } from '~/connections/providers/phantom'
import type { Candle } from '~/connections/contract'

/** A captured log line, shaped like the widget log store for a shared UI. */
export interface RunLog {
  level: 'log' | 'error'
  message: string
  time: number
}

export interface RunOutcome {
  status: 'ok' | 'error' | 'skipped'
  /** The full state to persist back to the bot row. */
  state: Record<string, unknown>
  signals: EmittedSignal[]
  logs: RunLog[]
  error?: string
  /** Milliseconds until the bot should next run, or null if unschedulable
   *  (bad schedule string) — the caller uses this to advance next_run_at. */
  nextRunMs: number | null
}

/** The bot fields the executor needs (a subset of the DB row). */
export interface RunnableBot {
  spec: unknown
  state: Record<string, unknown> | null
  schedule: string
}

export type HistoryFetcher = (source: BotSource) => Promise<Candle[]>
/** Fetches the open trades for an account (Tier-2) bot. Injected by the
 *  caller (it needs DB access to load + decrypt the connection), so the pure
 *  executor stays testable and never touches the vault directly. */
export type AccountFetcher = (spec: BotSpec) => Promise<OpenTrade[]>
/** Fetches the keyless snapshot for a wallet bot (public address — no
 *  credential, no vault). Injectable for tests; defaults to the live fetch. */
export type WalletFetcher = (source: BotSource) => Promise<WalletSnapshot>

// Bound how much a single run can buffer, so a pathological processor/spec can't
// write an unbounded row.
const MAX_LOGS = 200
const MAX_SIGNALS = 50

/**
 * Hard deadline on the ONE unbounded step of a run: fetching the source data.
 *
 * Everything else here is synchronous and pure. The fetch reaches a third-party
 * venue over the public internet, and a venue that accepts the connection and then
 * never answers used to hold the whole sweep — every other due bot in the batch
 * waited behind it until the Worker invocation was cut short, at which point none
 * of them had run and none of their rows had advanced. The deadline turns that into
 * one bot's error outcome.
 */
export const FETCH_TIMEOUT_MS = 20_000

/** Default keyless history fetch: resolve the allow-listed provider and call its
 *  public fetchHistory (no key, no proxy). Throws for a non-keyless provider. */
export const fetchKeylessHistory: HistoryFetcher = async (source) => {
  const provider = KEYLESS_PROVIDERS[source.provider]
  if (!provider) {
    throw new Error(`Provider '${source.provider}' is not available for bots (keyless venues only)`)
  }
  // Candle sources always have symbol/interval (validateSpec guarantees it); the
  // ?? keeps TS happy now that they're optional on the shared BotSource.
  return provider.fetchHistory(
    { symbol: source.symbol ?? '', interval: source.interval, limit: source.limit },
    null
  )
}

/** Default keyless wallet snapshot: EVM venues read through Blockscout, phantom
 *  through Jupiter — both public, no credential (validateSpec has already
 *  guaranteed the provider is a watchable wallet venue and the address is
 *  well-formed). */
export const fetchKeylessWallet: WalletFetcher = async (source) => {
  if (source.provider === 'phantom') return fetchPhantomWalletSnapshot(source.address ?? '')
  return fetchEvmWalletSnapshot(source.chain, source.address ?? '', source.provider)
}

/** Execute one bot. Never throws — every failure is captured into an
 *  'error' outcome so the scheduler can record it and move on to the next one. */
export async function executeBot(
  bot: RunnableBot,
  opts: {
    now: number
    fetchHistory?: HistoryFetcher
    fetchAccount?: AccountFetcher
    fetchWallet?: WalletFetcher
    /** Deadline for the source fetch; see FETCH_TIMEOUT_MS. Injectable for tests. */
    fetchTimeoutMs?: number
  }
): Promise<RunOutcome> {
  const { now } = opts
  const state = bot.state ?? {}
  const nextRunMs = scheduleToMs(bot.schedule)

  const parsed = validateSpec(bot.spec)
  if (!parsed.ok) return errorOutcome(state, parsed.error, now, nextRunMs)
  const spec = parsed.spec
  const dataKind = PROCESSORS[spec.processor].dataKind

  // Fetch the data the processor needs: an account snapshot (Tier 2, keyed),
  // a keyless wallet snapshot (public address), or keyless candles (Tier 1).
  // Any fetch failure becomes an 'error' outcome.
  let candles: Candle[] = []
  let trades: OpenTrade[] | undefined
  let wallet: WalletSnapshot | undefined
  const timeoutMs = opts.fetchTimeoutMs ?? FETCH_TIMEOUT_MS
  const tooSlow = `data source didn't answer within ${Math.round(timeoutMs / 1000)}s`
  try {
    if (dataKind === 'account') {
      if (!opts.fetchAccount) throw new Error('Account watching needs a connected cloud broker')
      trades = await withDeadline(opts.fetchAccount(spec), timeoutMs, tooSlow)
    } else if (dataKind === 'wallet') {
      const fetchWallet = opts.fetchWallet ?? fetchKeylessWallet
      wallet = await withDeadline(fetchWallet(spec.source), timeoutMs, tooSlow)
    } else {
      const fetchHistory = opts.fetchHistory ?? fetchKeylessHistory
      candles = await withDeadline(fetchHistory(spec.source), timeoutMs, tooSlow)
    }
  } catch (e) {
    return errorOutcome(state, e instanceof Error ? e.message : 'data fetch failed', now, nextRunMs)
  }

  try {
    const out = runProcessor(spec, candles, state, now, trades, wallet)
    const logs = out.logs.slice(0, MAX_LOGS).map((message): RunLog => ({ level: 'log', message, time: now }))
    return {
      status: 'ok',
      state: out.state,
      signals: out.signals.slice(0, MAX_SIGNALS),
      logs,
      nextRunMs
    }
  } catch (e) {
    return errorOutcome(state, e instanceof Error ? e.message : 'processor failed', now, nextRunMs)
  }
}

function errLog(message: string, time: number): RunLog {
  return { level: 'error', message, time }
}

function errorOutcome(state: Record<string, unknown>, message: string, now: number, nextRunMs: number | null): RunOutcome {
  return { status: 'error', state, signals: [], logs: [errLog(message, now)], error: message, nextRunMs }
}
