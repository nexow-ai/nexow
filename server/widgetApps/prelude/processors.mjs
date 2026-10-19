// GENERATED from app/widgets/apps/processors.ts by scripts/gen-widget-processors.mjs.
// Do not edit: run `bun run gen:processors` after changing the TypeScript source.
// Uploaded beside the prelude as processors.mjs; backend imports of
// '@nexow/processors' are rewritten to it at deploy (server/utils/widgetApps/platformImports.ts).
const CLOUD_ACCOUNT_PROVIDER_IDS = ["oanda"];
function isCloudAccountProvider(id) {
  return CLOUD_ACCOUNT_PROVIDER_IDS.includes(id);
}
const WALLET_BOT_EVM_PROVIDERS = ["metamask", "coinbase_wallet", "trust_wallet", "ledger"];
const WALLET_BOT_PROVIDERS = [...WALLET_BOT_EVM_PROVIDERS, "phantom"];
function isWalletBotProvider(id) {
  return WALLET_BOT_PROVIDERS.includes(id);
}
const MAX_SOURCE_LIMIT = 1e3;
const isFiniteNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPosInt = (v) => isFiniteNum(v) && Number.isInteger(v) && v > 0;
function sma(candles, period) {
  if (candles.length < period || period <= 0) return null;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) sum += candles[i].close;
  return sum / period;
}
const OHLC_FIELDS = ["open", "high", "low", "close"];
const THRESHOLD_OPS = ["gt", "lt", "gte", "lte"];
function compare(a, op, b) {
  switch (op) {
    case "gt":
      return a > b;
    case "lt":
      return a < b;
    case "gte":
      return a >= b;
    case "lte":
      return a <= b;
  }
}
const threshold = {
  kind: "threshold",
  dataKind: "candles",
  label: "Threshold alert",
  description: "Emit a signal when a price field crosses a fixed level.",
  params: "field: open|high|low|close (default close), op: gt|lt|gte|lte, value: number",
  validate(p) {
    if (p.field !== void 0 && !OHLC_FIELDS.includes(p.field)) {
      return "field must be one of open, high, low, close";
    }
    if (!THRESHOLD_OPS.includes(p.op)) return "op must be one of gt, lt, gte, lte";
    if (!isFiniteNum(p.value)) return "value must be a finite number";
    return null;
  },
  run({ spec, candles, state, now }) {
    const logs = [];
    const field = spec.params.field ?? "close";
    const op = spec.params.op;
    const value = spec.params.value;
    const last = candles[candles.length - 1];
    if (!last) return { state, signals: [], logs: ["no candles"] };
    const observed = last[field] ?? last.close;
    const matched = compare(observed, op, value);
    const prevMatched = state.matched === true;
    const next = { ...state, matched, lastValue: observed, lastAt: now };
    const seeded = "matched" in state;
    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, field, op, value, observed, time: last.time } }],
        logs
      };
    }
    logs.push(seeded ? `no edge (matched=${matched})` : "seeded");
    return { state: next, signals: [], logs };
  }
};
const change = {
  kind: "change",
  dataKind: "candles",
  label: "Percent-change alert",
  description: "Emit a signal when price moves by at least N% over a lookback window.",
  params: "lookback: candles (int), pct: number (percent), direction: up|down|both (default both)",
  validate(p) {
    if (!isPosInt(p.lookback)) return "lookback must be a positive integer";
    if (!isFiniteNum(p.pct) || p.pct <= 0) return "pct must be a positive number";
    if (p.direction !== void 0 && !["up", "down", "both"].includes(p.direction)) {
      return "direction must be one of up, down, both";
    }
    return null;
  },
  run({ spec, candles, state, now }) {
    const logs = [];
    const lookback = spec.params.lookback;
    const pct = spec.params.pct;
    const direction = spec.params.direction ?? "both";
    if (candles.length <= lookback) return { state, signals: [], logs: [`need > ${lookback} candles`] };
    const last = candles[candles.length - 1];
    const ref = candles[candles.length - 1 - lookback];
    const changePct = ref.close === 0 ? 0 : (last.close - ref.close) / ref.close * 100;
    const matched = direction === "up" ? changePct >= pct : direction === "down" ? changePct <= -pct : Math.abs(changePct) >= pct;
    const prevMatched = state.matched === true;
    const seeded = "matched" in state;
    const next = { ...state, matched, changePct, lastAt: now };
    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, changePct: Number(changePct.toFixed(4)), lookback, from: ref.close, to: last.close, time: last.time } }],
        logs
      };
    }
    logs.push(seeded ? `no edge (change=${changePct.toFixed(2)}%)` : "seeded");
    return { state: next, signals: [], logs };
  }
};
const crossover = {
  kind: "crossover",
  dataKind: "candles",
  label: "Moving-average crossover",
  description: "Emit a signal when a fast SMA crosses a slow SMA (golden/death cross).",
  params: "fast: period (int), slow: period (int), fast < slow",
  validate(p) {
    if (!isPosInt(p.fast)) return "fast must be a positive integer";
    if (!isPosInt(p.slow)) return "slow must be a positive integer";
    if (p.fast >= p.slow) return "fast must be less than slow";
    return null;
  },
  run({ spec, candles, state, now }) {
    const logs = [];
    const fast = spec.params.fast;
    const slow = spec.params.slow;
    const fastMa = sma(candles, fast);
    const slowMa = sma(candles, slow);
    if (fastMa == null || slowMa == null) return { state, signals: [], logs: [`need >= ${slow} candles`] };
    const sign = fastMa > slowMa ? 1 : fastMa < slowMa ? -1 : 0;
    const prevSign = typeof state.sign === "number" ? state.sign : 0;
    const seeded = "sign" in state;
    const next = { ...state, sign, fastMa, slowMa, lastAt: now };
    const last = candles[candles.length - 1];
    if (seeded && sign !== 0 && prevSign !== 0 && sign !== prevSign) {
      const cross = sign > 0 ? "bullish" : "bearish";
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, cross, fast, slow, fastMa, slowMa, time: last.time } }],
        logs
      };
    }
    logs.push(seeded ? `no cross (sign=${sign})` : "seeded");
    return { state: next, signals: [], logs };
  }
};
function rsiValue(candles, period) {
  if (period <= 0 || candles.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const delta = candles[i].close - candles[i - 1].close;
    if (delta >= 0) gains += delta;
    else losses -= delta;
  }
  if (gains === 0 && losses === 0) return 50;
  if (losses === 0) return 100;
  return 100 - 100 / (1 + gains / losses);
}
const rsi = {
  kind: "rsi",
  dataKind: "candles",
  label: "RSI level alert",
  description: "Emit a signal when the RSI enters an oversold/overbought zone (crosses below or above a level).",
  params: "period: candles (int, default 14), level: 0-100 (default 30), direction: below|above (default below)",
  validate(p) {
    if (p.period !== void 0 && (!isPosInt(p.period) || p.period < 2)) return "period must be an integer >= 2";
    if (!isFiniteNum(p.level) || p.level < 0 || p.level > 100) return "level must be a number between 0 and 100";
    if (p.direction !== void 0 && !["below", "above"].includes(p.direction)) {
      return "direction must be 'below' or 'above'";
    }
    return null;
  },
  run({ spec, candles, state, now }) {
    const logs = [];
    const period = spec.params.period ?? 14;
    const level = spec.params.level;
    const direction = spec.params.direction ?? "below";
    const value = rsiValue(candles, period);
    if (value == null) return { state, signals: [], logs: [`need >= ${period + 1} candles`] };
    const matched = direction === "below" ? value <= level : value >= level;
    const prevMatched = state.matched === true;
    const seeded = "matched" in state;
    const next = { ...state, matched, rsi: value, lastAt: now };
    const last = candles[candles.length - 1];
    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, rsi: Number(value.toFixed(2)), period, level, direction, time: last.time } }],
        logs
      };
    }
    logs.push(seeded ? `no edge (rsi=${value.toFixed(2)})` : "seeded");
    return { state: next, signals: [], logs };
  }
};
const volumeSpike = {
  kind: "volume-spike",
  dataKind: "candles",
  label: "Volume-spike alert",
  description: "Emit a signal when the latest candle trades at least N times the average volume of the lookback window.",
  params: "lookback: candles (int, default 24), factor: multiple of average volume (number > 1, default 3)",
  validate(p) {
    if (!isPosInt(p.lookback)) return "lookback must be a positive integer";
    if (!isFiniteNum(p.factor) || p.factor <= 1) return "factor must be a number greater than 1";
    return null;
  },
  run({ spec, candles, state, now }) {
    const logs = [];
    const lookback = spec.params.lookback;
    const factor = spec.params.factor;
    if (candles.length <= lookback) return { state, signals: [], logs: [`need > ${lookback} candles`] };
    const last = candles[candles.length - 1];
    if (typeof last.volume !== "number") return { state, signals: [], logs: ["no volume data from this source"] };
    let sum = 0;
    let counted = 0;
    for (let i = candles.length - 1 - lookback; i < candles.length - 1; i++) {
      const v = candles[i].volume;
      if (typeof v === "number") {
        sum += v;
        counted++;
      }
    }
    if (!counted) return { state, signals: [], logs: ["no volume data from this source"] };
    const avg = sum / counted;
    const ratio = avg === 0 ? 0 : last.volume / avg;
    const matched = avg > 0 && ratio >= factor;
    const prevMatched = state.matched === true;
    const seeded = "matched" in state;
    const next = { ...state, matched, ratio, lastAt: now };
    if (matched && !prevMatched && seeded) {
      return {
        state: next,
        signals: [{ topic: spec.signal.topic, payload: { ...spec.signal.payload, symbol: spec.source.symbol, volume: last.volume, avgVolume: Number(avg.toFixed(4)), ratio: Number(ratio.toFixed(2)), factor, time: last.time } }],
        logs
      };
    }
    logs.push(seeded ? `no edge (ratio=${ratio.toFixed(2)})` : "seeded");
    return { state: next, signals: [], logs };
  }
};
const digest = {
  kind: "digest",
  dataKind: "candles",
  label: "Data digest",
  description: "Emit a snapshot signal every run (latest candle + window stats). No condition \u2014 a heartbeat feed for widgets.",
  params: "(none)",
  validate() {
    return null;
  },
  run({ spec, candles, now }) {
    const last = candles[candles.length - 1];
    if (!last) return { state: {}, signals: [], logs: ["no candles"] };
    let hi = -Infinity;
    let lo = Infinity;
    for (const c of candles) {
      if (c.high > hi) hi = c.high;
      if (c.low < lo) lo = c.low;
    }
    const first = candles[0];
    const changePct = first.close === 0 ? 0 : (last.close - first.close) / first.close * 100;
    return {
      state: { lastAt: now },
      signals: [{
        topic: spec.signal.topic,
        payload: {
          ...spec.signal.payload,
          symbol: spec.source.symbol,
          close: last.close,
          high: hi,
          low: lo,
          changePct: Number(changePct.toFixed(4)),
          candles: candles.length,
          time: last.time
        }
      }],
      logs: []
    };
  }
};
const newTrade = {
  kind: "new-trade",
  dataKind: "account",
  label: "New-trade alert",
  description: "Emit a signal when a new trade opens in a connected broker account (Tier 2, watch-only). Detects trades that appear since the last run.",
  params: "(none)",
  validate() {
    return null;
  },
  run({ spec, trades, state, now }) {
    const open = trades ?? [];
    const currentIds = open.map((t) => t.id);
    const next = { knownTradeIds: currentIds, lastAt: now };
    if (!Array.isArray(state.knownTradeIds)) return { state: next, signals: [], logs: ["seeded"] };
    const known = new Set(state.knownTradeIds);
    const fresh = open.filter((t) => !known.has(t.id));
    const signals = fresh.map((t) => ({
      topic: spec.signal.topic,
      payload: { ...spec.signal.payload, instrument: t.instrument, units: t.units, price: t.price, tradeId: t.id, openTime: t.openTime }
    }));
    return { state: next, signals, logs: signals.length ? [] : ["no new trades"] };
  }
};
const walletActivity = {
  kind: "wallet-activity",
  dataKind: "wallet",
  label: "Wallet activity alert",
  description: "Emit a signal when a new transaction appears on a watched wallet address (EVM wallets, watch-only by public address).",
  params: "(none)",
  validate() {
    return null;
  },
  run({ spec, wallet, state, now }) {
    const txs = wallet?.txs ?? [];
    const currentIds = txs.map((t) => t.id).slice(0, 100);
    const next = { knownTxIds: currentIds, lastAt: now };
    if (!Array.isArray(state.knownTxIds)) return { state: next, signals: [], logs: ["seeded"] };
    const known = new Set(state.knownTxIds);
    const fresh = txs.filter((t) => !known.has(t.id));
    const signals = fresh.map((t) => ({
      topic: spec.signal.topic,
      payload: { ...spec.signal.payload, address: wallet?.address, txId: t.id, text: t.text, time: t.time }
    }));
    return { state: next, signals, logs: signals.length ? [] : ["no new transactions"] };
  }
};
const walletBalance = {
  kind: "wallet-balance",
  dataKind: "wallet",
  label: "Wallet balance change",
  description: "Emit a signal when a watched wallet\u2019s total USD value moves by at least N% from the last alerted level (watch-only by public address).",
  params: "pct: number > 0 (percent move of total USD value since the last alert)",
  validate(p) {
    if (!isFiniteNum(p.pct) || p.pct <= 0) return "pct must be a positive number";
    return null;
  },
  run({ spec, wallet, state, now }) {
    const pct = spec.params.pct;
    const nav = wallet?.nav ?? 0;
    const baseline = typeof state.baselineNav === "number" ? state.baselineNav : null;
    if (baseline === null || baseline <= 0) {
      return { state: { baselineNav: nav, lastAt: now }, signals: [], logs: ["seeded"] };
    }
    const changePct = (nav - baseline) / baseline * 100;
    if (Math.abs(changePct) >= pct) {
      return {
        state: { baselineNav: nav, lastAt: now },
        signals: [{
          topic: spec.signal.topic,
          payload: {
            ...spec.signal.payload,
            address: wallet?.address,
            nav: Number(nav.toFixed(2)),
            baseline: Number(baseline.toFixed(2)),
            changePct: Number(changePct.toFixed(4))
          }
        }],
        logs: []
      };
    }
    return { state: { baselineNav: baseline, lastAt: now }, signals: [], logs: [`no move (change=${changePct.toFixed(2)}%)`] };
  }
};
const PROCESSORS = {
  threshold,
  change,
  crossover,
  rsi,
  "volume-spike": volumeSpike,
  digest,
  "new-trade": newTrade,
  "wallet-activity": walletActivity,
  "wallet-balance": walletBalance
};
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;
function validateSpec(input) {
  if (!isObj(input)) return { ok: false, error: "spec must be an object" };
  const proc = PROCESSORS[input.processor];
  if (!proc) return { ok: false, error: `unknown processor '${String(input.processor)}'` };
  const source = input.source;
  if (!isObj(source)) return { ok: false, error: "spec.source is required" };
  if (!nonEmptyStr(source.provider)) return { ok: false, error: "source.provider is required" };
  const isAccount = proc.dataKind === "account";
  const isWallet = proc.dataKind === "wallet";
  let normalizedSource;
  if (isWallet) {
    if (!isWalletBotProvider(source.provider)) {
      return { ok: false, error: `source.provider '${String(source.provider)}' is not a watchable wallet venue` };
    }
    const provider = source.provider.trim();
    if (proc.kind === "wallet-activity" && provider === "phantom") {
      return { ok: false, error: "phantom has no keyless transaction feed \u2014 wallet-activity works with EVM wallets only" };
    }
    if (!nonEmptyStr(source.address)) return { ok: false, error: "source.address is required for wallet processors" };
    const rawAddress = source.address.trim();
    if (provider === "phantom") {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawAddress)) {
        return { ok: false, error: "source.address must be a base58 Solana address" };
      }
    } else if (!/^0x[0-9a-fA-F]{40}$/.test(rawAddress)) {
      return { ok: false, error: "source.address must be a 0x\u2026 EVM address" };
    }
    const address = provider === "phantom" ? rawAddress : rawAddress.toLowerCase();
    if (source.chain !== void 0 && (typeof source.chain !== "string" || !/^[a-z0-9_]{1,24}$/.test(source.chain.trim()))) {
      return { ok: false, error: "source.chain must be a short chain key (e.g. ethereum, base)" };
    }
    normalizedSource = {
      provider,
      address,
      ...nonEmptyStr(source.chain) ? { chain: source.chain.trim() } : {}
    };
  } else if (isAccount) {
    if (!isCloudAccountProvider(source.provider)) {
      return { ok: false, error: `source.provider '${source.provider}' can't be watched in the cloud` };
    }
    if (!nonEmptyStr(source.connectionId)) return { ok: false, error: "source.connectionId is required for account processors" };
    normalizedSource = {
      provider: source.provider.trim(),
      connectionId: source.connectionId.trim(),
      ...nonEmptyStr(source.account) ? { account: source.account.trim() } : {}
    };
  } else {
    if (!nonEmptyStr(source.symbol)) return { ok: false, error: "source.symbol is required" };
    if (!nonEmptyStr(source.interval)) return { ok: false, error: "source.interval is required" };
    if (source.limit !== void 0 && (!isPosInt(source.limit) || source.limit > MAX_SOURCE_LIMIT)) {
      return { ok: false, error: `source.limit must be a positive integer <= ${MAX_SOURCE_LIMIT}` };
    }
    normalizedSource = {
      provider: source.provider.trim(),
      symbol: source.symbol.trim(),
      interval: source.interval.trim(),
      ...source.limit !== void 0 ? { limit: source.limit } : {}
    };
  }
  const signal = input.signal;
  if (!isObj(signal) || !nonEmptyStr(signal.topic)) return { ok: false, error: "signal.topic is required" };
  if (signal.payload !== void 0 && !isObj(signal.payload)) return { ok: false, error: "signal.payload must be an object" };
  const params = isObj(input.params) ? input.params : {};
  const paramErr = proc.validate(params);
  if (paramErr) return { ok: false, error: `params: ${paramErr}` };
  return {
    ok: true,
    spec: {
      processor: proc.kind,
      source: normalizedSource,
      params,
      signal: {
        topic: signal.topic.trim(),
        ...signal.payload !== void 0 ? { payload: signal.payload } : {}
      }
    }
  };
}
function runProcessor(spec, candles, state, now, trades, wallet) {
  return PROCESSORS[spec.processor].run({ spec, candles, trades, wallet, state, now });
}
export {
  CLOUD_ACCOUNT_PROVIDER_IDS,
  MAX_SOURCE_LIMIT,
  PROCESSORS,
  WALLET_BOT_EVM_PROVIDERS,
  WALLET_BOT_PROVIDERS,
  isCloudAccountProvider,
  isWalletBotProvider,
  rsiValue,
  runProcessor,
  validateSpec
};
