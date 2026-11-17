export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const UP = C.up || '#16a34a', DN = C.down || '#dc2626', AMBER = dark ? '#fbbf24' : '#b45309';
  const SOFT = dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)';
  const BASE = 'https://www.deribit.com/api/v2/public/';
  const REFRESH_MS = 30000;
  const TABS = [['smile', 'Smile'], ['surface', 'Surface'], ['skew', 'Skew'], ['oi', 'OI & pain']];
  const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

  /* ── persisted state (old keys kept: currency, selExpiry, watchList) ── */
  const st = ctx.state || {};
  let cur = st.currency === 'ETH' ? 'ETH' : 'BTC';
  let tab = TABS.some(t => t[0] === st.tab) ? st.tab : 'smile';
  let sel = st.selExpiry || null;
  let cmp = st.cmpExpiry || '';
  let otm = st.otm !== false;
  let xmode = st.xmode === 'money' ? 'money' : 'strike';
  let range = [25, 50, 100].includes(st.range) ? st.range : 50;
  let pins = Array.isArray(st.watchList) ? st.watchList.filter(p => p && p.instrument_name) : [];
  const persist = () => ctx.setState({ currency: cur, tab, selExpiry: sel, cmpExpiry: cmp, otm, xmode, range, watchList: pins });

  let data = null, fetchedAt = 0, failed = null, busy = false, seq = 0, lastEmit = '';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtK = n => n == null || !isFinite(n) ? '—' : n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : n.toFixed(0);
  const f1 = v => v == null || !isFinite(v) ? '—' : v.toFixed(1);
  const sgn = (v, d = 1) => v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(d);

  /* ── data: one call per source, each isolated ── */
  async function get(path, ttl) {
    try {
      const r = await ctx.data.http({ url: BASE + path, cacheSeconds: ttl });
      if (!r || r.status !== 200) return { ok: false, why: 'HTTP ' + (r && r.status) };
      const v = r.data && r.data.result;
      return v == null ? { ok: false, why: 'empty answer' } : { ok: true, v };
    } catch (e) { return { ok: false, why: String((e && e.message) || e).slice(0, 70) }; }
  }

  function parseChain(rows, now) {
    const exps = {};
    rows.forEach(c => {
      const p = String(c.instrument_name || '').split('-');
      if (p.length !== 4) return;
      const m = /^(\d{1,2})([A-Z]{3})(\d{2})$/.exec(p[1]);
      const k = parseFloat(p[2]);
      if (!m || !(k > 0) || MON[m[2]] == null) return;
      const ts = Date.UTC(2000 + +m[3], MON[m[2]], +m[1], 8);
      const dte = (ts - now) / 864e5;
      if (dte <= 0) return;
      const e = exps[p[1]] || (exps[p[1]] = { tag: p[1], ts, dte, pts: [] });
      e.pts.push({ name: c.instrument_name, k, side: p[3] === 'C' ? 'C' : 'P', iv: +c.mark_iv || 0, oi: +c.open_interest || 0, vol: +c.volume_usd || 0, und: +c.underlying_price || 0 });
    });
    return Object.values(exps).filter(e => e.pts.length).sort((a, b) => a.ts - b.ts);
  }

  async function fetchAll() {
    const now = Date.now(), c = cur;
    const [s, i, v] = await Promise.all([
      get(`get_book_summary_by_currency?currency=${c}&kind=option`, 30),
      get(`get_index_price?index_name=${c.toLowerCase()}_usd`, 10),
      get(`get_volatility_index_data?currency=${c}&start_timestamp=${now - 864e5}&end_timestamp=${now}&resolution=3600`, 60),
    ]);
    if (!s.ok || !Array.isArray(s.v) || !s.v.length) throw new Error('option chain: ' + (s.why || 'no contracts'));
    const exps = parseChain(s.v, now);
    if (!exps.length) throw new Error('option chain has no live expiries');
    let spot = i.ok && i.v && +i.v.index_price;
    if (!spot) { // index failed: fall back to the chain's own underlying price
      const u = exps[0].pts.map(p => p.und).filter(x => x > 0).sort((a, b) => a - b);
      spot = u.length ? u[u.length >> 1] : 0;
    }
    const dvol = v.ok && v.v && Array.isArray(v.v.data) ? v.v.data.filter(r => r && isFinite(r[4])) : [];
    return { c, exps, spot, dvol, at: now, down: { index: !i.ok, dvol: !v.ok || !dvol.length } };
  }

  /* ── derived analytics ── */
  const curve = (e, spot) => e.pts.filter(p => p.iv > 0 && (p.side === 'P' ? p.k < spot : p.k >= spot)).sort((a, b) => a.k - b.k);
  function ivAt(cv, k) {
    if (cv.length < 2 || k < cv[0].k || k > cv[cv.length - 1].k) return null;
    for (let i = 1; i < cv.length; i++) if (cv[i].k >= k) {
      const a = cv[i - 1], b = cv[i];
      return b.k === a.k ? b.iv : a.iv + (b.iv - a.iv) * (k - a.k) / (b.k - a.k);
    }
    return null;
  }
  function stats(e, spot) {
    if (e._s && e._spot === spot) return e._s;
    const cv = curve(e, spot);
    const near = e.pts.filter(p => p.iv > 0).sort((a, b) => Math.abs(a.k - spot) - Math.abs(b.k - spot));
    const atm = near.length ? near.filter(p => p.k === near[0].k).reduce((s, p, _, a) => s + p.iv / a.length, 0) : null;
    const p90 = ivAt(cv, spot * 0.9), c110 = ivAt(cv, spot * 1.1);
    const rr = p90 != null && c110 != null ? p90 - c110 : null;
    const fly = p90 != null && c110 != null && atm != null ? (p90 + c110) / 2 - atm : null;
    const ks = [...new Set(e.pts.map(p => p.k))];
    let pain = null, best = Infinity;
    ks.forEach(K => {
      let t = 0;
      e.pts.forEach(p => { t += p.oi * (p.side === 'C' ? Math.max(0, K - p.k) : Math.max(0, p.k - K)); });
      if (t < best) { best = t; pain = K; }
    });
    const co = e.pts.filter(p => p.side === 'C').reduce((s, p) => s + p.oi, 0);
    const po = e.pts.filter(p => p.side === 'P').reduce((s, p) => s + p.oi, 0);
    const em = atm != null ? atm / 100 * Math.sqrt(e.dte / 365) : null; // 1-sigma move, fraction of spot
    e._spot = spot;
    return (e._s = { cv, atm, rr, fly, pain, co, po, pc: co ? po / co : null, em, oi: (co + po) * spot });
  }

  /* ── tiny SVG chart kit ── */
  const lin = (d0, d1, r0, r1) => v => d1 === d0 ? (r0 + r1) / 2 : r0 + (v - d0) / (d1 - d0) * (r1 - r0);
  const txt = (x, y, s, a = 'middle', o = .55, sz = 10) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="${sz}" fill="${C.text}" opacity="${o}">${esc(s)}</text>`;
  function frame(W, H, pad, sy, y0, y1, fmt, ticks = 4) {
    let s = '';
    for (let i = 0; i <= ticks; i++) {
      const v = y0 + (y1 - y0) * i / ticks, y = sy(v);
      s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y}" y2="${y}" stroke="${C.grid}" stroke-width=".6" opacity=".6"/>` + txt(pad.l - 5, y + 3, fmt(v), 'end');
    }
    return s;
  }
  const msg = (W, H, m) => `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="${esc(m)}">${txt(W / 2, H / 2, m, 'middle', .6, 12)}</svg>`;

  function smileSVG(e, spot) {
    const W = 640, H = 300, pad = { l: 44, r: 14, t: 16, b: 32 };
    const dev = range >= 100 ? Infinity : range / 100;
    const X = k => xmode === 'money' ? Math.log(k / spot) * 100 : k;
    const keep = p => p.iv > 0 && Math.abs(p.k / spot - 1) <= dev;
    const S = stats(e, spot);
    const main = otm ? S.cv.filter(keep) : null;
    const calls = otm ? [] : e.pts.filter(p => keep(p) && p.side === 'C').sort((a, b) => a.k - b.k);
    const puts = otm ? [] : e.pts.filter(p => keep(p) && p.side === 'P').sort((a, b) => a.k - b.k);
    const cmpE = cmp && cmp !== e.tag ? data.exps.find(x => x.tag === cmp) : null;
    const cmpPts = cmpE ? stats(cmpE, spot).cv.filter(keep) : [];
    const all = [...(main || []), ...calls, ...puts, ...cmpPts];
    if (all.length < 3) return msg(W, H, `Too few quoted strikes for ${e.tag} (${all.length})`);
    const xs = all.map(p => X(p.k)), ivs = all.map(p => p.iv);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.max(0, Math.min(...ivs) - 2), y1 = Math.max(...ivs) + 2;
    const sx = lin(x0, x1, pad.l, W - pad.r), sy = lin(y0, y1, H - pad.b, pad.t);
    const pinSet = new Set(pins.map(p => p.instrument_name));
    const oiMax = Math.max(1, ...all.map(p => p.oi || 0));
    let s = frame(W, H, pad, sy, y0, y1, v => v.toFixed(0) + '%');
    for (let i = 0; i <= 5; i++) {
      const v = x0 + (x1 - x0) * i / 5;
      s += txt(sx(v), H - pad.b + 14, xmode === 'money' ? sgn(v, 0) + '%' : v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + 'k' : v.toFixed(0));
    }
    const sp = X(spot);
    if (sp >= x0 && sp <= x1) s += `<line x1="${sx(sp)}" x2="${sx(sp)}" y1="${pad.t}" y2="${H - pad.b}" stroke="${C.accent}" stroke-dasharray="4 3"/>` + txt(sx(sp), pad.t - 4, 'spot ' + fmtK(spot), 'middle', .8, 9);
    const line = (pts, col, dash) => pts.length > 1 ? `<polyline fill="none" stroke="${col}" stroke-width="${dash ? 1.4 : 1.8}" ${dash ? 'stroke-dasharray="5 4"' : ''} opacity="${dash ? .65 : .8}" points="${pts.map(p => sx(X(p.k)).toFixed(1) + ',' + sy(p.iv).toFixed(1)).join(' ')}"/>` : '';
    if (cmpPts.length) s += line(cmpPts, AMBER, true) + txt(W - pad.r, pad.t + 8, `- - ${cmpE.tag}`, 'end', .85, 10).replace(`fill="${C.text}"`, `fill="${AMBER}"`);
    const dots = (pts, colOf) => pts.map(p => {
      const r = 2.5 + 4.5 * Math.sqrt((p.oi || 0) / oiMax), pinned = pinSet.has(p.name);
      return `<circle data-pin="${esc(p.name)}" cx="${sx(X(p.k)).toFixed(1)}" cy="${sy(p.iv).toFixed(1)}" r="${r.toFixed(1)}" fill="${colOf(p)}" fill-opacity=".85" stroke="${pinned ? C.text : 'none'}" stroke-width="2" style="cursor:pointer"><title>${esc(p.name)}\nIV ${p.iv.toFixed(2)}%  OI ${fmtK(p.oi)}\n${pinned ? 'click to unpin' : 'click to pin'}</title></circle>`;
    }).join('');
    if (otm) s += line(main, C.accent) + dots(main, p => p.side === 'P' ? DN : UP);
    else s += line(calls, UP) + line(puts, DN) + dots(calls, () => UP) + dots(puts, () => DN);
    s += txt(10, H / 2, 'implied vol', 'middle', .45, 10).replace('<text ', `<text transform="rotate(-90 10 ${H / 2})" `);
    s += txt(W / 2, H - 3, xmode === 'money' ? 'log-moneyness' : 'strike', 'middle', .45);
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="Volatility smile ${esc(e.tag)}">${s}</svg>`;
  }

  function surfaceSVG(d) {
    const W = 640, rows = d.exps.slice(0, 14), cols = [];
    for (let m = 0.7; m < 1.301; m += 0.05) cols.push(+m.toFixed(2));
    const pad = { l: 96, r: 8, t: 22, b: 6 }, cw = (W - pad.l - pad.r) / cols.length, rh = 20, H = pad.t + rows.length * rh + pad.b;
    const grid = rows.map(e => cols.map(m => ivAt(stats(e, d.spot).cv, d.spot * m)));
    const flat = grid.flat().filter(v => v != null);
    if (flat.length < 4) return msg(W, 160, 'Not enough quoted strikes for a surface');
    const lo = Math.min(...flat), hi = Math.max(...flat);
    let s = cols.map((m, j) => txt(pad.l + (j + .5) * cw, 14, Math.round((m - 1) * 100) + '%', 'middle', m === 1 ? .95 : .5, 9)).join('');
    rows.forEach((e, i) => {
      const y = pad.t + i * rh;
      s += `<g data-exp="${esc(e.tag)}" style="cursor:pointer">` + txt(pad.l - 6, y + 14, `${e.tag} · ${e.dte < 10 ? e.dte.toFixed(1) : Math.round(e.dte)}d`, 'end', e.tag === sel ? 1 : .65, 10);
      cols.forEach((m, j) => {
        const v = grid[i][j];
        if (v == null) { s += `<rect x="${pad.l + j * cw}" y="${y}" width="${cw - 1}" height="${rh - 1}" fill="${C.grid}" opacity=".25"/>`; return; }
        const t = (v - lo) / (hi - lo || 1);
        s += `<rect x="${pad.l + j * cw}" y="${y}" width="${cw - 1}" height="${rh - 1}" rx="2" fill="${C.accent}" fill-opacity="${(.1 + .85 * t).toFixed(2)}"><title>${e.tag}  ${Math.round((m - 1) * 100)}% moneyness\nIV ${v.toFixed(1)}%</title></rect>` + (cw > 34 ? txt(pad.l + (j + .5) * cw, y + 14, v.toFixed(0), 'middle', t > .55 ? 1 : .6, 9).replace(`fill="${C.text}"`, `fill="${t > .55 ? '#fff' : C.text}"`) : '');
      });
      if (e.tag === sel) s += `<rect x="${pad.l - 1}" y="${y - 1}" width="${cols.length * cw + 1}" height="${rh}" fill="none" stroke="${C.text}" stroke-width="1.4" rx="3"/>`;
      s += '</g>';
    });
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="IV surface heatmap, expiry by moneyness">${s}</svg>`;
  }

  function skewSVG(d) {
    const W = 640, H = 300, pad = { l: 44, r: 14, t: 20, b: 32 };
    const rows = d.exps.map(e => ({ e, S: stats(e, d.spot) })).filter(r => r.S.rr != null);
    if (rows.length < 2) return msg(W, H, 'Skew needs at least two expiries with quoted wings');
    const vals = rows.flatMap(r => [r.S.rr, r.S.fly].filter(v => v != null));
    const y0 = Math.min(0, ...vals) - 1, y1 = Math.max(0, ...vals) + 1;
    const sx = i => pad.l + (W - pad.l - pad.r) * i / (rows.length - 1), sy = lin(y0, y1, H - pad.b, pad.t);
    let s = frame(W, H, pad, sy, y0, y1, v => sgn(v, 0)) + `<line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(0)}" y2="${sy(0)}" stroke="${C.text}" opacity=".5"/>`;
    const ser = (key, col) => {
      const pts = rows.map((r, i) => r.S[key] == null ? null : [sx(i), sy(r.S[key]), r]).filter(Boolean);
      return `<polyline fill="none" stroke="${col}" stroke-width="2" points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"/>` +
        pts.map(p => `<circle data-exp="${esc(p[2].e.tag)}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${p[2].e.tag === sel ? 6 : 4}" fill="${col}" style="cursor:pointer"><title>${p[2].e.tag}\n${key === 'rr' ? '90/110 risk reversal' : 'butterfly'} ${sgn(p[2].S[key], 2)} vol pts</title></circle>`).join('');
    };
    s += ser('rr', C.accent) + ser('fly', AMBER);
    const step = Math.ceil(rows.length / 8);
    rows.forEach((r, i) => { if (i % step === 0 || i === rows.length - 1) s += txt(sx(i), H - pad.b + 14, r.e.tag, 'middle', r.e.tag === sel ? 1 : .55, 9); });
    s += txt(pad.l + 4, pad.t - 6, '— 90/110 risk reversal (put IV minus call IV; + = downside bid)', 'start', .9, 10).replace(`fill="${C.text}"`, `fill="${C.accent}"`);
    s += txt(W - pad.r, pad.t - 6, '— butterfly', 'end', .9, 10).replace(`fill="${C.text}"`, `fill="${AMBER}"`);
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="Skew by expiry">${s}</svg>`;
  }

  function oiSVG(e, spot) {
    const W = 640, H = 300, pad = { l: 44, r: 14, t: 18, b: 32 };
    const dev = range >= 100 ? Infinity : range / 100, S = stats(e, spot);
    const by = new Map();
    e.pts.forEach(p => {
      if (Math.abs(p.k / spot - 1) > dev) return;
      const o = by.get(p.k) || { k: p.k, c: 0, p: 0 };
      o[p.side === 'C' ? 'c' : 'p'] += p.oi; by.set(p.k, o);
    });
    const ks = [...by.values()].sort((a, b) => a.k - b.k);
    if (!ks.length || !ks.some(o => o.c + o.p > 0)) return msg(W, H, `No open interest for ${e.tag}`);
    const mC = Math.max(1, ...ks.map(o => o.c)), mP = Math.max(1, ...ks.map(o => o.p));
    const mid = pad.t + (H - pad.t - pad.b) * mC / (mC + mP), bw = (W - pad.l - pad.r) / ks.length;
    const sc = (mid - pad.t) / mC, sp = (H - pad.b - mid) / mP;
    const xk = k => { // strike -> x by interpolating between bands
      let i = ks.findIndex(o => o.k >= k); if (i < 0) return W - pad.r; if (i === 0) return pad.l + bw / 2;
      const a = ks[i - 1], b = ks[i]; return pad.l + (i - 1 + (k - a.k) / (b.k - a.k)) * bw + bw / 2;
    };
    let s = `<line x1="${pad.l}" x2="${W - pad.r}" y1="${mid}" y2="${mid}" stroke="${C.text}" opacity=".5"/>`;
    s += txt(pad.l - 5, pad.t + 8, fmtK(mC), 'end') + txt(pad.l - 5, H - pad.b, fmtK(mP), 'end');
    ks.forEach((o, i) => {
      const x = pad.l + i * bw;
      s += `<rect x="${x + .5}" y="${mid - o.c * sc}" width="${Math.max(1, bw - 1)}" height="${o.c * sc}" fill="${UP}" opacity=".8"><title>${fmtK(o.k)}  calls ${fmtK(o.c)} / puts ${fmtK(o.p)}</title></rect>`;
      s += `<rect x="${x + .5}" y="${mid}" width="${Math.max(1, bw - 1)}" height="${o.p * sp}" fill="${DN}" opacity=".8"><title>${fmtK(o.k)}  calls ${fmtK(o.c)} / puts ${fmtK(o.p)}</title></rect>`;
    });
    const step = Math.ceil(ks.length / 9);
    ks.forEach((o, i) => { if (i % step === 0) s += txt(pad.l + (i + .5) * bw, H - pad.b + 14, o.k >= 1000 ? (o.k / 1000).toFixed(o.k % 1000 ? 1 : 0) + 'k' : o.k, 'middle', .55, 9); });
    const vline = (k, col, lab, dy) => k == null ? '' : `<line x1="${xk(k)}" x2="${xk(k)}" y1="${pad.t}" y2="${H - pad.b}" stroke="${col}" stroke-width="1.5" stroke-dasharray="4 3"/>` + txt(xk(k), pad.t - 5 + dy, lab, 'middle', .95, 9).replace(`fill="${C.text}"`, `fill="${col}"`);
    s += vline(spot, C.accent, 'spot', 0) + vline(S.pain, AMBER, 'max pain ' + fmtK(S.pain), 0);
    s += txt(W - pad.r, pad.t + 10, 'calls up / puts down (open interest, contracts)', 'end', .5, 9);
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="Open interest by strike with max pain">${s}</svg>`;
  }

  function termSVG(d) {
    const W = 320, H = 190, pad = { l: 36, r: 10, t: 12, b: 28 };
    const rows = d.exps.map(e => ({ e, a: stats(e, d.spot).atm })).filter(r => r.a != null);
    if (rows.length < 2) return msg(W, H, 'Term structure needs two expiries');
    const y0 = Math.max(0, Math.min(...rows.map(r => r.a)) - 3), y1 = Math.max(...rows.map(r => r.a)) + 3;
    const sx = i => pad.l + (W - pad.l - pad.r) * i / (rows.length - 1), sy = lin(y0, y1, H - pad.b, pad.t);
    let s = frame(W, H, pad, sy, y0, y1, v => v.toFixed(0), 3);
    s += `<polyline fill="none" stroke="${C.accent}" stroke-width="2" points="${rows.map((r, i) => sx(i).toFixed(1) + ',' + sy(r.a).toFixed(1)).join(' ')}"/>`;
    rows.forEach((r, i) => {
      const on = r.e.tag === sel, isC = r.e.tag === cmp;
      s += `<circle data-exp="${esc(r.e.tag)}" cx="${sx(i).toFixed(1)}" cy="${sy(r.a).toFixed(1)}" r="${on ? 6 : 4}" fill="${on ? C.accent : (dark ? '#fff' : '#333')}" stroke="${isC ? AMBER : 'none'}" stroke-width="2" style="cursor:pointer"><title>${r.e.tag} (${Math.round(r.e.dte)}d)\nATM IV ${r.a.toFixed(1)}%</title></circle>`;
    });
    const step = Math.ceil(rows.length / 5);
    rows.forEach((r, i) => { if (i % step === 0 || i === rows.length - 1) s += txt(sx(i), H - pad.b + 13, r.e.tag, 'middle', .5, 8); });
    const slope = rows[rows.length - 1].a - rows[0].a;
    s += txt(W - pad.r, pad.t + 8, slope >= 0 ? 'contango' : 'backwardation', 'end', .7, 9);
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="ATM IV term structure">${s}</svg>`;
  }

  function dvolSVG(d) {
    const W = 320, H = 70;
    if (d.dvol.length < 2) return `<div class="dx-note">DVOL history unavailable right now (the options chain above is unaffected).</div>`;
    const v = d.dvol.map(r => +r[4]), y0 = Math.min(...v), y1 = Math.max(...v);
    const sx = lin(0, v.length - 1, 4, W - 4), sy = lin(y0, y1, H - 14, 6);
    const pts = v.map((x, i) => sx(i).toFixed(1) + ',' + sy(x).toFixed(1)).join(' ');
    const ch = v[v.length - 1] - v[0];
    return `<svg viewBox="0 0 ${W} ${H}" class="dx-svg" role="img" aria-label="DVOL 24 hours"><polygon points="${pts} ${W - 4},${H - 14} 4,${H - 14}" fill="${C.accent}" opacity=".15"/><polyline fill="none" stroke="${C.accent}" stroke-width="1.8" points="${pts}"/>${txt(4, H - 2, 'DVOL 24h low ' + y0.toFixed(1), 'start', .55, 9)}${txt(W - 4, H - 2, 'high ' + y1.toFixed(1) + '  ' + sgn(ch, 1) + ' pts', 'end', .55, 9)}</svg>`;
  }

  /* ── page ── */
  const css = `<style>
    .dx{font-family:system-ui,sans-serif;font-size:12px;color:${C.text}}
    .dx button,.dx select{font:inherit;color:${C.text};background:transparent;border:1px solid ${C.grid};border-radius:5px;padding:3px 9px;cursor:pointer}
    .dx button.on{background:${C.accent};color:#fff;border-color:${C.accent};font-weight:600}
    .dx .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .dx .tile{background:${SOFT};border:1px solid ${C.grid};border-radius:7px;padding:5px 9px;flex:1 1 105px;min-width:0}
    .dx .tile b{display:block;font-size:16px;letter-spacing:.01em}.dx .tile i{display:block;font-style:normal;font-size:9.5px;opacity:.55;text-transform:uppercase;letter-spacing:.06em}
    .dx .panel{background:${SOFT};border:1px solid ${C.grid};border-radius:7px;padding:6px 8px}
    .dx-svg{width:100%;height:auto;display:block}.dx .sm{font-size:10px;opacity:.6}
    .dx .chip{display:inline-flex;gap:6px;align-items:center;border:1px solid ${C.grid};border-radius:5px;padding:3px 7px;background:${SOFT};cursor:pointer}
    .dx .x{opacity:.5;cursor:pointer;padding:0 2px}.dx-note{padding:14px 6px;opacity:.65;font-size:11px}
    .dx .warn{background:#b45309;color:#fff;border-radius:4px;padding:2px 8px;font-size:11px}
  </style>`;
  ctx.mount.style.cssText = `background:${C.background};color:${C.text};height:100%;overflow:auto;box-sizing:border-box;padding:8px 10px`;

  function draw() {
    if (!data) {
      ctx.mount.innerHTML = css + `<div class="dx"><div class="row" style="margin-bottom:6px">${['BTC', 'ETH'].map(c => `<button data-cur="${c}" class="${c === cur ? 'on' : ''}">${c}</button>`).join('')}</div>` +
        (failed ? `<div class="panel" style="padding:24px;text-align:center"><div style="font-size:13px;margin-bottom:6px">Deribit options data is not reachable right now.</div><div class="sm">${esc(failed)}</div><button data-act="refresh" style="margin-top:10px">Retry</button></div>` : `<div class="dx-note">Loading the ${cur} option chain…</div>`) + `</div>`;
      return;
    }
    const d = data;
    if (!d.exps.some(e => e.tag === sel)) sel = d.exps[0].tag;
    if (cmp && !d.exps.some(e => e.tag === cmp)) cmp = '';
    const e = d.exps.find(x => x.tag === sel), S = stats(e, d.spot);
    const dv = d.dvol.length ? +d.dvol[d.dvol.length - 1][4] : null;
    const dvCh = d.dvol.length > 1 ? dv - d.dvol[0][4] : null;
    const tile = (l, v, sub, col) => `<div class="tile"><i>${l}</i><b${col ? ` style="color:${col}"` : ''}>${v}</b><span class="sm">${sub || ''}</span></div>`;
    const pcPct = S.co + S.po ? S.po / (S.co + S.po) * 100 : 50;
    const tiles = [
      tile(d.c + ' index', '$' + d.spot.toLocaleString('en-US', { maximumFractionDigits: 0 }), d.down.index ? 'index feed down · chain price' : ''),
      tile('DVOL', dv == null ? 'n/a' : dv.toFixed(1), dvCh == null ? 'source unavailable' : sgn(dvCh) + ' pts 24h', dvCh == null ? null : dvCh >= 0 ? UP : DN),
      tile(e.tag + ' ATM IV', S.atm == null ? '—' : S.atm.toFixed(1) + '%', Math.round(e.dte) + ' days'),
      tile('1σ move', S.em == null ? '—' : '±' + (S.em * 100).toFixed(1) + '%', S.em == null ? '' : `$${fmtK(d.spot * (1 - S.em))} – $${fmtK(d.spot * (1 + S.em))}`),
      tile('90/110 skew', S.rr == null ? '—' : sgn(S.rr, 1), S.rr == null ? '' : S.rr > 0 ? 'puts richer' : 'calls richer', S.rr == null ? null : S.rr > 0 ? DN : UP),
      tile('Max pain', S.pain == null ? '—' : fmtK(S.pain), S.pain == null ? '' : sgn((S.pain / d.spot - 1) * 100, 1) + '% vs spot'),
      `<div class="tile"><i>Put / call OI</i><b>${S.pc == null ? '—' : S.pc.toFixed(2)}</b><div style="height:6px;border-radius:3px;background:${UP};overflow:hidden;margin-top:3px"><div style="width:${pcPct}%;height:100%;background:${DN}"></div></div></div>`,
    ].join('');
    const main = tab === 'smile' ? smileSVG(e, d.spot) : tab === 'surface' ? surfaceSVG(d) : tab === 'skew' ? skewSVG(d) : oiSVG(e, d.spot);
    const smileCtl = tab === 'smile' ? `<span class="sm">x</span><button data-xm="strike" class="${xmode === 'strike' ? 'on' : ''}">strike</button><button data-xm="money" class="${xmode === 'money' ? 'on' : ''}">moneyness</button><button data-otm="1" class="${otm ? 'on' : ''}" title="Show only out-of-the-money options (the clean smile)">OTM only</button><span class="sm">vs</span><select data-cmp><option value="">—</option>${d.exps.filter(x => x.tag !== sel).map(x => `<option ${x.tag === cmp ? 'selected' : ''}>${x.tag}</option>`).join('')}</select>` : '';
    const rangeCtl = tab === 'smile' || tab === 'oi' ? `<span class="sm">±</span>${[25, 50, 100].map(r => `<button data-rng="${r}" class="${r === range ? 'on' : ''}">${r === 100 ? 'all' : r + '%'}</button>`).join('')}` : '';
    const age = Math.round((Date.now() - fetchedAt) / 1000), stale = !!failed || age > REFRESH_MS / 1000 * 3;
    const pinHtml = pins.length ? `<div class="panel"><div class="sm" style="margin-bottom:4px">PINNED CONTRACTS  (click a smile dot to pin)</div><div class="row">${pins.map(p => {
      const live = d.exps.flatMap(x => x.pts).find(q => q.name === p.instrument_name), tag = String(p.instrument_name).split('-')[1];
      const dIv = live && p.iv ? live.iv - p.iv : null;
      return `<span class="chip" data-exp="${esc(tag)}"><b>${esc(p.instrument_name)}</b>${live ? `<span style="color:${C.accent}">IV ${live.iv.toFixed(1)}%</span><span class="sm">OI ${fmtK(live.oi)}</span>${dIv != null ? `<span style="color:${dIv >= 0 ? UP : DN}">${sgn(dIv)} since pin</span>` : ''}` : '<span class="sm">expired / not quoted</span>'}<span class="x" data-unpin="${esc(p.instrument_name)}" title="Unpin">×</span></span>`;
    }).join('')}</div></div>` : '';
    ctx.mount.innerHTML = css + `<div class="dx" style="display:flex;flex-direction:column;gap:7px">
      <div class="row"><b style="font-size:13px">Options · Deribit</b>${['BTC', 'ETH'].map(c => `<button data-cur="${c}" class="${c === cur ? 'on' : ''}">${c}</button>`).join('')}
        <span style="flex:1"></span>${failed ? `<span class="warn" title="${esc(failed)}">refresh failed · showing last data</span>` : ''}<span id="dx-age" class="sm" style="${stale ? 'color:' + DN + ';opacity:1' : ''}">${stale ? 'STALE · ' : 'live · '}${age < 90 ? age + 's' : Math.round(age / 60) + 'm'} ago${busy ? ' · …' : ''}</span><button data-act="refresh" title="Refresh now">↻</button></div>
      <div class="row">${tiles}</div>
      <div class="row">${d.exps.map(x => `<button data-exp="${x.tag}" class="${x.tag === sel ? 'on' : ''}" title="${Math.round(x.dte)}d">${x.tag}</button>`).join('')}</div>
      <div class="row">${TABS.map(t => `<button data-tab="${t[0]}" class="${t[0] === tab ? 'on' : ''}">${t[1]}</button>`).join('')}<span style="flex:1"></span>${smileCtl}${rangeCtl}</div>
      <div class="row" style="align-items:stretch"><div class="panel" style="flex:2 1 340px;min-width:0">${main}</div>
        <div style="flex:1 1 230px;min-width:0;display:flex;flex-direction:column;gap:7px"><div class="panel"><div class="sm">ATM IV TERM STRUCTURE  (click to pick expiry)</div>${termSVG(d)}</div><div class="panel">${dvolSVG(d)}</div></div></div>
      ${pinHtml}</div>`;
  }

  /* ── interaction (one delegated listener; state persists, selection is emitted) ── */
  function emit() {
    if (!data || !ctx.emit) return;
    const e = data.exps.find(x => x.tag === sel); if (!e) return;
    const S = stats(e, data.spot), key = [cur, sel].join('|');
    if (key === lastEmit) return;
    lastEmit = key;
    ctx.emit('selection', { venue: 'deribit', currency: cur, expiry: sel, spot: data.spot, atmIv: S.atm, dvol: data.dvol.length ? +data.dvol[data.dvol.length - 1][4] : null, maxPain: S.pain, putCallOi: S.pc, expectedMovePct: S.em == null ? null : S.em * 100 });
  }
  ctx.mount.addEventListener('click', ev => {
    const t = ev.target.closest && ev.target.closest('[data-cur],[data-tab],[data-exp],[data-pin],[data-unpin],[data-xm],[data-otm],[data-rng],[data-act]');
    if (!t) return;
    const D = t.dataset;
    if (D.unpin) pins = pins.filter(p => p.instrument_name !== D.unpin);
    else if (D.pin) {
      if (pins.some(p => p.instrument_name === D.pin)) pins = pins.filter(p => p.instrument_name !== D.pin);
      else { const q = data.exps.flatMap(x => x.pts).find(x => x.name === D.pin); if (q) pins = [...pins, { instrument_name: q.name, strike: q.k, iv: q.iv, oi: q.oi, delta: null }].slice(-12); }
    } else if (D.cur) { if (D.cur === cur) return; cur = D.cur; sel = null; cmp = ''; data = null; failed = null; lastEmit = ''; persist(); draw(); load(); return; }
    else if (D.tab) tab = D.tab;
    else if (D.exp) { sel = D.exp; if (cmp === sel) cmp = ''; }
    else if (D.xm) xmode = D.xm;
    else if (D.otm) otm = !otm;
    else if (D.rng) range = +D.rng;
    else if (D.act === 'refresh') { load(); return; }
    persist(); draw(); emit();
  });
  ctx.mount.addEventListener('change', ev => { if (ev.target.dataset && 'cmp' in ev.target.dataset) { cmp = ev.target.value; persist(); draw(); } });

  async function load() {
    if (busy) return;
    busy = true; const my = ++seq;
    try {
      const d = await fetchAll();
      if (my !== seq) return;
      data = d; fetchedAt = d.at; failed = null;
    } catch (err) {
      if (my !== seq) return;
      failed = String((err && err.message) || err).slice(0, 120);
    } finally { if (my === seq) busy = false; }
    draw(); emit();
  }
  const refreshTimer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  const ageTimer = setInterval(() => {
    const el = ctx.mount.querySelector('#dx-age'); if (!el || !fetchedAt) return;
    const a = Math.round((Date.now() - fetchedAt) / 1000), stale = !!failed || a > REFRESH_MS / 1000 * 3;
    el.textContent = (stale ? 'STALE · ' : 'live · ') + (a < 90 ? a + 's' : Math.round(a / 60) + 'm') + ' ago';
    el.style.color = stale ? DN : ''; el.style.opacity = stale ? 1 : '';
  }, 1000);
  ctx.onCleanup(() => { clearInterval(refreshTimer); clearInterval(ageTimer); seq++; });
  if (ctx.onResume) { const off = ctx.onResume(() => load()); if (typeof off === 'function') ctx.onCleanup(off); }

  draw();
  await load();
}
