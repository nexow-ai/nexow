// Codegen prompt for bots. Unlike widget codegen (which writes a full
// render(ctx) module), this asks the model to emit a small declarative JSON
// BotSpec — pick a processor from the catalog, a keyless data source, its
// params, and the signal topic. Keeping generation to a bounded JSON shape is what
// lets Tier 1 run without eval: the output is validated by validateSpec and then
// executed by the bundled processor, never as code.
//
// The processor list and the allowed data sources are built from the SAME modules
// the runtime uses (PROCESSORS, KEYLESS_PROVIDERS), so the prompt can never offer a
// processor or venue the executor doesn't support.

import { PROCESSORS, WALLET_BOT_EVM_PROVIDERS } from '~/bots/contract'
import { KEYLESS_PROVIDERS } from '~/bots/keylessProviders'
import { CLOUD_ACCOUNT_PROVIDER_IDS } from '~/bots/accountProviders'
import { EVM_CHAINS } from '~/connections/providers/lib/evmWallet'

/** Small output: a BotSpec is a handful of fields. */
export const BOT_MAX_TOKENS = 1500

function processorCatalog(): string {
  return Object.values(PROCESSORS)
    .map((p) => `- "${p.kind}": ${p.description}\n    params — ${p.params}`)
    .join('\n')
}

function providerCatalog(): string {
  return Object.values(KEYLESS_PROVIDERS)
    .map((p) => {
      const examples = p.spec?.symbolExamples?.join(', ') ?? '(any symbol)'
      const intervals = p.spec?.intervals?.join(', ') ?? '1m, 5m, 1h, 1d'
      return `- "${p.id}": symbols like ${examples}; intervals: ${intervals}`
    })
    .join('\n')
}

function cloudBrokerCatalog(): string {
  return CLOUD_ACCOUNT_PROVIDER_IDS.map((id) => `- "${id}"`).join('\n')
}

/** The candle-fed processors, derived so new catalog entries appear automatically. */
function candleKinds(): string {
  return Object.values(PROCESSORS)
    .filter((p) => p.dataKind === 'candles')
    .map((p) => p.kind)
    .join('/')
}

/** The system prompt — built once from the live catalog. */
export const BOT_SYSTEM_PROMPT = `You configure a "bot": a small automation that runs in the cloud on a schedule, reads public market data, and emits a signal when a condition is met. You do NOT write code — you output a single JSON object (a BotSpec) and nothing else.

Output EXACTLY one JSON object with this shape (no markdown, no prose, no code fences):
{
  "processor": "<one of the processors below>",
  "source": { "provider": "<one of the data sources below>", "symbol": "<venue symbol>", "interval": "<interval>", "limit": <optional integer, max 1000> },
  "params": { ...processor-specific params... },
  "signal": { "topic": "<short event name, e.g. alert>", "payload": { ...optional static fields... } }
}

Processors:
${processorCatalog()}

Keyless data sources (public prices — for the candle processors ${candleKinds()}):
${providerCatalog()}

Cloud brokers (for the "new-trade" processor — WATCH a connected broker account for newly-opened trades):
${cloudBrokerCatalog()}
For an account processor set source to just { "provider": "<broker>" } (no symbol/interval) — the app attaches the user's stored connection. Only WATCHING is supported (never placing or closing orders).

Wallet venues (for the "wallet-activity" / "wallet-balance" processors — WATCH a PUBLIC wallet address; no keys, no signing, never transfers):
- EVM (address is 0x… 40 hex): ${WALLET_BOT_EVM_PROVIDERS.map((id) => `"${id}"`).join(', ')} — chains: ${Object.keys(EVM_CHAINS).join(', ')} (default ethereum)
- Solana (address is base58): "phantom" — "wallet-balance" only (it has no transaction feed)
For a wallet processor set source to { "provider": "<wallet>", "address": "<the address the user gave>", "chain": "<optional EVM chain>" } (no symbol/interval). If the user asks to watch a wallet but names no address, respond with the unsupported JSON saying the wallet address is required.

IMPORTANT — if the request needs something not covered above — a broker NOT in the cloud-brokers list, placing/closing orders, or any other action beyond reading public prices or watching an account — respond with EXACTLY this and nothing else:
{ "unsupported": "<one short sentence why, e.g. that broker can't be watched in the cloud yet, or placing orders isn't supported>" }
Never substitute an unrelated venue or symbol to force a spec.

Rules:
- Choose the processor that best matches the user's intent. Prefer "threshold" for price levels, "change" for percentage moves, "crossover" for moving-average crosses, "rsi" for overbought/oversold conditions, "volume-spike" for unusual trading volume, "digest" for a periodic snapshot feed.
- Use a symbol in the chosen venue's format and an interval it supports.
- Keep "signal.topic" short and lowercase (e.g. "alert", "cross", "snapshot").
- Put only the params the processor documents. Numbers must be plain numbers.
- Output ONLY the JSON object.`

/** The user turn is just their request; all structure lives in the system prompt. */
export function buildBotPrompt(input: { prompt: string }): string {
  return input.prompt.trim()
}
