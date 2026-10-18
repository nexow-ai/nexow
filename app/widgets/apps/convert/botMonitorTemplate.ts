// Generated "monitor" frontends for a bot — the sandboxed `index.js` of a converted bot
// widget, and the two standalone monitor widgets the Bots panel used to drop on a screen.
//
// A bot with `bus` delivery fans each signal onto the widget event bus under the topic
// `bot:<id>` (the converted backend keeps emitting on exactly that topic, see fromBot.ts).
// These builders produce ready-to-run widget modules — `export async function render(ctx)`
// — that subscribe to that topic via ctx.on and paint the bot's live signals. No AI, no
// eval: the code is a deterministic template (like app/utils/dashboard/imageWidget.ts),
// parameterized per processor kind and unit-tested
// (test/widgets/apps/convert/botMonitorTemplate.test.ts).
//
// Relocated here from app/bots/monitorWidgets.ts (that path is a re-export shim until the
// Bots panel goes). This is a DOM-free, Nuxt-free leaf: it only assembles strings. The
// widget code itself runs later inside the sandboxed iframe, where it reads
// ctx.theme.colors to match the app and persists its last signal in ctx.state so a reload
// still shows a value.
//
// Every host capability the templates touch is GUARDED for absence (`ctx.db?.query`,
// `ctx.setState`): a converted widget may be rendered by an older sandbox that predates
// app widgets, and must degrade to "live signals only" there rather than throw.

import type { BotSource, BotSpec } from '~/widgets/apps/processors'

/** One generated widget: its layout title, its render(ctx) source, and the prompt
 *  string recorded on the widget version (for history/provenance). */
export interface MonitorWidgetSpec {
  title: string
  code: string
  prompt: string
}

/** The bot facts the monitor needs — a subset of a saved bot row. */
export interface BotMonitorInput {
  id: string
  title: string
  spec: BotSpec
  /** Heartbeat cadence ('5m' '1h' …), shown on the status card. */
  schedule: string
}

/** Config baked into the widgets so the sandboxed code knows which bot to watch. */
export interface MonitorConfig {
  botId: string
  title: string
  processor: string
  source: string
  symbol: string
  schedule: string
}

/** 0x1234…abcd — local so this module stays a dependency-free leaf. */
function shortWalletAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/** One line describing where a bot reads from: `binance · BTCUSDT · 15m`, `oanda · account`,
 *  `metamask · 0x1234…abcd`. Same rendering as the Bots panel's sourceSummary. */
export function sourceSummary(source: BotSource): string {
  if (source.address) return `${source.provider} · ${shortWalletAddress(source.address)}`
  if (source.connectionId) return `${source.provider} · account`
  return `${source.provider} · ${source.symbol ?? '—'} · ${source.interval ?? '—'}`
}

/** The config every template bakes in, from a bot's facts. */
export function monitorConfig(bot: BotMonitorInput): MonitorConfig {
  return {
    botId: bot.id,
    title: bot.title?.trim() || 'Bot',
    processor: bot.spec.processor,
    source: sourceSummary(bot.spec.source),
    symbol: bot.spec.source.symbol || bot.spec.source.provider || '',
    schedule: bot.schedule || '15m'
  }
}

// Shared preamble injected at the top of every widget's render(): theme colors +
// tiny formatting helpers. Kept as a plain string (no ${} interpolation) so it can
// be spliced into any template verbatim.
export const BASE_HELPERS = `
  const _c = (ctx.theme && ctx.theme.colors) || {};
  const COL = {
    bg: _c.background || '#0a0a0a',
    text: _c.text || '#e5e5e5',
    grid: _c.grid || '#262626',
    up: _c.up || '#22c55e',
    down: _c.down || '#ef4444',
    accent: _c.accent || '#3b82f6'
  };
  function el(tag, css, txt){ const n = document.createElement(tag); if (css) n.style.cssText = css; if (txt != null) n.textContent = String(txt); return n; }
  function num(v){ if (typeof v !== 'number' || !isFinite(v)) return String(v == null ? '' : v); const a = Math.abs(v); if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 2 }); return v.toFixed(a >= 1 ? 2 : 4); }
  function pct(v){ const n = Number(v); if (!isFinite(n)) return String(v == null ? '' : v); return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function clockOf(ms){ try { return new Date(ms).toLocaleTimeString(); } catch (e) { return ''; } }
  function saveState(patch){ try { if (typeof ctx.setState === 'function') ctx.setState(patch); } catch (e) {} }
`

export const FONT = 'ui-sans-serif,system-ui,-apple-system,sans-serif'

// The processor-aware headline for the latest signal — shared by the hero card and the
// combined template. Plain string, no interpolation.
const HEADLINE_HELPERS = `
  const OP = { gt: '>', lt: '<', gte: '≥', lte: '≤' };
  function headline(p){
    const proc = CFG.processor;
    if (proc === 'digest') return { label: p.symbol || CFG.symbol, primary: num(p.close), secondary: pct(p.changePct) + '  ·  H ' + num(p.high) + '  L ' + num(p.low), tone: Number(p.changePct) >= 0 ? COL.up : COL.down };
    if (proc === 'threshold') return { label: p.symbol || CFG.symbol, primary: num(p.observed), secondary: (p.field || 'close') + ' ' + (OP[p.op] || p.op || '') + ' ' + num(p.value), tone: COL.accent };
    if (proc === 'change') return { label: p.symbol || CFG.symbol, primary: pct(p.changePct), secondary: num(p.from) + ' → ' + num(p.to) + ' · ' + (p.lookback || '') + ' candles', tone: Number(p.changePct) >= 0 ? COL.up : COL.down };
    if (proc === 'crossover') return { label: p.symbol || CFG.symbol, primary: (p.cross === 'bullish' ? 'Bullish' : 'Bearish') + ' cross', secondary: 'MA' + p.fast + ' × MA' + p.slow, tone: p.cross === 'bullish' ? COL.up : COL.down };
    if (proc === 'new-trade') return { label: 'New trade', primary: p.instrument || '—', secondary: (Number(p.units) >= 0 ? 'Long ' : 'Short ') + Math.abs(Number(p.units)) + ' @ ' + num(p.price), tone: Number(p.units) >= 0 ? COL.up : COL.down };
    if (proc === 'wallet-activity') return { label: 'Wallet activity', primary: p.text || 'New transaction', secondary: p.address ? String(p.address).slice(0, 6) + '…' + String(p.address).slice(-4) : '', tone: COL.accent };
    if (proc === 'wallet-balance') return { label: 'Wallet balance', primary: '$' + num(p.nav), secondary: pct(p.changePct) + ' vs $' + num(p.baseline), tone: Number(p.changePct) >= 0 ? COL.up : COL.down };
    return { label: p.topic || CFG.processor, primary: p.symbol || 'Signal', secondary: '', tone: COL.accent };
  }
`

// The feed's row rendering — shared by the feed widget and the combined template.
const FEED_HELPERS = `
  function compact(p){
    const parts = [];
    for (const k in p){
      if (!Object.prototype.hasOwnProperty.call(p, k)) continue;
      if (k === 'topic' || k === 'symbol' || k === 'instrument' || k === 'time' || k === 'openTime') continue;
      const v = p[k];
      if (v == null || typeof v === 'object') continue;
      parts.push(k + ' ' + (typeof v === 'number' ? num(v) : v));
      if (parts.length >= 4) break;
    }
    return parts.join('  ·  ');
  }
  function rowFor(p, at){
    const row = el('div', 'display:flex;flex-direction:column;gap:2px;padding:7px 9px;border:1px solid ' + COL.grid + ';border-radius:9px;flex:none;');
    const top = el('div', 'display:flex;align-items:center;gap:6px;');
    const pill = el('span', 'font-size:10px;font-weight:600;padding:1px 6px;border-radius:9999px;background:' + COL.accent + '22;color:' + COL.accent + ';white-space:nowrap;flex:none;', p.topic || 'signal');
    const sym = el('span', 'font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', p.symbol || p.instrument || '');
    const time = el('span', 'margin-left:auto;font-size:10px;opacity:.5;white-space:nowrap;flex:none;', clockOf(at));
    top.appendChild(pill); if (sym.textContent) top.appendChild(sym); top.appendChild(time);
    const detail = el('div', 'font-size:11px;opacity:.7;font-family:ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', compact(p));
    row.appendChild(top); if (detail.textContent) row.appendChild(detail);
    return row;
  }
`

/** The processor-aware status card: one big headline metric for the latest signal. */
export function heroCode(cfg: MonitorConfig): string {
  return `export async function render(ctx) {
  const CFG = ${JSON.stringify(cfg)};
${BASE_HELPERS}
  const mount = ctx.mount;
  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;box-sizing:border-box;overflow:hidden;';

  const card = el('div', 'width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:14px 16px;border:1px solid ' + COL.grid + ';border-radius:12px;background:' + COL.bg + ';color:' + COL.text + ';font-family:${FONT};overflow:hidden;');
  const head = el('div', 'display:flex;align-items:center;gap:8px;');
  const dot = el('span', 'width:8px;height:8px;border-radius:9999px;flex:none;background:' + COL.accent + ';box-shadow:0 0 0 3px ' + COL.accent + '22;');
  const name = el('div', 'font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.title);
  head.appendChild(dot); head.appendChild(name);
  const sub = el('div', 'font-size:11px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.source + ' · every ' + CFG.schedule);

  const body = el('div', 'flex:1 1 auto;display:flex;flex-direction:column;justify-content:center;gap:4px;min-height:0;');
  const label = el('div', 'font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.symbol || CFG.processor);
  const primary = el('div', 'font-size:30px;line-height:1.1;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', '—');
  const secondary = el('div', 'font-size:12px;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'Waiting for the first signal');
  body.appendChild(label); body.appendChild(primary); body.appendChild(secondary);

  const foot = el('div', 'font-size:10px;opacity:.5;white-space:nowrap;', 'Waiting for the next run…');
  card.appendChild(head); card.appendChild(sub); card.appendChild(body); card.appendChild(foot);
  mount.appendChild(card);
${HEADLINE_HELPERS}
  function paint(p, at){
    const h = headline(p);
    if (h.label) label.textContent = h.label;
    primary.textContent = h.primary != null && h.primary !== '' ? h.primary : '—';
    primary.style.color = h.tone || COL.text;
    secondary.textContent = h.secondary || '';
    dot.style.background = h.tone || COL.accent;
    dot.style.boxShadow = '0 0 0 3px ' + (h.tone || COL.accent) + '22';
    foot.textContent = 'Updated ' + clockOf(at);
  }

  if (ctx.state && ctx.state.last) paint(ctx.state.last, ctx.state.at || Date.now());
  const off = ctx.on('bot:' + CFG.botId, function(p){ if (!p) return; const at = Date.now(); ctx.setState({ last: p, at: at }); paint(p, at); });
  ctx.onCleanup(off);
}
`
}

/** The live signal feed: a scrolling log, newest first, of every bus signal. */
export function feedCode(cfg: MonitorConfig): string {
  return `export async function render(ctx) {
  const CFG = ${JSON.stringify(cfg)};
${BASE_HELPERS}
  const mount = ctx.mount;
  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;box-sizing:border-box;overflow:hidden;';

  const card = el('div', 'width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;border:1px solid ' + COL.grid + ';border-radius:12px;background:' + COL.bg + ';color:' + COL.text + ';font-family:${FONT};overflow:hidden;');
  const head = el('div', 'display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid ' + COL.grid + ';flex:none;');
  const title = el('div', 'font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.title + ' · signals');
  const count = el('div', 'margin-left:auto;font-size:11px;opacity:.5;flex:none;', '0');
  head.appendChild(title); head.appendChild(count);
  const list = el('div', 'flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:6px;');
  const empty = el('div', 'margin:auto;text-align:center;font-size:12px;opacity:.5;padding:16px;', 'No signals yet — waiting for the bot to fire.');
  list.appendChild(empty);
  card.appendChild(head); card.appendChild(list);
  mount.appendChild(card);

  const MAX = 30;
${FEED_HELPERS}
  let items = (ctx.state && Array.isArray(ctx.state.items)) ? ctx.state.items.slice(0, MAX) : [];
  function draw(){
    list.innerHTML = '';
    if (!items.length){ list.appendChild(empty); count.textContent = '0'; return; }
    count.textContent = String(items.length);
    for (let i = 0; i < items.length; i++) list.appendChild(rowFor(items[i].p, items[i].at));
  }
  draw();

  const off = ctx.on('bot:' + CFG.botId, function(p){
    if (!p) return;
    const at = Date.now();
    items.unshift({ p: p, at: at });
    if (items.length > MAX) items = items.slice(0, MAX);
    ctx.setState({ items: items });
    draw();
  });
  ctx.onCleanup(off);
}
`
}

/**
 * The converted bot widget's frontend: the hero card stacked over the signal feed in ONE
 * render. Live signals arrive on `bot:<id>` exactly as for the standalone monitors; on
 * mount the feed is additionally hydrated from the app's `signals` collection
 * (`ctx.db.query('signals', { sort: '-at', limit: 30 })`, which resolves
 * `{ rows: [{ id, data: { topic, payload, at } }], cursor }`) so a freshly opened widget
 * shows what the backend fired while nobody was looking. Both the collection read and
 * ctx.setState are optional on the host side — an older sandbox simply shows live
 * signals only.
 */
export function combinedMonitorCode(cfg: MonitorConfig): string {
  return `export async function render(ctx) {
  const CFG = ${JSON.stringify(cfg)};
${BASE_HELPERS}
  const mount = ctx.mount;
  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;box-sizing:border-box;overflow:hidden;';

  const root = el('div', 'width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;color:' + COL.text + ';font-family:${FONT};overflow:hidden;');

  // ── hero card ──
  const card = el('div', 'flex:none;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:14px 16px;border:1px solid ' + COL.grid + ';border-radius:12px;background:' + COL.bg + ';overflow:hidden;');
  const head = el('div', 'display:flex;align-items:center;gap:8px;');
  const dot = el('span', 'width:8px;height:8px;border-radius:9999px;flex:none;background:' + COL.accent + ';box-shadow:0 0 0 3px ' + COL.accent + '22;');
  const name = el('div', 'font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.title);
  head.appendChild(dot); head.appendChild(name);
  const sub = el('div', 'font-size:11px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.source + ' · every ' + CFG.schedule);
  const body = el('div', 'display:flex;flex-direction:column;gap:4px;min-height:0;');
  const label = el('div', 'font-size:10px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.symbol || CFG.processor);
  const primary = el('div', 'font-size:26px;line-height:1.1;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', '—');
  const secondary = el('div', 'font-size:12px;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'Waiting for the first signal');
  body.appendChild(label); body.appendChild(primary); body.appendChild(secondary);
  const foot = el('div', 'font-size:10px;opacity:.5;white-space:nowrap;', 'Waiting for the next run…');
  card.appendChild(head); card.appendChild(sub); card.appendChild(body); card.appendChild(foot);

  // ── feed ──
  const feed = el('div', 'flex:1 1 auto;min-height:0;box-sizing:border-box;display:flex;flex-direction:column;border:1px solid ' + COL.grid + ';border-radius:12px;background:' + COL.bg + ';overflow:hidden;');
  const fhead = el('div', 'display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid ' + COL.grid + ';flex:none;');
  const ftitle = el('div', 'font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'Signals');
  const count = el('div', 'margin-left:auto;font-size:11px;opacity:.5;flex:none;', '0');
  fhead.appendChild(ftitle); fhead.appendChild(count);
  const list = el('div', 'flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:6px;');
  const empty = el('div', 'margin:auto;text-align:center;font-size:12px;opacity:.5;padding:16px;', 'No signals yet — waiting for the bot to fire.');
  list.appendChild(empty);
  feed.appendChild(fhead); feed.appendChild(list);

  root.appendChild(card); root.appendChild(feed);
  mount.appendChild(root);

  const MAX = 30;
${HEADLINE_HELPERS}
${FEED_HELPERS}
  function paint(p, at){
    const h = headline(p);
    if (h.label) label.textContent = h.label;
    primary.textContent = h.primary != null && h.primary !== '' ? h.primary : '—';
    primary.style.color = h.tone || COL.text;
    secondary.textContent = h.secondary || '';
    dot.style.background = h.tone || COL.accent;
    dot.style.boxShadow = '0 0 0 3px ' + (h.tone || COL.accent) + '22';
    foot.textContent = 'Updated ' + clockOf(at);
  }

  let items = (ctx.state && Array.isArray(ctx.state.items)) ? ctx.state.items.slice(0, MAX) : [];
  function draw(){
    list.innerHTML = '';
    if (!items.length){ list.appendChild(empty); count.textContent = '0'; return; }
    count.textContent = String(items.length);
    for (let i = 0; i < items.length; i++) list.appendChild(rowFor(items[i].p, items[i].at));
  }
  draw();
  if (ctx.state && ctx.state.last) paint(ctx.state.last, ctx.state.at || Date.now());

  // Hydrate from the app's signals collection — the backend writes every fired signal
  // there, so the widget shows history on first open. Optional on older hosts.
  let hydrated = false;
  if (ctx.db && typeof ctx.db.query === 'function') {
    Promise.resolve(ctx.db.query('signals', { sort: '-at', limit: MAX })).then(function(res){
      if (hydrated) return;
      const rows = res && Array.isArray(res.rows) ? res.rows : (Array.isArray(res) ? res : []);
      const seeded = [];
      for (let i = 0; i < rows.length; i++) {
        const d = rows[i] && rows[i].data && typeof rows[i].data === 'object' ? rows[i].data : rows[i];
        if (!d || typeof d !== 'object') continue;
        const payload = d.payload && typeof d.payload === 'object' ? d.payload : {};
        const p = Object.assign({ topic: d.topic }, payload);
        seeded.push({ p: p, at: typeof d.at === 'number' ? d.at : Date.now() });
      }
      if (!seeded.length) return;
      // Newest first; anything that arrived live since mount stays on top.
      const newest = items.length && items[0].at > seeded[0].at ? items : [];
      items = newest.concat(seeded).slice(0, MAX);
      hydrated = true;
      draw();
      if (!(ctx.state && ctx.state.last)) paint(items[0].p, items[0].at);
      saveState({ items: items, last: items[0].p, at: items[0].at });
    }).catch(function(){});
  }

  const off = ctx.on('bot:' + CFG.botId, function(p){
    if (!p) return;
    const at = Date.now();
    hydrated = true;
    items.unshift({ p: p, at: at });
    if (items.length > MAX) items = items.slice(0, MAX);
    saveState({ items: items, last: p, at: at });
    paint(p, at);
    draw();
  });
  ctx.onCleanup(off);
}
`
}

/**
 * Build the widgets for a bot's monitor dashboard: a processor-aware status card
 * plus a live signal feed, both wired to the bot's `bot:<id>` bus topic. The caller
 * (BotsPanel) drops these onto a fresh screen and makes sure the bot delivers to
 * the bus so the signals actually arrive.
 */
export function buildBotMonitor(bot: BotMonitorInput): MonitorWidgetSpec[] {
  const cfg = monitorConfig(bot)
  const title = cfg.title
  return [
    { title: `${title} monitor`, code: heroCode(cfg), prompt: `Live status card for the "${title}" bot` },
    { title: `${title} signals`, code: feedCode(cfg), prompt: `Live signal feed for the "${title}" bot` }
  ]
}
