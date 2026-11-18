export async function render(ctx) {
  const C = ctx.theme.colors;
  const COINS = ['BTC', 'ETH', 'SOL'];
  const FEE_BPS = 15; // spot taker 10 + futures taker 5, paid once (hold to expiry)
  const REFRESH_MS = 30000;
  const st = ctx.state || {};
  let coin = COINS.includes(st.coin) ? st.coin : 'BTC';
  let size = Number(st.size) > 0 ? Number(st.size) : 10000;
  let sel = st.sel || null;
  let data = null, fetchedAt = 0, failed = null, busy = false;

  const usd = (v, d = 0) => '$' + v.toLocaleString('en-US', { maximumFractionDigits: d });
  const pct = (v, d = 2) => (v >= 0 ? '+' : '') + v.toFixed(d) + '%';
  const col = v => (v >= 0 ? C.up : C.down);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  ctx.mount.style.cssText = `height:100%;overflow:auto;box-sizing:border-box;padding:8px 10px;background:${C.background};color:${C.text};font:12px system-ui,sans-serif;`;
  ctx.mount.innerHTML = `
    <div id="hd" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:6px"></div>
    <div id="verdict"></div>
    <div id="chart" style="margin:6px 0"></div>
    <div id="tbl" style="overflow-x:auto"></div>
    <div id="calc" style="margin-top:8px"></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);

  const btnCss = on => `padding:3px 10px;border-radius:4px;border:1px solid ${C.grid};cursor:pointer;font-size:12px;font-weight:600;background:${on ? C.accent : 'transparent'};color:${on ? '#fff' : C.text};`;

  function renderHeader() {
    const hd = $('hd');
    hd.innerHTML = COINS.map(c => `<button data-c="${c}" style="${btnCss(c === coin)}">${c}</button>`).join('') +
      `<span id="age" style="margin-left:auto;font-size:10px;opacity:.7"></span>
       <button id="rf" title="Refresh now" style="${btnCss(false)}">&#8635;</button>`;
    hd.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
      coin = b.dataset.c; sel = null; data = null; failed = null;
      ctx.setState({ coin, sel }); renderAll(); load();
    });
    hd.querySelector('#rf').onclick = () => load(true);
    renderAge();
  }

  function renderAge() {
    const el = $('age'); if (!el) return;
    if (!fetchedAt) { el.textContent = busy ? 'loading…' : ''; return; }
    const s = Math.round((Date.now() - fetchedAt) / 1000);
    const stale = failed || s > REFRESH_MS / 1000 * 3;
    el.style.color = stale ? C.down : C.text;
    el.textContent = (stale ? 'STALE · ' : 'live · ') + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago' + (busy ? ' · …' : '');
  }

  async function j(url, ttl) {
    const r = await ctx.data.http({ url, cacheSeconds: ttl });
    const d = r && r.data;
    if (!d || d.code !== '0' && d.code !== 0 || !Array.isArray(d.data)) throw new Error('OKX returned no data');
    return d.data;
  }

  async function fetchAll() {
    const base = 'https://www.okx.com/api/v5/';
    const [sp, mk, fr, ins, tk] = await Promise.all([
      j(`${base}market/ticker?instId=${coin}-USDT`, 15),
      j(`${base}public/mark-price?instType=SWAP&instId=${coin}-USD-SWAP`, 15),
      j(`${base}public/funding-rate?instId=${coin}-USD-SWAP`, 15),
      j(`${base}public/instruments?instType=FUTURES&uly=${coin}-USD`, 120),
      j(`${base}market/tickers?instType=FUTURES&uly=${coin}-USD`, 15),
    ]);
    const spot = parseFloat(sp[0] && sp[0].last), mark = parseFloat(mk[0] && mk[0].markPx);
    if (!(spot > 0)) throw new Error('no spot price');
    const fr8 = parseFloat(fr[0] && fr[0].fundingRate) || 0;
    const now = Date.now(), tm = {};
    tk.forEach(t => { tm[t.instId] = t; });
    const futures = ins.filter(i => i.state === 'live').map(i => {
      const days = (parseInt(i.expTime, 10) - now) / 86400000;
      const price = parseFloat(tm[i.instId] && tm[i.instId].last);
      if (!(days > 0.01) || !(price > 0)) return null;
      const prem = (price - spot) / spot * 100;
      return { inst: i.instId, label: new Date(parseInt(i.expTime, 10)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }),
        days, price, prem, ann: prem * 365 / days };
    }).filter(Boolean).sort((a, b) => a.days - b.days);
    return { spot, mark, perpBps: mark > 0 ? (mark - spot) / spot * 1e4 : 0, fr8, frAnn: fr8 * 3 * 365 * 100, futures };
  }

  async function load(force) {
    if (busy) return;
    busy = true; renderAge();
    try {
      const d = await fetchAll();
      data = d; fetchedAt = Date.now(); failed = null;
      if (sel && !d.futures.some(f => f.inst === sel)) sel = null;
      if (!sel && d.futures.length) sel = d.futures[0].inst;
      const curve = d.futures.length ? (d.futures.at(-1).ann - d.futures[0].ann) : 0;
      ctx.emit('basis', { coin, spot: d.spot, fundingAnnPct: d.frAnn, front: d.futures[0] ? d.futures[0].ann : null, curveSlope: curve });
    } catch (e) {
      failed = (e && e.message) || 'request failed';
    }
    busy = false; renderAll();
  }

  function verdict() {
    const el = $('verdict');
    if (!data) {
      el.innerHTML = failed
        ? `<div style="padding:14px;border:1px dashed ${C.grid};border-radius:6px;text-align:center">Could not load OKX ${coin} data (${esc(failed)}).<br><span style="opacity:.7">Retrying automatically every 30s.</span></div>`
        : `<div style="padding:14px;text-align:center;opacity:.7">Loading ${coin} term structure…</div>`;
      return;
    }
    const f = data.futures, front = f[0], back = f[f.length - 1];
    let tag, c, why;
    if (!f.length) { tag = 'NO DATED FUTURES'; c = C.text; why = `OKX lists no live ${coin}-USD quarterlies right now; funding is the only carry signal.`; }
    else {
      const avg = f.reduce((a, x) => a + x.ann, 0) / f.length;
      if (f.every(x => x.ann < 0)) { tag = 'BACKWARDATION'; c = C.down; why = 'Every expiry trades below spot: stress / bearish positioning, carry trade is inverted.'; }
      else if (f.some(x => x.ann < 0)) { tag = 'MIXED'; c = C.text; why = 'The curve crosses zero: short-dated and long-dated disagree.'; }
      else if (back.ann > front.ann + 0.5) { tag = 'CONTANGO · STEEPENING'; c = C.up; why = `Avg ${pct(avg, 1)} ann., rising with maturity: market pays more to hold risk further out.`; }
      else if (back.ann < front.ann - 0.5) { tag = 'CONTANGO · FLATTENING'; c = C.up; why = `Avg ${pct(avg, 1)} ann., front is richest: near-term leverage demand.`; }
      else { tag = 'CONTANGO · FLAT'; c = C.up; why = `Avg ${pct(avg, 1)} ann. across expiries.`; }
    }
    el.innerHTML = `<div style="padding:6px 10px;border-left:3px solid ${c};background:${C.grid}22;border-radius:0 6px 6px 0">
      <b style="color:${c};letter-spacing:.04em">${tag}</b>
      <div style="opacity:.85;margin-top:2px">${why}</div>
      ${failed ? `<div style="color:${C.down};margin-top:2px">Refresh failed (${esc(failed)}); showing last good data.</div>` : ''}</div>`;
  }

  function chart() {
    const el = $('chart');
    const f = data ? data.futures : [];
    if (f.length < 1) { el.innerHTML = ''; return; }
    const W = 560, H = 170, p = { l: 44, r: 14, t: 12, b: 26 };
    const dMax = f.at(-1).days * 1.06, ys = f.map(x => x.ann).concat([0, data.frAnn]);
    const lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo || 2) * .15;
    const y0 = lo - pad, y1 = hi + pad;
    const X = d => p.l + d / dMax * (W - p.l - p.r), Y = v => p.t + (1 - (v - y0) / (y1 - y0)) * (H - p.t - p.b);
    let s = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;max-height:240px;display:block" role="img" aria-label="${coin} annualised basis by expiry">`;
    for (let i = 0; i <= 4; i++) {
      const v = y0 + (y1 - y0) * i / 4;
      s += `<line x1="${p.l}" x2="${W - p.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${C.grid}" stroke-width=".5" opacity=".6"/><text x="${p.l - 4}" y="${Y(v) + 3}" text-anchor="end" font-size="9" fill="${C.text}">${v.toFixed(1)}%</text>`;
    }
    s += `<line x1="${p.l}" x2="${W - p.r}" y1="${Y(0)}" y2="${Y(0)}" stroke="${C.text}" stroke-dasharray="4 3" opacity=".5"/>`;
    s += `<line x1="${p.l}" x2="${W - p.r}" y1="${Y(data.frAnn)}" y2="${Y(data.frAnn)}" stroke="${C.accent}" stroke-dasharray="2 3"/><text x="${W - p.r}" y="${Y(data.frAnn) - 3}" text-anchor="end" font-size="9" fill="${C.accent}">perp funding ${pct(data.frAnn, 1)}/yr</text>`;
    const pts = [[X(0), Y(f[0].ann)]].concat(f.map(x => [X(x.days), Y(x.ann)])); // anchor curve at day 0 level of front
    pts.shift();
    s += `<polyline fill="none" stroke="${C.accent}" stroke-width="1.8" points="${pts.map(q => q.join(',')).join(' ')}"/>`;
    f.forEach(x => {
      const on = x.inst === sel, cx = X(x.days), cy = Y(x.ann);
      s += `<g data-i="${x.inst}" style="cursor:pointer"><title>${x.label}: ${pct(x.ann)} ann. · ${x.days.toFixed(0)}d · ${usd(x.price, 1)}</title>
        <circle cx="${cx}" cy="${cy}" r="14" fill="transparent"/>
        <circle cx="${cx}" cy="${cy}" r="${on ? 6 : 4}" fill="${col(x.ann)}" stroke="${on ? C.text : 'none'}" stroke-width="2"/>
        <text x="${cx}" y="${H - p.b + 12}" text-anchor="middle" font-size="9" fill="${on ? C.accent : C.text}" font-weight="${on ? 700 : 400}">${x.label}</text>
        <text x="${cx}" y="${cy + (x.ann >= 0 ? -9 : 15)}" text-anchor="middle" font-size="9" fill="${col(x.ann)}">${pct(x.ann, 1)}</text></g>`;
    });
    el.innerHTML = s + '</svg>';
    el.querySelectorAll('[data-i]').forEach(g => g.onclick = () => pick(g.dataset.i));
  }

  function pick(inst) {
    sel = inst; ctx.setState({ sel });
    const f = data.futures.find(x => x.inst === inst);
    if (f) ctx.emit('symbol', inst);
    renderAll();
  }

  function table() {
    const el = $('tbl');
    if (!data) { el.innerHTML = ''; return; }
    const th = t => `<th style="text-align:right;padding:3px 6px;font-weight:600;opacity:.7">${t}</th>`;
    const row = (name, price, prem, ann, extra, inst) => `<tr ${inst ? `data-i="${inst}" style="cursor:pointer;${inst === sel ? `background:${C.accent}22` : ''}"` : ''}>
      <td style="padding:3px 6px;white-space:nowrap">${name}</td>
      <td style="text-align:right;padding:3px 6px">${price}</td>
      <td style="text-align:right;padding:3px 6px;color:${prem == null ? C.text : col(prem)}">${prem == null ? '—' : pct(prem)}</td>
      <td style="text-align:right;padding:3px 6px;font-weight:700;color:${ann == null ? C.text : col(ann)}">${ann == null ? '—' : pct(ann, 1)}</td>
      <td style="text-align:right;padding:3px 6px;opacity:.7">${extra}</td></tr>`;
    el.innerHTML = `<table style="width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums"><thead><tr><th style="text-align:left;padding:3px 6px;opacity:.7">Instrument</th>${th('Price')}${th('Prem')}${th('Ann.')}${th('Days')}</tr></thead><tbody>` +
      row(coin + ' spot', usd(data.spot, 2), null, null, '—') +
      row(coin + ' perp', usd(data.mark, 2), data.perpBps / 100, data.frAnn, 'funding') +
      data.futures.map(x => row(x.inst.replace(coin + '-USD-', coin + ' '), usd(x.price, 2), x.prem, x.ann, x.days.toFixed(0), x.inst)).join('') +
      `</tbody></table>`;
    el.querySelectorAll('tr[data-i]').forEach(tr => tr.onclick = () => pick(tr.dataset.i));
  }

  function calc() {
    const el = $('calc');
    if (!data) { el.innerHTML = ''; return; }
    const f = data.futures.find(x => x.inst === sel);
    const inp = `padding:3px 6px;width:90px;border:1px solid ${C.grid};border-radius:4px;background:transparent;color:${C.text};font-size:12px;`;
    el.innerHTML = `<div style="border:1px solid ${C.grid};border-radius:6px;padding:8px 10px">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <b>Cash &amp; carry</b><span style="opacity:.7">buy spot + short</span><b>${f ? f.label : '—'}</b>
        <label style="margin-left:auto">Size $ <input id="sz" type="number" min="1" step="100" value="${size}" style="${inp}"></label></div>
      <div id="out" style="margin-top:6px;line-height:1.6"></div></div>`;
    const out = el.querySelector('#out');
    const paint = () => {
      if (!f) { out.textContent = 'No dated future to price.'; return; }
      const gross = size * f.prem / 100, fee = size * FEE_BPS / 1e4, net = gross - fee;
      const netAnn = net / size * 365 / f.days * 100;
      out.innerHTML = `Locked basis <b style="color:${col(gross)}">${usd(gross, 2)}</b> over ${f.days.toFixed(0)}d, fees ~${usd(fee, 2)} (${FEE_BPS} bps)
        &rarr; net <b style="color:${col(net)}">${usd(net, 2)}</b> = <b style="color:${col(netAnn)}">${pct(netAnn, 1)}</b> ann.
        <div style="opacity:.7;font-size:10px">Perp alternative: ${pct(data.frAnn, 1)}/yr funding on the same size ≈ ${usd(size * data.frAnn / 100 * f.days / 365, 2)} over the same window (variable, not locked). Ignores margin cost &amp; USDT/USD basis.</div>`;
    };
    el.querySelector('#sz').oninput = e => {
      const v = parseFloat(e.target.value);
      if (v > 0) { size = v; ctx.setState({ size }); paint(); }
    };
    paint();
  }

  function renderAll() {
    renderHeader(); verdict(); chart(); table(); calc();
  }

  if (typeof ctx.on === 'function') {
    const off = ctx.on('symbol', s => {
      const c = String(s || '').toUpperCase().split(/[-/]/)[0];
      if (COINS.includes(c) && c !== coin) { coin = c; sel = null; data = null; ctx.setState({ coin, sel }); renderAll(); load(); }
    });
    if (typeof off === 'function') ctx.onCleanup(off);
  }
  const t1 = setInterval(() => load(), REFRESH_MS);
  const t2 = setInterval(renderAge, 1000);
  ctx.onCleanup(() => { clearInterval(t1); clearInterval(t2); });

  renderAll();
  await load();
}
