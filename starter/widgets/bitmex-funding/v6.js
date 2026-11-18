export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const POS = dark ? '#ef6a5e' : '#c8372d', NEG = dark ? '#3cc6a8' : '#12957b', WARN = '#e8a200';
  const mut = `color-mix(in srgb, ${C.text} 62%, transparent)`;
  const faint = `color-mix(in srgb, ${C.text} 14%, transparent)`;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = v => typeof v === 'number' && isFinite(v);
  const REFRESH = 30000, STALE = 90000;
  const INST_URL = 'https://www.bitmex.com/api/v1/instrument?filter=%7B%22state%22%3A%22Open%22%2C%22typ%22%3A%22FFWCSX%22%7D&count=100';
  const HIST_URL = 'https://www.bitmex.com/api/v1/funding?count=500&reverse=true&columns=symbol,timestamp,fundingRate';

  let tab = ['board', 'heat', 'detail'].includes(st.tab) ? st.tab : 'board';
  let sortKey = ['symbol', 'rate', 'ann', 'pred', 'chg', 'vol'].includes(st.sortKey) ? st.sortKey : 'ann';
  let sortDir = st.sortDir === 1 ? 1 : -1;
  let q = typeof st.filterQ === 'string' ? st.filterQ : '';
  let kind = ['all', 'linear', 'inverse'].includes(st.kind) ? st.kind : 'all';
  let sign = ['all', 'pos', 'neg'].includes(st.sign) ? st.sign : 'all';
  let pins = (Array.isArray(st.pins) ? st.pins : []).filter(x => typeof x === 'string').slice(0, 20);
  let sel = typeof st.selected === 'string' ? st.selected : null;
  let range = [3, 7, 30].includes(st.range) ? st.range : 7;
  const persist = () => ctx.setState({ tab, sortKey, sortDir, filterQ: q, kind, sign, pins, selected: sel, range });

  let inst = [], instAt = 0, instErr = null;
  let hist = null, histAt = 0, histErr = null; // symbol -> [{t, r}] ascending
  let det = null, detErr = null, detLoading = false, detSeq = 0;
  let nextTs = 0, busy = false, disposed = false;

  ctx.mount.style.cssText = `height:100%;overflow:auto;box-sizing:border-box;padding:10px;background:${C.background};color:${C.text};font:12px system-ui,sans-serif;`;
  ctx.mount.innerHTML = `<style>
    .fr *{box-sizing:border-box}
    .fr button{font:inherit;cursor:pointer;color:${C.text};background:transparent;border:1px solid ${faint};border-radius:12px;padding:3px 10px}
    .fr button.on{background:${C.accent};border-color:${C.accent};color:#fff;font-weight:600}
    .fr .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
    .fr input{padding:4px 8px;border-radius:8px;border:1px solid ${faint};background:transparent;color:${C.text};width:110px;outline:none}
    .fr table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
    .fr th{font-weight:600;color:${mut};text-align:right;padding:4px 6px;cursor:pointer;white-space:nowrap;position:sticky;top:0;background:${C.background}}
    .fr td{padding:4px 6px;text-align:right;white-space:nowrap}
    .fr th:first-child,.fr td:first-child,.fr th:nth-child(2),.fr td:nth-child(2){text-align:left}
    .fr tr.r{cursor:pointer}.fr tr.r:hover td{background:${faint}}
    .fr tr.sel td{background:color-mix(in srgb, ${C.accent} 18%, transparent)}
    .fr .card{border:1px solid ${faint};border-radius:10px;padding:8px 10px}
  </style><div class="fr"><div class="row" id="hd"></div><div id="sum"></div><div id="main"></div></div>`;
  const $ = s => ctx.mount.querySelector(s), hd = $('#hd'), sum = $('#sum'), main = $('#main');

  // ── derived ──────────────────────────────────────────────────────────────
  const hours = i => { const h = i.fundingInterval ? new Date(i.fundingInterval).getUTCHours() : 8; return h > 0 ? h : 8; };
  const ppy = i => 8760 / hours(i);
  const annOf = i => (num(i.fundingRate) ? i.fundingRate * ppy(i) * 100 : null);
  const bySym = s => inst.find(i => i.symbol === s);
  const pct = (v, d = 4) => (num(v) ? (v > 0 ? '+' : '') + v.toFixed(d) + '%' : '—');
  const colOf = v => (v > 0 ? POS : v < 0 ? NEG : C.text);
  const fmtVol = v => !v ? '—' : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(0) + 'K' : String(v);
  const tint = r => { if (!num(r)) return 'transparent'; const a = (.08 + Math.min(Math.abs(r) / .0015, 1) * .6).toFixed(2); return r >= 0 ? `color-mix(in srgb, ${POS} ${a * 100}%, transparent)` : `color-mix(in srgb, ${NEG} ${a * 100}%, transparent)`; };
  const age = t => { const s = Math.round((Date.now() - t) / 1000); return s < 5 ? 'just now' : s < 90 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };
  const typeTag = i => i.isQuanto ? ['QTO', '#d99a1a'] : i.isInverse ? ['INV', '#8b6cf0'] : ['LIN', '#3b82f6'];

  function spark(arr, w = 70, h = 18) {
    if (!arr || arr.length < 2) return '';
    const mx = Math.max(...arr.map(Math.abs), 1e-9), bw = w / arr.length;
    return `<svg width="${w}" height="${h}" style="vertical-align:middle"><line x1="0" x2="${w}" y1="${h / 2}" y2="${h / 2}" stroke="${C.text}" opacity=".2"/>${arr.map((v, k) => { const bh = Math.max(1, Math.abs(v) / mx * (h / 2 - 1)); return `<rect x="${k * bw + .5}" y="${v >= 0 ? h / 2 - bh : h / 2}" width="${Math.max(1, bw - 1)}" height="${bh}" fill="${colOf(v)}"/>`; }).join('')}</svg>`;
  }

  // ── header, summary ──────────────────────────────────────────────────────
  function paintHead() {
    const b = (on, a, l) => `<button ${a} class="${on ? 'on' : ''}">${l}</button>`;
    const stale = instAt && Date.now() - instAt > STALE;
    const left = nextTs ? Math.max(0, nextTs - Date.now()) : 0, p2 = n => String(n).padStart(2, '0');
    hd.innerHTML = b(tab === 'board', 'data-tab="board"', 'Board') + b(tab === 'heat', 'data-tab="heat"', 'Heatmap') + b(tab === 'detail', 'data-tab="detail"', 'Detail' + (sel ? ' · ' + esc(sel) : '')) +
      `<span style="flex:1"></span>${nextTs ? `<span title="Next funding settlement" style="font-weight:700;color:${C.accent};font-size:14px">⏳ ${p2(Math.floor(left / 3600000))}:${p2(Math.floor(left / 60000) % 60)}:${p2(Math.floor(left / 1000) % 60)}</span>` : ''}
      <span style="color:${stale || instErr ? WARN : mut};font-size:11px">${instAt ? (stale || instErr ? '⚠ ' : '') + 'updated ' + age(instAt) : 'loading…'}</span><button data-refresh="1" title="Refresh">↻</button>`;
  }
  function paintSum() {
    if (!inst.length) { sum.innerHTML = ''; return; }
    const anns = inst.map(annOf).filter(num).sort((a, b) => a - b);
    if (!anns.length) { sum.innerHTML = ''; return; }
    const med = anns[Math.floor(anns.length / 2)], np = anns.filter(v => v > 0).length, nn = anns.filter(v => v < 0).length;
    const bins = 9, lo = Math.max(anns[0], -60), hi = Math.min(anns[anns.length - 1], 60), step = (hi - lo) / bins || 1, cnt = Array(bins).fill(0);
    anns.forEach(v => { cnt[Math.max(0, Math.min(bins - 1, Math.floor((Math.min(Math.max(v, lo), hi) - lo) / step)))]++; });
    const mc = Math.max(...cnt);
    const hist2 = `<svg width="130" height="34">${cnt.map((c, k) => { const mid = lo + (k + .5) * step; return `<rect x="${k * 14.4}" y="${34 - c / mc * 30}" width="13" height="${c / mc * 30}" fill="${colOf(mid)}" opacity=".8"><title>${(lo + k * step).toFixed(0)}% to ${(lo + (k + 1) * step).toFixed(0)}%: ${c} perps</title></rect>`; }).join('')}</svg>`;
    const sorted = inst.filter(i => num(i.fundingRate)).sort((a, b) => b.fundingRate - a.fundingRate);
    const top = sorted[0], bot = sorted[sorted.length - 1];
    sum.innerHTML = `<div class="row" style="align-items:stretch">
      <div class="card"><div style="color:${mut};font-size:10px">Median annualised</div><b style="font-size:17px;color:${colOf(med)}">${pct(med, 1)}</b></div>
      <div class="card"><div style="color:${mut};font-size:10px">Longs pay / shorts pay</div><b style="font-size:17px"><span style="color:${POS}">${np}</span> / <span style="color:${NEG}">${nn}</span></b></div>
      <div class="card"><div style="color:${mut};font-size:10px">Most crowded long</div><b data-sym="${esc(top.symbol)}" style="cursor:pointer;color:${POS}">${esc(top.symbol)} ${pct(annOf(top), 0)}</b></div>
      <div class="card"><div style="color:${mut};font-size:10px">Most crowded short</div><b data-sym="${esc(bot.symbol)}" style="cursor:pointer;color:${NEG}">${esc(bot.symbol)} ${pct(annOf(bot), 0)}</b></div>
      <div class="card" title="Distribution of annualised funding across perps, clipped to ±60%"><div style="color:${mut};font-size:10px">Distribution (ann. %)</div>${hist2}</div></div>`;
  }

  // ── board ────────────────────────────────────────────────────────────────
  function rows() {
    const Q = q.toUpperCase();
    let r = inst.filter(i => (!Q || i.symbol.toUpperCase().includes(Q)) && (kind === 'all' || (kind === 'inverse' ? i.isInverse : !i.isInverse && !i.isQuanto)) &&
      (sign === 'all' || (sign === 'pos' ? i.fundingRate > 0 : i.fundingRate < 0)));
    const v = i => sortKey === 'symbol' ? i.symbol : sortKey === 'rate' ? i.fundingRate : sortKey === 'ann' ? annOf(i) : sortKey === 'pred' ? i.indicativeFundingRate : sortKey === 'chg' ? i.lastChangePcnt : i.volume24h;
    r.sort((a, b) => (pins.includes(b.symbol) - pins.includes(a.symbol)) || (sortKey === 'symbol' ? a.symbol.localeCompare(b.symbol) * -sortDir : ((v(a) ?? -Infinity) - (v(b) ?? -Infinity)) * sortDir));
    return r;
  }
  function paintBoard() {
    const th = (k, l) => `<th data-sort="${k}">${l}${sortKey === k ? (sortDir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
    const f = (cur, key, v, l) => `<button data-f="${key}:${v}" class="${cur === v ? 'on' : ''}">${l}</button>`;
    const r = rows();
    main.innerHTML = `<div class="row"><input id="q" placeholder="Filter symbol…" value="${esc(q)}" aria-label="Filter">${f(kind, 'kind', 'all', 'all')}${f(kind, 'kind', 'linear', 'linear')}${f(kind, 'kind', 'inverse', 'inverse')}<span style="width:6px"></span>${f(sign, 'sign', 'all', 'any')}${f(sign, 'sign', 'pos', 'longs pay')}${f(sign, 'sign', 'neg', 'shorts pay')}</div>
      <div style="overflow-x:auto"><table><thead><tr><th></th>${th('symbol', 'Symbol')}${th('rate', 'Rate')}${th('ann', 'Annualised')}${th('pred', 'Next (indic.)')}<th style="cursor:default">Last ${hist ? '12' : ''}</th>${th('chg', '24h')}${th('vol', 'Volume')}</tr></thead><tbody>${
        r.map(i => { const [tg, tc] = typeTag(i), a = annOf(i), h = hist && hist[i.symbol];
          return `<tr class="r ${sel === i.symbol ? 'sel' : ''}" data-sym="${esc(i.symbol)}" style="background:${tint(i.fundingRate)}"><td data-pin="${esc(i.symbol)}" title="Pin" style="cursor:pointer;color:${pins.includes(i.symbol) ? C.accent : mut}">${pins.includes(i.symbol) ? '★' : '☆'}</td><td><b>${esc(i.symbol)}</b> <span style="font-size:9px;padding:1px 4px;border-radius:4px;background:${tc}33;color:${tc}">${tg}</span></td><td style="color:${colOf(i.fundingRate)};font-weight:600">${pct(i.fundingRate * 100)}</td><td style="color:${colOf(a)}">${pct(a, 1)}</td><td style="color:${colOf(i.indicativeFundingRate)}">${num(i.indicativeFundingRate) ? pct(i.indicativeFundingRate * 100) : '—'}</td><td>${h ? spark(h.slice(-12).map(x => x.r)) : ''}</td><td style="color:${colOf(i.lastChangePcnt)}">${num(i.lastChangePcnt) ? pct(i.lastChangePcnt * 100, 2) : '—'}</td><td>${fmtVol(i.volume24h)}</td></tr>`; }).join('')}</tbody></table></div>
      ${r.length ? '' : `<div style="padding:20px;text-align:center;color:${mut}">No perpetual matches these filters.</div>`}
      <div style="font-size:10px;color:${mut};margin-top:6px">Rate is per settlement; annualised = rate × settlements per year. Red: longs pay shorts. Green: shorts pay longs. ${histErr ? `<span style="color:${WARN}">History strip unavailable (${esc(histErr)}).</span>` : ''}</div>`;
  }

  // ── heatmap ──────────────────────────────────────────────────────────────
  function paintHeat() {
    if (histErr && !hist) { main.innerHTML = `<div style="padding:24px;text-align:center;color:${POS}">Funding history is unavailable: ${esc(histErr)}<div style="margin:8px"><button data-refresh="1">Retry</button></div></div>`; return; }
    if (!hist) { main.innerHTML = `<div style="padding:24px;text-align:center;color:${mut}">Loading funding history…</div>`; return; }
    const syms = Object.keys(hist).filter(s => hist[s].length >= 3).sort((a, b) => (pins.includes(b) - pins.includes(a)) || (Math.abs(hist[b].slice(-1)[0].r) - Math.abs(hist[a].slice(-1)[0].r))).slice(0, 40);
    if (!syms.length) { main.innerHTML = `<div style="padding:24px;text-align:center;color:${mut}">BitMEX returned no recent funding stamps.</div>`; return; }
    const N = 12;
    main.innerHTML = `<div style="font-size:11px;color:${mut};margin-bottom:6px">Last ${N} settlements per perp, newest on the right. Pinned first, then by the size of the latest rate. Click a row to inspect it.</div>
      <div style="display:grid;grid-template-columns:110px repeat(${N},1fr);gap:2px">${syms.map(s => { const a = hist[s].slice(-N); const pad = N - a.length;
        return `<div data-sym="${esc(s)}" style="cursor:pointer;font-weight:${sel === s ? 800 : 600};color:${sel === s ? C.accent : C.text};overflow:hidden;text-overflow:ellipsis">${pins.includes(s) ? '★ ' : ''}${esc(s)}</div>` +
          Array(pad).fill('<div></div>').join('') + a.map(x => `<div data-sym="${esc(s)}" title="${esc(s)} ${x.t.slice(5, 16).replace('T', ' ')} UTC · ${pct(x.r * 100)}" style="height:16px;border-radius:3px;cursor:pointer;background:${tint(x.r)};border:1px solid ${faint}"></div>`).join(''); }).join('')}</div>
      <div style="display:flex;gap:10px;margin-top:8px;font-size:10px;color:${mut};align-items:center"><span style="width:14px;height:10px;background:${tint(.0015)};display:inline-block"></span>longs pay (saturates at 0.15%)<span style="width:14px;height:10px;background:${tint(-.0015)};display:inline-block"></span>shorts pay</div>`;
  }

  // ── detail ───────────────────────────────────────────────────────────────
  function paintDetail() {
    if (!sel) { main.innerHTML = `<div style="padding:28px;text-align:center;color:${mut}">Pick a perpetual on the Board or Heatmap to see its funding history against price.</div>`; return; }
    const i = bySym(sel), rb = [3, 7, 30].map(d => `<button data-range="${d}" class="${range === d ? 'on' : ''}">${d}d</button>`).join('');
    const head = `<div class="row"><b style="font-size:15px">${esc(sel)}</b>${rb}<button data-pin="${esc(sel)}" class="${pins.includes(sel) ? 'on' : ''}">${pins.includes(sel) ? '★ pinned' : '☆ pin'}</button>${i ? `<span style="color:${mut}">now <b style="color:${colOf(i.fundingRate)}">${pct(i.fundingRate * 100)}</b> (${pct(annOf(i), 1)} ann.)</span>` : ''}</div>`;
    if (detLoading && !det) { main.innerHTML = head + `<div style="padding:24px;text-align:center;color:${mut}">Loading ${esc(sel)} history…</div>`; return; }
    if (detErr && !det) { main.innerHTML = head + `<div style="padding:24px;text-align:center;color:${POS}">${esc(detErr)}<div style="margin:8px"><button data-reload="1">Retry</button></div></div>`; return; }
    const hrs = i ? hours(i) : 8, nF = Math.round(range * 24 / hrs);
    const F = det.f.slice(-nF), P = det.p.filter(x => x.t >= F[0].t - 36e5);
    if (F.length < 2) { main.innerHTML = head + `<div style="padding:24px;text-align:center;color:${mut}">Not enough funding history for ${esc(sel)} yet.</div>`; return; }
    const rates = F.map(x => x.r), mean = rates.reduce((a, b) => a + b, 0) / rates.length, per = 8760 / hrs;
    const cum = []; rates.reduce((a, r, k) => (cum[k] = a + r, a + r), 0);
    const posShare = rates.filter(r => r > 0).length / rates.length * 100;
    const W = 640, pl = 46, pr = 8, t0 = F[0].t, t1 = Math.max(F[F.length - 1].t, P.length ? P[P.length - 1].t : 0), X = t => pl + (t - t0) / ((t1 - t0) || 1) * (W - pl - pr);
    const H1 = 100, H2 = 80, H3 = 56, gap = 14, Ht = H1 + H2 + H3 + gap * 3 + 14;
    let s = `<svg id="ch" viewBox="0 0 ${W} ${Ht}" width="100%" style="display:block;touch-action:none">`;
    // price
    const pv = P.map(x => x.c), pmin = Math.min(...pv), pmax = Math.max(...pv), py = v => 6 + (1 - (v - pmin) / ((pmax - pmin) || 1)) * (H1 - 12);
    if (P.length > 1) {
      s += `<path d="${P.map((x, k) => (k ? 'L' : 'M') + X(x.t).toFixed(1) + ' ' + py(x.c).toFixed(1)).join('')}" fill="none" stroke="${C.accent}" stroke-width="1.8"/>`;
      s += `<text x="${pl - 4}" y="12" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${pmax.toPrecision(5)}</text><text x="${pl - 4}" y="${H1 - 2}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${pmin.toPrecision(5)}</text>`;
    } else s += `<text x="${W / 2}" y="${H1 / 2}" font-size="11" text-anchor="middle" fill="${C.text}" opacity=".6">Price history unavailable</text>`;
    s += `<text x="${pl + 2}" y="10" font-size="9" fill="${C.text}" opacity=".5">price (1h close)</text>`;
    // funding bars
    const y2 = H1 + gap, ext = Math.max(...rates.map(Math.abs), 1e-6) * 1.1, zy = y2 + H2 / 2, bw = Math.max(1.5, (W - pl - pr) / F.length * .7);
    s += `<line x1="${pl}" x2="${W - pr}" y1="${zy}" y2="${zy}" stroke="${C.text}" opacity=".25"/>`;
    F.forEach(x => { const h = Math.abs(x.r) / ext * (H2 / 2); s += `<rect x="${(X(x.t) - bw / 2).toFixed(1)}" y="${x.r >= 0 ? zy - h : zy}" width="${bw.toFixed(1)}" height="${Math.max(h, 1).toFixed(1)}" fill="${colOf(x.r)}"/>`; });
    s += `<line x1="${pl}" x2="${W - pr}" y1="${zy - mean / ext * (H2 / 2)}" y2="${zy - mean / ext * (H2 / 2)}" stroke="${WARN}" stroke-dasharray="4 3"/>`;
    s += `<text x="${pl + 2}" y="${y2 + 9}" font-size="9" fill="${C.text}" opacity=".5">funding per settlement (dashed: mean)</text><text x="${pl - 4}" y="${y2 + 9}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${(ext * 100).toFixed(3)}%</text>`;
    // cumulative
    const y3 = y2 + H2 + gap, cmax = Math.max(...cum, 0), cmin = Math.min(...cum, 0), cy = v => y3 + 4 + (1 - (v - cmin) / ((cmax - cmin) || 1)) * (H3 - 8);
    s += `<line x1="${pl}" x2="${W - pr}" y1="${cy(0)}" y2="${cy(0)}" stroke="${C.text}" opacity=".25"/><path d="${F.map((x, k) => (k ? 'L' : 'M') + X(x.t).toFixed(1) + ' ' + cy(cum[k]).toFixed(1)).join('')}" fill="none" stroke="${colOf(cum[cum.length - 1])}" stroke-width="1.8"/>`;
    s += `<text x="${pl + 2}" y="${y3 + 9}" font-size="9" fill="${C.text}" opacity=".5">cumulative funding paid by longs</text><text x="${pl - 4}" y="${y3 + 10}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${(cmax * 100).toFixed(2)}%</text><text x="${pl - 4}" y="${y3 + H3}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${(cmin * 100).toFixed(2)}%</text>`;
    for (let d = 0; d <= (t1 - t0) / 864e5; d += range > 7 ? 5 : 1) { const t = t0 + d * 864e5; s += `<text x="${X(t)}" y="${Ht - 2}" font-size="9" text-anchor="middle" fill="${C.text}" opacity=".6">${new Date(t).toISOString().slice(5, 10)}</text>`; }
    s += `<line id="hv" y1="0" y2="${y3 + H3}" stroke="${C.text}" opacity="0"/><rect id="hit" x="${pl}" y="0" width="${W - pl}" height="${Ht}" fill="transparent"/></svg><div id="ro" style="min-height:18px;color:${mut};margin:2px 0 6px">Hover or touch the chart to read a settlement.</div>`;
    const stat = (l, v, c) => `<div class="card"><div style="color:${mut};font-size:10px">${l}</div><b style="font-size:14px;color:${c || C.text}">${v}</b></div>`;
    main.innerHTML = head + s + `<div class="row" style="align-items:stretch">${stat('Mean / settlement', pct(mean * 100), colOf(mean))}${stat('Annualised mean', pct(mean * per * 100, 1), colOf(mean))}${stat('Longs paid (positive)', posShare.toFixed(0) + '%')}${stat(`Cumulative ${range}d`, pct(cum[cum.length - 1] * 100, 3), colOf(cum[cum.length - 1]))}${stat('Carry per $10k / day', (mean * per / 365 * 1e4 >= 0 ? '+' : '−') + '$' + Math.abs(mean * per / 365 * 1e4).toFixed(2), colOf(mean))}</div>
      <div style="font-size:10px;color:${mut}">Carry is what a short earns (a long pays) per day at the mean rate, on $10,000 notional. Not advice.</div>`;
    const svg = main.querySelector('#ch'), hv = svg.querySelector('#hv'), ro = main.querySelector('#ro');
    const mv = e => {
      const r = svg.getBoundingClientRect(); if (!r.width) return;
      const t = t0 + (((e.clientX - r.left) / r.width * W - pl) / (W - pl - pr)) * (t1 - t0);
      let k = 0; F.forEach((x, j) => { if (Math.abs(x.t - t) < Math.abs(F[k].t - t)) k = j; });
      const pp = P.length ? P.reduce((a, b) => (Math.abs(b.t - F[k].t) < Math.abs(a.t - F[k].t) ? b : a)) : null;
      hv.setAttribute('x1', X(F[k].t)); hv.setAttribute('x2', X(F[k].t)); hv.setAttribute('opacity', '.4');
      ro.innerHTML = `${new Date(F[k].t).toISOString().slice(5, 16).replace('T', ' ')} UTC · <b style="color:${colOf(F[k].r)}">${pct(F[k].r * 100)}</b> (${pct(F[k].r * per * 100, 1)} ann.) · cumulative ${pct(cum[k] * 100, 3)}${pp ? ' · price ' + pp.c.toPrecision(6) : ''}`;
    };
    svg.querySelector('#hit').addEventListener('pointermove', mv); svg.querySelector('#hit').addEventListener('pointerdown', mv);
  }

  const paint = () => { paintHead(); paintSum(); if (instErr && !inst.length) { main.innerHTML = `<div style="padding:28px;text-align:center"><div style="color:${POS};font-weight:600">${esc(instErr)}</div><div style="color:${mut};margin:6px 0 10px">BitMEX's public API did not return the perpetual list.</div><button data-refresh="1">Retry</button></div>`; return; } if (!inst.length) { main.innerHTML = `<div style="padding:28px;text-align:center;color:${mut}">Loading BitMEX perpetuals…</div>`; return; } try { tab === 'heat' ? paintHeat() : tab === 'detail' ? paintDetail() : paintBoard(); } catch (e) { main.innerHTML = `<div style="padding:24px;text-align:center;color:${POS}">Could not draw this view (${esc(e.message)}).</div>`; } };

  // ── data (each source isolated) ──────────────────────────────────────────
  async function getJson(url, ttl) { const r = await ctx.data.http({ url, cacheSeconds: ttl }); if (r.status !== 200 || !Array.isArray(r.data)) throw new Error(r.status === 200 ? 'unexpected response' : 'HTTP ' + r.status); return r.data; }
  async function loadInst() {
    try {
      const d = await getJson(INST_URL, 20);
      if (!d.length) throw new Error('BitMEX returned no open perpetuals');
      inst = d.filter(i => i && typeof i.symbol === 'string'); instAt = Date.now(); instErr = null;
      const fts = inst.map(i => Date.parse(i.fundingTimestamp)).filter(t => t > Date.now()); nextTs = fts.length ? Math.min(...fts) : 0;
    } catch (e) { instErr = e.message || String(e); }
  }
  async function loadHist() {
    try {
      const d = await getJson(HIST_URL, 300), m = {};
      d.slice().reverse().forEach(x => { if (x.symbol && num(x.fundingRate)) (m[x.symbol] = m[x.symbol] || []).push({ t: x.timestamp, r: x.fundingRate }); });
      hist = m; histAt = Date.now(); histErr = null;
    } catch (e) { histErr = e.message || String(e); }
  }
  async function loadDet() {
    if (!sel) return; const sym = sel, seq = ++detSeq; detLoading = true; det = null; detErr = null; paint();
    try {
      const [f, p] = await Promise.allSettled([
        getJson(`https://www.bitmex.com/api/v1/funding?symbol=${encodeURIComponent(sym)}&reverse=true&count=100`, 300),
        getJson(`https://www.bitmex.com/api/v1/trade/bucketed?binSize=1h&symbol=${encodeURIComponent(sym)}&count=720&reverse=true&columns=timestamp,close`, 120)]);
      if (seq !== detSeq || disposed) return;
      if (f.status === 'rejected') throw new Error('Funding history failed: ' + f.reason.message);
      det = { f: f.value.slice().reverse().filter(x => num(x.fundingRate)).map(x => ({ t: Date.parse(x.timestamp), r: x.fundingRate })), p: p.status === 'fulfilled' ? p.value.slice().reverse().filter(x => num(x.close)).map(x => ({ t: Date.parse(x.timestamp), c: x.close })) : [] };
      if (!det.f.length) throw new Error('No funding history for ' + sym);
    } catch (e) { if (seq === detSeq) detErr = e.message || String(e); }
    if (seq === detSeq) { detLoading = false; paint(); }
  }
  async function refresh() {
    if (busy) return; busy = true;
    await Promise.all([loadInst(), tab !== 'detail' || !hist ? loadHist() : null]);
    busy = false; if (disposed) return; paint();
  }
  function select(s) {
    sel = s; persist(); tab = 'detail'; persist(); loadDet();
    const i = bySym(s); ctx.emit('symbol', s); if (i) ctx.emit('funding', { symbol: s, rate: i.fundingRate, annualisedPct: annOf(i) });
  }

  // ── events ───────────────────────────────────────────────────────────────
  ctx.mount.addEventListener('click', e => {
    const t = e.target.closest('[data-tab],[data-sort],[data-f],[data-pin],[data-sym],[data-range],[data-refresh],[data-reload]'); if (!t || !ctx.mount.contains(t)) return; const D = t.dataset;
    if (D.pin) { e.stopPropagation(); pins = pins.includes(D.pin) ? pins.filter(x => x !== D.pin) : [...pins, D.pin]; persist(); return paint(); }
    if (D.tab) { tab = D.tab; persist(); if (tab === 'detail' && sel && !det && !detLoading) loadDet(); else paint(); if (tab === 'heat' && !hist) loadHist().then(paint); }
    else if (D.sort) { sortDir = sortKey === D.sort ? -sortDir : (D.sort === 'symbol' ? 1 : -1); sortKey = D.sort; persist(); paint(); }
    else if (D.f) { const [k, v] = D.f.split(':'); if (k === 'kind') kind = v; else sign = v; persist(); paint(); }
    else if (D.range) { range = +D.range; persist(); paint(); }
    else if (D.sym) select(D.sym);
    else if (D.refresh) refresh();
    else if (D.reload) loadDet();
  });
  ctx.mount.addEventListener('input', e => { if (e.target.id === 'q') { q = e.target.value.trim(); persist(); const pos = e.target.selectionStart; paintBoard(); const n = $('#q'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (_) {} } } });

  const poll = setInterval(refresh, REFRESH), tick = setInterval(paintHead, 1000);
  ctx.onCleanup(() => { disposed = true; clearInterval(poll); clearInterval(tick); });
  if (typeof ctx.onResume === 'function') ctx.onResume(refresh);
  if (typeof ctx.on === 'function') {
    const off = ctx.on('symbol', s => {
      if (typeof s !== 'string' || !inst.length) return;
      const u = s.toUpperCase(), root = u.replace(/(USDT|USDC|USD|PERP)$/, '').replace(/^BTC$/, 'XBT');
      const hit = bySym(u) || inst.find(i => i.rootSymbol === root && !i.isQuanto) || inst.find(i => i.rootSymbol === root);
      if (hit && hit.symbol !== sel) { sel = hit.symbol; tab = 'detail'; persist(); loadDet(); }
    });
    if (typeof off === 'function') ctx.onCleanup(off);
  }

  paint();
  await refresh();
  if (sel && bySym(sel)) { if (tab === 'detail') await loadDet(); else loadDet(); } else if (sel && inst.length) { sel = null; persist(); paint(); }
}
