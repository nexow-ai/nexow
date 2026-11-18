export async function render(ctx) {
  const C = ctx.theme.colors;
  const PAIRS = ['XBTUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'LTCUSD', 'ADAUSD', 'DOTUSD', 'LINKUSD', 'AVAXUSD'];
  const TABS = [['depth', 'Depth'], ['heat', 'Liquidity heatmap'], ['flow', 'Trade flow']];
  const POLL_MS = 2000, BINS = 28, MAXSNAP = 90;
  const st = ctx.state || {};
  let pair = PAIRS.includes(st.pair) ? st.pair : 'XBTUSD';
  let band = Number(st.band) > 0 ? Number(st.band) : 1;       // +/- % around mid
  let notional = Number(st.notional) > 0 ? Number(st.notional) : 100000;
  let tab = TABS.some(t => t[0] === st.tab) ? st.tab : 'depth';
  let minTrade = Number(st.minTrade) >= 0 ? Number(st.minTrade) : 0; // USD filter for tape
  let pin = Number(st.pin) > 0 && st.pinPair === pair ? Number(st.pin) : null;

  let bids = [], asks = [], trades = [], lastId = '';
  let snaps = [];           // [{t, mid, imb, bins:[bidUsd.. | askUsd..]}]
  let bookOk = 0, tradeOk = 0, bookErr = '', tradeErr = '', hover = null, timer = null, gen = 0;
  const save = p => { try { ctx.setState(p); } catch (_) {} };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dp = p => p >= 1000 ? 1 : p >= 10 ? 2 : p >= 1 ? 3 : 5;
  const fp = p => p.toLocaleString('en-US', { minimumFractionDigits: dp(p), maximumFractionDigits: dp(p) });
  const fs = s => s < 1 ? s.toFixed(4) : s < 100 ? s.toFixed(2) : s.toFixed(0);
  const fu = v => v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toFixed(0);
  const mid = () => (bids.length && asks.length) ? (bids[0][0] + asks[0][0]) / 2 : 0;

  ctx.mount.style.cssText = `height:100%;overflow:auto;box-sizing:border-box;padding:8px 10px;background:${C.background};color:${C.text};font:12px system-ui,sans-serif;`;
  const inp = `background:transparent;color:${C.text};border:1px solid ${C.grid};border-radius:4px;padding:2px 6px;font:inherit`;
  ctx.mount.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
      <select id="pair" style="${inp}"></select>
      <label style="opacity:.7">Band ±<input id="band" type="number" min="0.05" step="0.25" value="${band}" style="${inp};width:56px">%</label>
      <label style="opacity:.7">Trade size $<input id="not" type="number" min="1" step="1000" value="${notional}" style="${inp};width:84px"></label>
      <span id="stale" style="margin-left:auto;font-size:11px;opacity:.8"></span>
    </div>
    <div id="msg"></div>
    <div id="kpis" style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:6px"></div>
    <div id="tabs" style="display:flex;gap:4px;margin-bottom:6px"></div>
    <div style="display:flex;gap:10px;flex-wrap:wrap">
      <div id="main" style="flex:1 1 380px;min-width:300px"></div>
      <div id="side" style="flex:0 1 260px;min-width:220px"></div>
    </div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  $('pair').innerHTML = PAIRS.map(p => `<option value="${p}"${p === pair ? ' selected' : ''}>${p.replace('USD', '/USD')}</option>`).join('');

  // ---- data (book and trades fail independently) ----
  async function getJson(url) {
    const r = await ctx.data.http({ url, cacheSeconds: 0, timeoutMs: 8000 });
    if (r.status !== 200 || !r.data) throw new Error(r.status === 0 ? 'timed out / unreachable' : 'HTTP ' + r.status);
    if (r.data.error && r.data.error.length) throw new Error(r.data.error[0]);
    const res = r.data.result || {};
    const k = Object.keys(res).find(x => x !== 'last');
    if (!k) throw new Error('empty response');
    return { rows: res[k], last: res.last };
  }
  async function fetchBook(g) {
    try {
      const { rows } = await getJson(`https://api.kraken.com/0/public/Depth?pair=${pair}&count=100`);
      if (g !== gen) return;
      const b = (rows.bids || []).map(x => [+x[0], +x[1]]), a = (rows.asks || []).map(x => [+x[0], +x[1]]);
      if (!b.length || !a.length) throw new Error('book is empty');
      bids = b; asks = a; bookOk = Date.now(); bookErr = '';
      snapshot();
    } catch (e) { if (g === gen) bookErr = e.message; }
  }
  async function fetchTrades(g) {
    try {
      const { rows, last } = await getJson(`https://api.kraken.com/0/public/Trades?pair=${pair}&count=200` + (lastId ? `&since=${lastId}` : ''));
      if (g !== gen) return;
      if (last) lastId = last;
      const fresh = rows.map(x => ({ p: +x[0], s: +x[1], t: +x[2], side: x[3] })).reverse();
      trades = [...fresh, ...trades].slice(0, 400); tradeOk = Date.now(); tradeErr = '';
    } catch (e) { if (g === gen) tradeErr = e.message; }
  }
  function snapshot() {
    const m = mid(), lo = m * (1 - band / 100), hi = m * (1 + band / 100), w = (hi - lo) / 2 / BINS;
    const bb = new Array(BINS).fill(0), aa = new Array(BINS).fill(0);
    bids.forEach(([p, s]) => { const i = Math.floor((m - p) / w); if (i >= 0 && i < BINS) bb[i] += p * s; });
    asks.forEach(([p, s]) => { const i = Math.floor((p - m) / w); if (i >= 0 && i < BINS) aa[i] += p * s; });
    const bs = bb.reduce((x, y) => x + y, 0), as = aa.reduce((x, y) => x + y, 0);
    snaps.push({ t: Date.now(), mid: m, w, imb: bs + as ? (bs - as) / (bs + as) : 0, bb, aa });
    if (snaps.length > MAXSNAP) snaps.shift();
  }
  async function poll() {
    const g = gen;
    await Promise.all([fetchBook(g), fetchTrades(g)]);
    if (g === gen) draw();
  }
  function start() { clearInterval(timer); timer = setInterval(() => { if (!document.hidden) poll(); }, POLL_MS); poll(); }

  // ---- maths ----
  function walk(levels, usd, buy) {            // average fill price for a market order of `usd`
    let left = usd, qty = 0;
    for (const [p, s] of levels) { const take = Math.min(left, p * s); qty += take / p; left -= take; if (left <= 0) break; }
    const filled = usd - left;
    return { avg: qty ? filled / qty : 0, filled, full: left <= 0 };
  }
  function cum(levels, m) {
    let c = 0; return levels.map(([p, s]) => { c += s; return { p, c }; });
  }

  // ---- views ----
  function svgDepth() {
    const m = mid(), lo = m * (1 - band / 100), hi = m * (1 + band / 100);
    const cb = cum(bids, m).filter(d => d.p >= lo), ca = cum(asks, m).filter(d => d.p <= hi);
    const W = 520, H = 230, pl = 44, pr = 8, pt = 10, pb = 20, iw = W - pl - pr, ih = H - pt - pb;
    if (!cb.length && !ca.length) return empty(`No resting orders within ±${band}% of mid. Widen the band.`);
    const mx = Math.max(cb.length ? cb[cb.length - 1].c : 0, ca.length ? ca[ca.length - 1].c : 0) || 1;
    const x = p => pl + (p - lo) / (hi - lo) * iw, y = c => pt + ih - c / mx * ih;
    const area = (d, col) => {
      if (!d.length) return '';
      const pts = d.map(q => `${x(q.p).toFixed(1)},${y(q.c).toFixed(1)}`);
      return `<polygon points="${x(d[0].p).toFixed(1)},${y(0)} ${pts.join(' ')} ${x(d[d.length - 1].p).toFixed(1)},${y(0)}" fill="${col}" fill-opacity=".28" stroke="${col}" stroke-width="1.5"/>`;
    };
    // walls: biggest single levels inside the band
    const wall = lv => lv.filter(l => l[0] >= lo && l[0] <= hi).reduce((a, b) => (b[1] > (a ? a[1] : 0) ? b : a), null);
    const wb = wall(bids), wa = wall(asks);
    const mark = (w, col) => w ? `<line x1="${x(w[0])}" x2="${x(w[0])}" y1="${pt}" y2="${pt + ih}" stroke="${col}" stroke-dasharray="2 3" opacity=".7"/><text x="${x(w[0])}" y="${pt + 8}" font-size="9" fill="${col}" text-anchor="middle">wall ${fs(w[1])}</text>` : '';
    const grid = [0, .5, 1].map(f => `<line x1="${pl}" x2="${W - pr}" y1="${y(mx * f)}" y2="${y(mx * f)}" stroke="${C.grid}" opacity=".5"/><text x="${pl - 4}" y="${y(mx * f) + 3}" font-size="9" fill="${C.text}" opacity=".6" text-anchor="end">${fs(mx * f)}</text>`).join('');
    const xl = [0, .25, .5, .75, 1].map(f => `<text x="${pl + f * iw}" y="${H - 6}" font-size="9" fill="${C.text}" opacity=".6" text-anchor="middle">${fp(lo + f * (hi - lo))}</text>`).join('');
    const pinL = pin && pin >= lo && pin <= hi ? `<line x1="${x(pin)}" x2="${x(pin)}" y1="${pt}" y2="${pt + ih}" stroke="${C.accent}" stroke-width="1.5"/><text x="${x(pin)}" y="${H - 18}" font-size="9" fill="${C.accent}" text-anchor="middle">PIN ${fp(pin)}</text>` : '';
    let hv = '';
    if (hover && hover >= lo && hover <= hi) {
      const side = hover <= m ? cb : ca;
      const q = side.filter(d => (hover <= m ? d.p >= hover : d.p <= hover)).pop();
      hv = `<line x1="${x(hover)}" x2="${x(hover)}" y1="${pt}" y2="${pt + ih}" stroke="${C.text}" opacity=".5"/><text x="${Math.min(x(hover) + 4, W - 120)}" y="${pt + 22}" font-size="10" fill="${C.text}">${fp(hover)} · ${((hover / m - 1) * 1e4).toFixed(1)}bp · cum ${q ? fs(q.c) : '0'}</text>`;
    }
    return `<svg id="dsvg" viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;cursor:crosshair">${grid}${area(cb, C.up)}${area(ca, C.down)}${mark(wb, C.up)}${mark(wa, C.down)}<line x1="${x(m)}" x2="${x(m)}" y1="${pt}" y2="${pt + ih}" stroke="${C.text}" opacity=".4" stroke-dasharray="4 4"/>${pinL}${hv}${xl}</svg>
      <div style="font-size:10px;opacity:.6">Click the chart to pin a price level. Hover to read cumulative size.</div>`;
  }

  function svgHeat() {
    if (snaps.length < 3) return empty('Collecting book snapshots… the heatmap fills in every 2 seconds.');
    const W = 520, H = 230, pl = 8, pr = 52, pt = 6, pb = 16, iw = W - pl - pr, ih = H - pt - pb;
    const rows = BINS * 2, rh = ih / rows, n = snaps.length, cw = iw / MAXSNAP;
    let mx = 0; snaps.forEach(s => { s.bb.forEach(v => mx = Math.max(mx, v)); s.aa.forEach(v => mx = Math.max(mx, v)); });
    mx = mx || 1;
    let out = '';
    snaps.forEach((s, i) => {
      const x = pl + (i + MAXSNAP - n) * cw;
      for (let k = 0; k < BINS; k++) {
        const a = s.aa[k], b = s.bb[k];
        if (a > 0) out += `<rect x="${x.toFixed(1)}" y="${(pt + (BINS - 1 - k) * rh).toFixed(1)}" width="${(cw + .4).toFixed(1)}" height="${(rh + .3).toFixed(1)}" fill="${C.down}" fill-opacity="${Math.min(1, Math.sqrt(a / mx)).toFixed(2)}"/>`;
        if (b > 0) out += `<rect x="${x.toFixed(1)}" y="${(pt + (BINS + k) * rh).toFixed(1)}" width="${(cw + .4).toFixed(1)}" height="${(rh + .3).toFixed(1)}" fill="${C.up}" fill-opacity="${Math.min(1, Math.sqrt(b / mx)).toFixed(2)}"/>`;
      }
    });
    const last = snaps[snaps.length - 1], span = last.w * BINS;
    const lbl = [[0, last.mid + span], [.5, last.mid], [1, last.mid - span]].map(([f, p]) => `<text x="${W - pr + 4}" y="${pt + f * ih + 3}" font-size="9" fill="${C.text}" opacity=".7">${fp(p)}</text>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block"><line x1="${pl}" x2="${W - pr}" y1="${pt + ih / 2}" y2="${pt + ih / 2}" stroke="${C.text}" opacity=".35" stroke-dasharray="3 3"/>${out}${lbl}<text x="${pl}" y="${H - 3}" font-size="9" fill="${C.text}" opacity=".6">${Math.round((last.t - snaps[0].t) / 1000)}s of book history · colour = resting USD per price bin (relative to mid)</text></svg>
      <div style="font-size:10px;opacity:.6">Bright bands are walls that persist; a band that vanishes just before price touches it is a pulled order.</div>`;
  }

  function svgFlow() {
    const vis = trades.filter(t => t.p * t.s >= minTrade);
    if (!trades.length) return empty(tradeErr ? 'Trade feed unavailable: ' + tradeErr : 'Waiting for trades…');
    const W = 520, H = 230, pl = 8, pr = 56, pt = 8, pb = 56, iw = W - pl - pr, ih = H - pt - pb;
    const ps = trades.map(t => t.p), lo = Math.min(...ps), hi = Math.max(...ps), rg = hi - lo || 1;
    const t0 = trades[trades.length - 1].t, t1 = trades[0].t, tr = t1 - t0 || 1;
    const maxv = Math.max(...vis.map(t => t.p * t.s), 1);
    const dots = vis.map(t => `<circle cx="${(pl + (t.t - t0) / tr * iw).toFixed(1)}" cy="${(pt + (1 - (t.p - lo) / rg) * ih).toFixed(1)}" r="${(1.5 + Math.sqrt(t.p * t.s / maxv) * 7).toFixed(1)}" fill="${t.side === 'b' ? C.up : C.down}" fill-opacity=".55"/>`).join('');
    // buy/sell volume per time bucket
    const NB = 30, bw = iw / NB, bu = new Array(NB).fill(0), se = new Array(NB).fill(0);
    vis.forEach(t => { const i = Math.min(NB - 1, Math.floor((t.t - t0) / tr * NB)); (t.side === 'b' ? bu : se)[i] += t.p * t.s; });
    const bm = Math.max(...bu, ...se, 1), by = pt + ih + 8, bh = 40;
    const bars = bu.map((v, i) => `<rect x="${pl + i * bw + 1}" y="${by + bh / 2 - v / bm * bh / 2}" width="${bw - 2}" height="${v / bm * bh / 2}" fill="${C.up}"/><rect x="${pl + i * bw + 1}" y="${by + bh / 2}" width="${bw - 2}" height="${se[i] / bm * bh / 2}" fill="${C.down}"/>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block"><line x1="${pl}" x2="${W - pr}" y1="${pt + ih}" y2="${pt + ih}" stroke="${C.grid}"/>${dots}<text x="${W - pr + 4}" y="${pt + 8}" font-size="9" fill="${C.text}" opacity=".7">${fp(hi)}</text><text x="${W - pr + 4}" y="${pt + ih}" font-size="9" fill="${C.text}" opacity=".7">${fp(lo)}</text>${bars}<line x1="${pl}" x2="${W - pr}" y1="${by + bh / 2}" y2="${by + bh / 2}" stroke="${C.grid}"/><text x="${W - pr + 4}" y="${by + 12}" font-size="9" fill="${C.up}">buy $</text><text x="${W - pr + 4}" y="${by + bh - 2}" font-size="9" fill="${C.down}">sell $</text></svg>
      <div style="font-size:10px;opacity:.6">Bubble size = trade value. ${vis.length} of ${trades.length} trades at or above $${fu(minTrade)}.</div>`;
  }
  const empty = m => `<div style="padding:36px 8px;text-align:center;opacity:.7">${esc(m)}</div>`;

  function side() {
    const m = mid();
    if (!m) return '';
    const buy = walk(asks, notional), sell = walk(bids, notional);
    const slip = (r, b) => r.avg ? ((b ? r.avg / asks[0][0] - 1 : 1 - r.avg / bids[0][0]) * 1e4) : 0;
    const row = (lbl, r, b, col) => `<tr><td style="color:${col};font-weight:600">${lbl}</td><td style="text-align:right">${r.avg ? fp(r.avg) : '—'}</td><td style="text-align:right;color:${slip(r, b) > 10 ? C.down : C.text}">${slip(r, b).toFixed(1)}bp${r.full ? '' : ' *'}</td></tr>`;
    const lv = (arr, col, lbl) => {
      const top = arr.slice(0, 8), mx = Math.max(...top.map(x => x[1]), 1);
      return top.map(([p, s]) => `<div class="lv" data-p="${p}" style="position:relative;display:flex;justify-content:space-between;padding:1px 4px;cursor:pointer;font-variant-numeric:tabular-nums;${pin === p ? `outline:1px solid ${C.accent}` : ''}"><i style="position:absolute;inset:0 auto 0 0;width:${s / mx * 100}%;background:${col};opacity:.18"></i><span style="color:${col};position:relative">${fp(p)}</span><span style="position:relative">${fs(s)}</span></div>`).join('');
    };
    const tape = trades.filter(t => t.p * t.s >= minTrade).slice(0, 10).map(t => `<div style="display:flex;justify-content:space-between;padding:1px 4px;color:${t.side === 'b' ? C.up : C.down};font-variant-numeric:tabular-nums"><span>${fp(t.p)}</span><span>${fs(t.s)}</span><span style="opacity:.6">${new Date(t.t * 1000).toTimeString().slice(0, 8)}</span></div>`).join('');
    return `<div style="font-weight:600;margin-bottom:2px">Market order of $${fu(notional)}</div>
      <table style="width:100%;font-size:11px;margin-bottom:6px"><tr style="opacity:.6"><td></td><td style="text-align:right">avg fill</td><td style="text-align:right">slippage</td></tr>${row('Buy', buy, true, C.up)}${row('Sell', sell, false, C.down)}</table>
      ${(!buy.full || !sell.full) ? `<div style="font-size:10px;color:${C.down}">* book snapshot is too thin to fill the whole order.</div>` : ''}
      <div style="font-size:10px;opacity:.6;margin-top:4px">Asks · click a level to pin</div>${lv(asks, C.down)}
      <div style="text-align:center;padding:2px;background:${C.grid};opacity:.8;margin:2px 0">${fp(m)}</div>${lv(bids, C.up)}
      <div style="display:flex;align-items:center;gap:6px;margin:8px 0 2px"><span style="opacity:.6;font-size:10px">Tape · min $</span><select id="mint" style="${inp};font-size:11px">${[0, 1000, 5000, 20000, 100000].map(v => `<option value="${v}"${v === minTrade ? ' selected' : ''}>${v ? fu(v) : 'all'}</option>`).join('')}</select></div>
      ${tape || `<div style="opacity:.6;padding:4px">${tradeErr ? 'Trade feed unavailable: ' + esc(tradeErr) : 'No trades match.'}</div>`}`;
  }

  function kpis() {
    const m = mid();
    if (!m) return '';
    const sp = asks[0][0] - bids[0][0], l = snaps[snaps.length - 1];
    const imb = l ? l.imb : 0;
    const flowB = trades.filter(t => t.side === 'b').reduce((a, t) => a + t.p * t.s, 0), flowS = trades.filter(t => t.side === 's').reduce((a, t) => a + t.p * t.s, 0);
    const spark = snaps.length > 2 ? (() => { const pts = snaps.map((s, i) => `${(i / (snaps.length - 1) * 70).toFixed(1)},${(12 - s.imb * 11).toFixed(1)}`).join(' '); return `<svg width="70" height="24" viewBox="0 0 70 24"><line x1="0" x2="70" y1="12" y2="12" stroke="${C.grid}"/><polyline points="${pts}" fill="none" stroke="${C.accent}" stroke-width="1.4"/></svg>`; })() : '';
    const k = (a, b, col) => `<div><div style="opacity:.6;font-size:10px">${a}</div><div style="font-size:15px;font-weight:700;color:${col || C.text}">${b}</div></div>`;
    const pinInfo = pin ? k('Pinned level', `${fp(pin)} <span style="font-size:11px;font-weight:400">${((pin / m - 1) * 100).toFixed(2)}% from mid</span><span id="unpin" style="cursor:pointer;margin-left:4px;opacity:.6">✕</span>`, C.accent) : '';
    return k('Mid', fp(m)) + k('Spread', `${sp.toFixed(dp(m))} · ${(sp / m * 1e4).toFixed(1)}bp`, sp / m * 1e4 < 5 ? C.up : C.text) +
      k('Book imbalance (±' + band + '%)', `${imb >= 0 ? '+' : ''}${(imb * 100).toFixed(0)}% ${spark}`, imb > .1 ? C.up : imb < -.1 ? C.down : C.text) +
      k('Aggressor flow', flowB + flowS ? `${(flowB / (flowB + flowS) * 100).toFixed(0)}% buys` : '—', flowB > flowS ? C.up : C.down) + pinInfo;
  }

  function stale() {
    const now = Date.now();
    const age = bookOk ? Math.round((now - bookOk) / 1000) : null;
    const old = age == null || age > 10;
    $('stale').innerHTML = age == null ? 'connecting…' : `<span style="color:${old ? C.down : C.up}">●</span> book ${age}s ago${tradeOk && now - tradeOk > 15000 ? ` · <span style="color:${C.down}">trades stale</span>` : ''}`;
  }
  function draw() {
    stale();
    const errs = [];
    if (bookErr) errs.push(`Order book: ${bookErr}${bookOk ? ' (showing last snapshot)' : ''}`);
    if (tradeErr && tab !== 'flow') errs.push(`Trades: ${tradeErr}`);
    $('msg').innerHTML = errs.map(e => `<div style="padding:5px 8px;margin-bottom:4px;border:1px solid ${C.down};color:${C.down};border-radius:4px">${esc(e)}</div>`).join('');
    $('tabs').innerHTML = TABS.map(([k, l]) => `<button data-t="${k}" style="padding:3px 10px;border-radius:12px;border:1px solid ${C.grid};cursor:pointer;font-size:12px;background:${k === tab ? C.accent : 'transparent'};color:${k === tab ? '#fff' : C.text}">${l}</button>`).join('');
    if (!mid()) {
      $('kpis').innerHTML = ''; $('side').innerHTML = '';
      $('main').innerHTML = empty(bookErr ? `Kraken order book is unreachable right now (${bookErr}). Retrying every ${POLL_MS / 1000}s.` : 'Loading the order book…');
      return;
    }
    $('kpis').innerHTML = kpis();
    $('main').innerHTML = tab === 'depth' ? svgDepth() : tab === 'heat' ? svgHeat() : svgFlow();
    $('side').innerHTML = side();
  }

  // ---- interaction (delegated, DOM is rebuilt on every draw) ----
  const priceAt = e => {
    const s = ctx.mount.querySelector('#dsvg'); if (!s) return null;
    const r = s.getBoundingClientRect(), f = (e.clientX - r.left) / (r.width || 1) * 520;
    const m = mid(), lo = m * (1 - band / 100), hi = m * (1 + band / 100);
    const v = lo + (f - 44) / (520 - 44 - 8) * (hi - lo);
    return v >= lo && v <= hi ? v : null;
  };
  const setPin = p => { pin = p; save({ pin: p || 0, pinPair: pair }); if (p) ctx.emit('level', { pair, price: p }); draw(); };
  ctx.mount.addEventListener('click', e => {
    const t = e.target.closest('[data-t]'); if (t) { tab = t.dataset.t; save({ tab }); return draw(); }
    if (e.target.id === 'unpin') return setPin(null);
    const lv = e.target.closest('.lv'); if (lv) return setPin(+lv.dataset.p);
    if (e.target.closest('#dsvg')) { const p = priceAt(e); if (p) setPin(p); }
  });
  ctx.mount.addEventListener('mousemove', e => { if (e.target.closest && e.target.closest('#dsvg')) { hover = priceAt(e); if (tab === 'depth') $('main').innerHTML = svgDepth(); } });
  ctx.mount.addEventListener('change', e => {
    if (e.target.id === 'mint') { minTrade = +e.target.value; save({ minTrade }); draw(); }
  });
  $('pair').addEventListener('change', e => {
    pair = e.target.value; gen++; bids = []; asks = []; trades = []; snaps = []; lastId = ''; bookOk = tradeOk = 0; bookErr = tradeErr = '';
    pin = null; save({ pair, pin: 0, pinPair: pair }); ctx.emit('symbol', pair); draw(); start();
  });
  $('band').addEventListener('change', e => { const v = parseFloat(e.target.value); if (v > 0) { band = v; save({ band }); snaps = []; if (bids.length) snapshot(); draw(); } });
  $('not').addEventListener('change', e => { const v = parseFloat(e.target.value); if (v > 0) { notional = v; save({ notional }); draw(); } });

  const offResume = ctx.onResume && ctx.onResume(() => poll());
  const offTheme = ctx.onThemeChange && ctx.onThemeChange(() => draw());
  const tick = setInterval(() => { if (bookOk) stale(); }, 1000); // keeps the staleness label honest
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(tick); gen++; try { offResume && offResume(); offTheme && offTheme(); } catch (_) {} });
  draw();
  start();
}
