export async function render(ctx) {
  let C = ctx.theme.colors, dark = ctx.theme.dark;
  const st = ctx.state || {};
  const WINDOWS = {
    '4h':  { interval: '15',  limit: 16, period: '15min', label: '4h' },
    '1d':  { interval: '60',  limit: 24, period: '1h',    label: '1d' },
    '7d':  { interval: '240', limit: 42, period: '4h',    label: '7d' },
    '30d': { interval: 'D',   limit: 30, period: '1d',    label: '30d' },
  };
  const REG = {
    lb: { label: 'Longs building',  hint: 'OI up, price up',     color: '#06b6d4' },
    sb: { label: 'Shorts building', hint: 'OI up, price down',   color: '#f59e0b' },
    sc: { label: 'Short covering',  hint: 'OI down, price up',   color: '#a78bfa' },
    lu: { label: 'Long unwind',     hint: 'OI down, price down', color: '#f472b6' },
  };
  const SOURCES = [['kline', 'Price'], ['oi', 'Open interest'], ['ls', 'Long/short'], ['fund', 'Funding'], ['tick', 'Tickers']];

  // persisted
  let symbol = st.symbol || 'BTCUSDT';
  let win = WINDOWS[st.window] ? st.window : '1d';
  let tab = st.tab === 'scan' ? 'scan' : 'chart';
  let refresh = [0, 30, 60, 120].includes(st.refresh) ? st.refresh : 60;
  let pins = Array.isArray(st.pins) ? st.pins.slice(0, 40) : [];
  let hidden = Array.isArray(st.hidden) ? st.hidden : [];
  let sort = st.sort && st.sort.key ? st.sort : { key: 'turn', dir: -1 };
  let scanMode = ['all', 'pins', 'hot'].includes(st.scanMode) ? st.scanMode : 'all';
  const save = p => { try { ctx.setState(p); } catch (e) {} };

  // data
  let D = { kl: [], oi: [], ls: [], fh: [] };
  let tickers = [];
  const src = {};
  SOURCES.forEach(([k]) => { src[k] = { ok: null, err: '', n: 0 }; });
  let lastOk = 0, loading = false, nextAt = 0, hoverT = null, L = null, rlMsg = '', q = '';
  let dead = false;

  // formatting
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmt = n => {
    if (n == null || isNaN(n)) return '-';
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(2);
  };
  const fmtPrice = n => {
    if (n == null || isNaN(n)) return '-';
    if (n >= 10000) return Math.round(n).toLocaleString('en-US');
    if (n >= 100) return n.toFixed(2);
    if (n >= 1) return n.toFixed(4);
    return n.toFixed(6);
  };
  const fmtFund = r => (r == null || isNaN(r)) ? '-' : (r >= 0 ? '+' : '') + (r * 100).toFixed(4) + '%';
  const fmtTime = ts => { const d = new Date(ts); return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }); };
  const ago = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 90 ? s + 's' : s < 5400 ? Math.round(s / 60) + 'm' : Math.round(s / 3600) + 'h'; };
  const upDn = v => v >= 0 ? (C.up || '#22c55e') : (C.down || '#ef4444');

  // http with backoff
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function bybit(path, params, attempt = 0) {
    const url = 'https://api.bybit.com' + path + '?' + new URLSearchParams(params).toString();
    const res = await ctx.data.http({ url, cacheSeconds: 20 });
    if ((res.status === 429 || res.data?.retCode === 10006) && attempt < 3) {
      const wait = 1500 * Math.pow(2, attempt);
      rlMsg = 'Rate limited, retrying in ' + (wait / 1000).toFixed(1) + 's'; paintStatus();
      await sleep(wait); rlMsg = ''; paintStatus();
      return bybit(path, params, attempt + 1);
    }
    if (res.status !== 200) throw new Error('HTTP ' + res.status);
    if (res.data?.retCode) throw new Error(res.data.retMsg || 'retCode ' + res.data.retCode);
    return res.data;
  }
  async function isolate(name, fn) {
    try { const n = await fn(); src[name] = { ok: n > 0 ? true : false, err: n > 0 ? '' : 'empty response', n }; }
    catch (e) { src[name] = { ok: false, err: String(e && e.message || e), n: 0 }; }
  }

  // shell
  const css = () => `
    .bo{font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;padding:8px;gap:6px;font-size:12px}
    .bo *{box-sizing:border-box}
    .bo button{font:inherit;cursor:pointer;color:${C.text};background:transparent;border:1px solid ${C.grid};border-radius:5px;padding:3px 9px}
    .bo button.on{background:${C.accent};color:#fff;border-color:${C.accent}}
    .bo input,.bo select{font:inherit;background:${dark ? '#1e2130' : '#f0f2f5'};color:${C.text};border:1px solid ${C.grid};border-radius:6px;padding:4px 8px}
    .bo-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex-shrink:0}
    .bo-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:10px;border:1px solid ${C.grid};font-size:10px;opacity:.9}
    .bo-chip i{width:6px;height:6px;border-radius:50%;display:inline-block}
    .bo-stat{display:flex;flex-direction:column;gap:1px}.bo-stat span:first-child{opacity:.5;font-size:10px}.bo-stat b{font-size:13px}
    .bo-dd{position:absolute;top:100%;left:0;z-index:20;width:190px;max-height:220px;overflow:auto;background:${dark ? '#1e2130' : '#fff'};border:1px solid ${C.grid};border-radius:6px;display:none}
    .bo-dd div{padding:5px 10px;cursor:pointer}.bo-dd div:hover{background:${dark ? '#2a2d3e' : '#f0f2f5'}}
    .bo table{border-collapse:collapse;width:100%}.bo th,.bo td{padding:4px 6px;text-align:right;white-space:nowrap}
    .bo th{position:sticky;top:0;background:${C.background};cursor:pointer;font-size:10px;opacity:.75;border-bottom:1px solid ${C.grid}}
    .bo th:first-child,.bo td:first-child,.bo th:nth-child(2),.bo td:nth-child(2){text-align:left}
    .bo tbody tr{cursor:pointer;border-bottom:1px solid ${C.grid}33}.bo tbody tr:hover{background:${C.accent}18}
    .bo-msg{display:flex;align-items:center;justify-content:center;height:100%;text-align:center;padding:16px;opacity:.75;font-size:13px;line-height:1.5}
  `;
  ctx.mount.innerHTML = `<style id="bo-css"></style><div class="bo">
    <div class="bo-row" id="hd">
      <div style="position:relative"><input id="sym" style="width:130px;font-weight:700" autocomplete="off" spellcheck="false"><div class="bo-dd" id="dd"></div></div>
      <button id="pin" title="Pin symbol" style="padding:3px 7px"></button>
      <span id="wins" class="bo-row" style="gap:4px"></span>
      <span id="stats" class="bo-row" style="gap:14px"></span>
    </div>
    <div class="bo-row" id="st"></div>
    <div class="bo-row" id="tabs" style="gap:4px"></div>
    <div id="chartTab" style="flex:1;min-height:0;display:flex;flex-direction:column;gap:4px">
      <div class="bo-row" id="regs" style="gap:5px"></div>
      <div id="ro" style="flex-shrink:0;min-height:16px;font-size:11px;opacity:.9"></div>
      <div id="chart" style="flex:1;min-height:180px;position:relative"></div>
    </div>
    <div id="scanTab" style="flex:1;min-height:0;display:none;flex-direction:column;gap:6px">
      <div class="bo-row" id="scanBar"></div>
      <div id="scan" style="flex:1;min-height:0;overflow:auto"></div>
    </div>
  </div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const styleEl = $('bo-css');
  const symIn = $('sym');
  symIn.value = symbol;

  // symbol search
  const symbols = () => tickers.map(t => t.sym);
  function paintDd() {
    const qq = symIn.value.trim().toUpperCase();
    const list = symbols().filter(s => s.includes(qq));
    list.sort((a, b) => (pins.includes(b) ? 1 : 0) - (pins.includes(a) ? 1 : 0));
    const dd = $('dd');
    dd.innerHTML = list.slice(0, 60).map(s => `<div data-s="${esc(s)}" style="font-weight:${s === symbol ? 700 : 400}">${pins.includes(s) ? '* ' : ''}${esc(s)}</div>`).join('');
    dd.style.display = list.length ? 'block' : 'none';
  }
  $('dd').addEventListener('mousedown', e => { const s = e.target.dataset && e.target.dataset.s; if (s) choose(s); });
  symIn.addEventListener('input', paintDd);
  symIn.addEventListener('focus', paintDd);
  symIn.addEventListener('blur', () => setTimeout(() => { $('dd').style.display = 'none'; }, 150));
  symIn.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const s = symIn.value.trim().toUpperCase();
    if (!tickers.length || symbols().includes(s)) choose(s);
  });
  function choose(s, silent) {
    if (!s) return;
    symbol = s; symIn.value = s; $('dd').style.display = 'none';
    save({ symbol }); if (!silent) ctx.emit('symbol', s);
    hoverT = null; loadData();
  }
  const offSym = ctx.on('symbol', s => { if (s && typeof s === 'string' && s.toUpperCase() !== symbol) choose(s.toUpperCase(), true); });
  ctx.onCleanup(offSym);

  $('pin').onclick = () => {
    pins = pins.includes(symbol) ? pins.filter(p => p !== symbol) : [symbol, ...pins].slice(0, 40);
    save({ pins }); paintHeader(); if (tab === 'scan') paintScan();
  };

  // header paint
  function paintHeader() {
    styleEl.textContent = css();
    $('pin').textContent = pins.includes(symbol) ? 'Pinned' : 'Pin';
    $('pin').className = pins.includes(symbol) ? 'on' : '';
    $('wins').innerHTML = Object.keys(WINDOWS).map(w => `<button data-w="${w}" class="${w === win ? 'on' : ''}">${w}</button>`).join('');
    $('tabs').innerHTML = [['chart', 'Chart'], ['scan', 'Scanner']].map(([k, l]) => `<button data-t="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('') +
      `<span style="flex:1"></span><span id="fresh" class="bo-chip"></span>` +
      `<select id="rf" title="Auto refresh">${[[0, 'Manual'], [30, '30s'], [60, '60s'], [120, '2m']].map(([v, l]) => `<option value="${v}" ${v === refresh ? 'selected' : ''}>${l === 'Manual' ? 'Refresh: off' : 'Every ' + l}</option>`).join('')}</select>` +
      `<button id="now">Refresh</button>`;
    $('chartTab').style.display = tab === 'chart' ? 'flex' : 'none';
    $('scanTab').style.display = tab === 'scan' ? 'flex' : 'none';
    paintFresh();
  }
  $('wins').addEventListener('click', e => { const w = e.target.dataset && e.target.dataset.w; if (!w || w === win) return; win = w; save({ window: w }); paintHeader(); loadData(); });
  $('tabs').addEventListener('click', e => {
    const t = e.target.dataset && e.target.dataset.t;
    if (t) { tab = t; save({ tab }); paintHeader(); tab === 'scan' ? paintScan() : drawChart(); }
    if (e.target.id === 'now') loadData();
  });
  $('tabs').addEventListener('change', e => { if (e.target.id === 'rf') { refresh = +e.target.value; save({ refresh }); nextAt = refresh ? Date.now() + refresh * 1000 : 0; paintFresh(); } });

  // source chips + freshness
  function paintStatus() {
    $('st').innerHTML = SOURCES.map(([k, l]) => {
      const s = src[k];
      const c = s.ok === null ? C.grid : s.ok ? (C.up || '#22c55e') : (C.down || '#ef4444');
      return `<span class="bo-chip" title="${esc(s.err || (s.ok ? s.n + ' rows' : 'pending'))}"><i style="background:${c}"></i>${l}${s.ok === false ? ': ' + esc(s.err.slice(0, 28)) : ''}</span>`;
    }).join('') + (rlMsg ? `<span class="bo-chip" style="border-color:#7c3aed;color:#a78bfa">${esc(rlMsg)}</span>` : '');
  }
  function paintFresh() {
    const f = $('fresh'); if (!f) return;
    if (!lastOk) { f.innerHTML = loading ? 'loading...' : 'no data yet'; return; }
    const age = Date.now() - lastOk, lim = (refresh || 60) * 1000;
    const c = age < lim * 1.6 ? (C.up || '#22c55e') : age < lim * 3.2 ? '#f59e0b' : (C.down || '#ef4444');
    const nxt = refresh && nextAt && !loading ? ' · next ' + Math.max(0, Math.round((nextAt - Date.now()) / 1000)) + 's' : '';
    f.innerHTML = `<i style="background:${c}"></i>${age > lim * 3.2 ? 'stale ' : 'updated '}${ago(age)} ago${nxt}`;
  }

  // analytics
  const nearIdx = (arr, t) => {
    if (!arr.length) return -1;
    let lo = 0, hi = arr.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].ts < t) lo = m + 1; else hi = m; }
    return lo > 0 && Math.abs(arr[lo - 1].ts - t) <= Math.abs(arr[lo].ts - t) ? lo - 1 : lo;
  };
  function regimes() {
    const out = [];
    if (!D.kl.length || D.oi.length < 2) return out;
    for (let i = 1; i < D.oi.length; i++) {
      const o0 = D.oi[i - 1], o1 = D.oi[i];
      const rel = (o1.oi - o0.oi) / (o0.oi || 1);
      if (Math.abs(rel) < 0.001) continue;
      const p0 = D.kl[nearIdx(D.kl, o0.ts)].close, p1 = D.kl[nearIdx(D.kl, o1.ts)].close;
      if (p1 === p0) continue;
      const k = rel > 0 ? (p1 > p0 ? 'lb' : 'sb') : (p1 > p0 ? 'sc' : 'lu');
      out.push({ ts: o1.ts, price: p1, k });
    }
    return out;
  }

  function paintStats() {
    const t = tickers.find(x => x.sym === symbol);
    const parts = [];
    if (t) {
      parts.push(['Last', fmtPrice(t.price), '']);
      parts.push(['24h', (t.chg >= 0 ? '+' : '') + (t.chg * 100).toFixed(2) + '%', upDn(t.chg)]);
      parts.push(['Funding', fmtFund(t.fr), upDn(t.fr || 0)]);
      parts.push(['24h turnover', '$' + fmt(t.turn), '']);
      parts.push(['OI value', '$' + fmt(t.oiVal), '']);
      if (t.next) { const m = Math.max(0, Math.round((t.next - Date.now()) / 60000)); parts.push(['Next funding', Math.floor(m / 60) + 'h ' + (m % 60) + 'm', '']); }
    }
    if (D.oi.length > 1 && D.oi[0].oi) {
      const d = (D.oi[D.oi.length - 1].oi - D.oi[0].oi) / D.oi[0].oi * 100;
      parts.push(['OI change ' + win, (d >= 0 ? '+' : '') + d.toFixed(2) + '%', upDn(d)]);
    }
    $('stats').innerHTML = parts.map(([l, v, c]) => `<span class="bo-stat"><span>${l}</span><b style="${c ? 'color:' + c : ''}">${esc(v)}</b></span>`).join('');
  }

  // chart
  function drawChart() {
    const box = $('chart');
    const have = D.kl.length || D.oi.length || D.ls.length;
    if (!have) {
      const errs = SOURCES.filter(([k]) => src[k].ok === false && k !== 'tick').map(([k, l]) => l + ': ' + src[k].err);
      box.innerHTML = `<div class="bo-msg">${loading ? 'Loading ' + esc(symbol) + '...' : errs.length ? 'No data for ' + esc(symbol) + '<br><small>' + esc(errs.join(' · ')) + '</small>' : 'No data for ' + esc(symbol)}</div>`;
      $('regs').innerHTML = ''; $('ro').textContent = ''; L = null; return;
    }
    const W = Math.max(320, box.clientWidth || 640), H = Math.max(240, box.clientHeight || 380);
    const padL = 58, padR = 10, cw = W - padL - padR;
    const all = [...D.kl, ...D.oi, ...D.ls];
    const t0 = Math.min(...all.map(x => x.ts)), t1 = Math.max(...all.map(x => x.ts));
    const X = t => padL + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * cw;
    const rg = regimes();
    const shown = rg.filter(r => !hidden.includes(r.k));
    const panels = [['price', 0.4], ['oi', 0.26], ['ls', 0.17], ['fund', 0.17]];
    let y0 = 4; const geo = {};
    panels.forEach(([id, f]) => { const h = Math.floor((H - 28) * f); geo[id] = { y: y0 + 14, h: h - 22, top: y0 }; y0 += h; });
    L = { padL, cw, t0, t1, W, H };
    const txt = (x, y, s, a = 'end', o = 0.55, w = 400) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="10" font-weight="${w}" fill="${C.text}" opacity="${o}">${s}</text>`;
    const grid = (g, lo, hi, n, f) => { let s = ''; for (let i = 0; i <= n; i++) { const v = lo + (hi - lo) * i / n, y = g.y + g.h - (g.h * i / n); s += `<line x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}" stroke="${C.grid}" stroke-opacity=".35"/>` + txt(padL - 4, y + 3, f(v)); } return s; };
    const noData = (g, label, key) => `<text x="${padL + cw / 2}" y="${g.y + g.h / 2}" text-anchor="middle" font-size="11" fill="${C.text}" opacity=".45">${label}${src[key].err ? ' unavailable: ' + esc(src[key].err.slice(0, 40)) : ''}</text>`;
    let s = `<svg id="svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="display:block;touch-action:none">`;

    // price
    let g = geo.price; s += txt(padL + 4, g.top + 10, 'PRICE', 'start', 0.4, 700);
    if (D.kl.length) {
      let lo = Math.min(...D.kl.map(k => k.low)), hi = Math.max(...D.kl.map(k => k.high)); const pd = (hi - lo) * 0.05 || 1; lo -= pd; hi += pd;
      const Y = v => g.y + g.h - (v - lo) / (hi - lo) * g.h;
      s += grid(g, lo, hi, 4, fmtPrice);
      const line = D.kl.map((k, i) => (i ? 'L' : 'M') + X(k.ts).toFixed(1) + ' ' + Y(k.close).toFixed(1)).join('');
      s += `<defs><linearGradient id="gp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.accent}" stop-opacity=".35"/><stop offset="1" stop-color="${C.accent}" stop-opacity="0"/></linearGradient></defs>`;
      s += `<path d="${line}L${X(D.kl[D.kl.length - 1].ts)} ${g.y + g.h}L${X(D.kl[0].ts)} ${g.y + g.h}Z" fill="url(#gp)"/><path d="${line}" fill="none" stroke="${C.accent}" stroke-width="1.6"/>`;
      shown.forEach(r => { const x = X(r.ts), y = Y(r.price), up = r.k === 'lb' || r.k === 'sc'; s += `<path d="M${x} ${up ? y + 6 : y - 6}l-4.5 ${up ? 8 : -8}h9z" fill="${REG[r.k].color}" opacity=".9"/>`; });
    } else s += noData(g, 'Price', 'kline');

    // oi
    g = geo.oi; s += txt(padL + 4, g.top + 10, 'OPEN INTEREST', 'start', 0.4, 700);
    if (D.oi.length) {
      let lo = Math.min(...D.oi.map(o => o.oi)), hi = Math.max(...D.oi.map(o => o.oi)); const pd = (hi - lo) * 0.1 || hi * 0.01 || 1; lo -= pd; hi += pd;
      const Y = v => g.y + g.h - (v - lo) / (hi - lo) * g.h;
      s += grid(g, lo, hi, 2, fmt);
      shown.forEach(r => { const bw = Math.max(3, cw / D.oi.length - 2); s += `<rect x="${X(r.ts) - bw / 2}" y="${g.y}" width="${bw}" height="${g.h}" fill="${REG[r.k].color}" opacity=".16"/>`; });
      const line = D.oi.map((o, i) => (i ? 'L' : 'M') + X(o.ts).toFixed(1) + ' ' + Y(o.oi).toFixed(1)).join('');
      s += `<path d="${line}L${X(D.oi[D.oi.length - 1].ts)} ${g.y + g.h}L${X(D.oi[0].ts)} ${g.y + g.h}Z" fill="#8b5cf6" opacity=".18"/><path d="${line}" fill="none" stroke="#8b5cf6" stroke-width="1.6"/>`;
      shown.forEach(r => { const o = D.oi[nearIdx(D.oi, r.ts)]; s += `<circle cx="${X(r.ts)}" cy="${Y(o.oi)}" r="3.5" fill="none" stroke="${REG[r.k].color}" stroke-width="1.8"/>`; });
    } else s += noData(g, 'Open interest', 'oi');

    // long/short
    g = geo.ls; s += txt(padL + 4, g.top + 10, 'LONG / SHORT ACCOUNTS', 'start', 0.4, 700);
    if (D.ls.length) {
      const bw = Math.max(2, cw / D.ls.length - 2);
      D.ls.forEach(d => { const x = X(d.ts) - bw / 2, lh = g.h * d.buy; s += `<rect x="${x}" y="${g.y + g.h - lh}" width="${bw}" height="${lh}" fill="${C.up || '#22c55e'}" opacity=".55"/><rect x="${x}" y="${g.y}" width="${bw}" height="${g.h - lh}" fill="${C.down || '#ef4444'}" opacity=".45"/>`; });
      s += `<line x1="${padL}" x2="${W - padR}" y1="${g.y + g.h / 2}" y2="${g.y + g.h / 2}" stroke="${C.text}" stroke-opacity=".5" stroke-dasharray="3 3"/>` + txt(padL - 4, g.y + g.h / 2 + 3, '50%') + txt(padL - 4, g.y + 8, '100%') + txt(padL - 4, g.y + g.h, '0%');
      const last = D.ls[D.ls.length - 1]; s += txt(W - padR - 2, g.top + 10, `L ${(last.buy * 100).toFixed(1)}% / S ${((1 - last.buy) * 100).toFixed(1)}%`, 'end', 0.8, 700);
    } else s += noData(g, 'Long/short ratio', 'ls');

    // funding
    g = geo.fund; s += txt(padL + 4, g.top + 10, 'FUNDING SETTLEMENTS', 'start', 0.4, 700);
    const fh = D.fh.filter(f => f.ts >= t0 - 8 * 3600e3 && f.ts <= t1 + 8 * 3600e3);
    if (fh.length) {
      const m = Math.max(...fh.map(f => Math.abs(f.rate)), 1e-6), mid = g.y + g.h / 2;
      s += `<line x1="${padL}" x2="${W - padR}" y1="${mid}" y2="${mid}" stroke="${C.grid}"/>` + txt(padL - 4, g.y + 8, fmtFund(m)) + txt(padL - 4, g.y + g.h, fmtFund(-m));
      fh.forEach(f => { const x = Math.max(padL, Math.min(W - padR - 3, X(f.ts))), h = Math.abs(f.rate) / m * (g.h / 2); s += `<rect x="${x - 3}" y="${f.rate >= 0 ? mid - h : mid}" width="6" height="${Math.max(1, h)}" fill="${upDn(f.rate)}" opacity=".8"/>`; });
    } else s += noData(g, 'Funding in this window', 'fund');

    // time axis
    for (let i = 0; i <= 4; i++) { const t = t0 + (t1 - t0) * i / 4; s += txt(padL + cw * i / 4, H - 2, fmtTime(t).replace(/ /, win === '30d' || win === '7d' ? ' ' : ' '), i === 0 ? 'start' : i === 4 ? 'end' : 'middle', 0.5); }
    s += `<g id="xh"></g></svg>`;
    box.innerHTML = s;

    // regime chips
    const cnt = {}; rg.forEach(r => { cnt[r.k] = (cnt[r.k] || 0) + 1; });
    $('regs').innerHTML = Object.entries(REG).map(([k, r]) => `<button data-r="${k}" title="${r.hint}" style="border-color:${r.color};${hidden.includes(k) ? 'opacity:.4' : 'background:' + r.color + '22'}">${r.label} ${cnt[k] || 0}</button>`).join('') +
      (D.oi.length ? '' : '<span style="opacity:.6">no OI history: regimes need open interest</span>');
    paintReadout();
  }
  $('regs').addEventListener('click', e => { const k = e.target.dataset && e.target.dataset.r; if (!k) return; hidden = hidden.includes(k) ? hidden.filter(h => h !== k) : [...hidden, k]; save({ hidden }); drawChart(); });

  function paintReadout() {
    const ro = $('ro'); if (!L) return;
    const t = hoverT == null ? L.t1 : hoverT;
    const k = D.kl[nearIdx(D.kl, t)], o = D.oi[nearIdx(D.oi, t)], l = D.ls[nearIdx(D.ls, t)];
    let f = null; D.fh.forEach(x => { if (x.ts <= t + 1 && (!f || x.ts > f.ts)) f = x; });
    ro.innerHTML = [`<b>${fmtTime(k ? k.ts : t)}${hoverT == null ? ' (latest)' : ''}</b>`,
      k ? `Price <b style="color:${C.accent}">${fmtPrice(k.close)}</b>` : '', o ? `OI <b style="color:#8b5cf6">${fmt(o.oi)}</b>` : '',
      l ? `Long <b style="color:${C.up || '#22c55e'}">${(l.buy * 100).toFixed(1)}%</b>` : '', f ? `Funding <b style="color:${upDn(f.rate)}">${fmtFund(f.rate)}</b>` : ''].filter(Boolean).join(' &nbsp;·&nbsp; ');
    const xh = ctx.mount.querySelector('#xh');
    if (xh && hoverT != null) { const x = L.padL + (L.t1 === L.t0 ? 0.5 : (hoverT - L.t0) / (L.t1 - L.t0)) * L.cw; xh.innerHTML = `<line x1="${x}" x2="${x}" y1="0" y2="${L.H}" stroke="${C.text}" stroke-opacity=".45" stroke-dasharray="3 3"/>`; } else if (xh) xh.innerHTML = '';
  }
  $('chart').addEventListener('mousemove', e => {
    if (!L) return; const r = $('chart').getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left - L.padL) / L.cw));
    hoverT = L.t0 + f * (L.t1 - L.t0); paintReadout();
  });
  $('chart').addEventListener('mouseleave', () => { hoverT = null; paintReadout(); });

  // scanner
  const COLS = [['sym', 'Symbol'], ['price', 'Last'], ['chg', '24h'], ['fr', 'Funding'], ['oiVal', 'OI value'], ['turn', 'Turnover']];
  function paintScan() {
    const box = $('scan'), bar = $('scanBar');
    bar.innerHTML = `<input id="sq" placeholder="Filter symbols" value="${esc(q)}" style="width:150px">` +
      [['all', 'All'], ['pins', 'Pinned ' + pins.length], ['hot', 'Hot funding']].map(([k, l]) => `<button data-m="${k}" class="${scanMode === k ? 'on' : ''}">${l}</button>`).join('') +
      `<span style="opacity:.55;font-size:10px">${tickers.length} USDT perpetuals · click a row to open it</span>`;
    if (!tickers.length) { box.innerHTML = `<div class="bo-msg">${src.tick.ok === false ? 'Scanner unavailable: ' + esc(src.tick.err) : 'Loading tickers...'}</div>`; return; }
    let rows = tickers.filter(t => t.sym.includes(q.toUpperCase()));
    if (scanMode === 'pins') rows = rows.filter(t => pins.includes(t.sym));
    if (scanMode === 'hot') rows = rows.filter(t => Math.abs(t.fr || 0) >= 0.0003);
    const k = sort.key;
    rows.sort((a, b) => (k === 'sym' ? a.sym.localeCompare(b.sym) : (a[k] || 0) - (b[k] || 0)) * sort.dir);
    const mxOi = Math.max(...tickers.map(t => t.oiVal || 0), 1);
    box.innerHTML = rows.length ? `<table><thead><tr><th></th>${COLS.map(([c, l]) => `<th data-k="${c}">${l}${sort.key === c ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead><tbody>` +
      rows.slice(0, 80).map(t => {
        const fa = Math.min(1, Math.abs(t.fr || 0) / 0.0008) * 0.45, fc = (t.fr || 0) >= 0 ? (C.up || '#22c55e') : (C.down || '#ef4444');
        return `<tr data-s="${esc(t.sym)}"><td data-p="${esc(t.sym)}" style="text-align:center;opacity:${pins.includes(t.sym) ? 1 : .35}">${pins.includes(t.sym) ? '★' : '☆'}</td><td style="font-weight:${t.sym === symbol ? 800 : 600}">${esc(t.sym)}</td><td>${fmtPrice(t.price)}</td><td style="color:${upDn(t.chg)}">${(t.chg >= 0 ? '+' : '') + (t.chg * 100).toFixed(2)}%</td><td style="background:${fc}${Math.round(fa * 255).toString(16).padStart(2, '0')}">${fmtFund(t.fr)}</td><td style="background:linear-gradient(90deg,#8b5cf655 ${(t.oiVal / mxOi * 100).toFixed(0)}%,transparent 0)">$${fmt(t.oiVal)}</td><td>$${fmt(t.turn)}</td></tr>`;
      }).join('') + '</tbody></table>' : `<div class="bo-msg">${scanMode === 'pins' ? 'Nothing pinned yet. Use the star on a row, or Pin in the header.' : 'No symbols match.'}</div>`;
    const sqi = $('sq'); if (document.activeElement === sqi) { /* keep focus */ }
  }
  $('scanBar').addEventListener('input', e => { if (e.target.id === 'sq') { q = e.target.value; paintScanRows(); } });
  function paintScanRows() { const v = q, had = ctx.mount.querySelector('#sq'); const pos = had ? had.selectionStart : 0; paintScan(); const n = $('sq'); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) {} } q = v; }
  $('scanBar').addEventListener('click', e => { const m = e.target.dataset && e.target.dataset.m; if (m) { scanMode = m; save({ scanMode }); paintScan(); } });
  $('scan').addEventListener('click', e => {
    const th = e.target.closest ? e.target.closest('th') : null;
    if (th && th.dataset.k) { sort = { key: th.dataset.k, dir: sort.key === th.dataset.k ? -sort.dir : -1 }; save({ sort }); return paintScan(); }
    const p = e.target.dataset && e.target.dataset.p;
    if (p) { pins = pins.includes(p) ? pins.filter(x => x !== p) : [p, ...pins].slice(0, 40); save({ pins }); paintHeader(); return paintScan(); }
    const tr = e.target.closest ? e.target.closest('tr') : null;
    if (tr && tr.dataset.s) { tab = 'chart'; save({ tab }); paintHeader(); choose(tr.dataset.s); }
  });

  // loading
  async function loadTickers() {
    await isolate('tick', async () => {
      const d = await bybit('/v5/market/tickers', { category: 'linear' });
      tickers = (d.result?.list || []).filter(t => /USDT$/.test(t.symbol) && !t.symbol.includes('-')).map(t => ({
        sym: t.symbol, price: +t.lastPrice, chg: +t.price24hPcnt, fr: t.fundingRate === '' ? null : +t.fundingRate,
        oiVal: +t.openInterestValue, turn: +t.turnover24h, next: +t.nextFundingTime || 0,
      })).filter(t => isFinite(t.price));
      return tickers.length;
    });
  }
  async function loadData() {
    if (loading || dead) return;
    loading = true; paintFresh();
    const w = WINDOWS[win], sym = symbol, mine = () => sym === symbol;
    const next = { kl: [], oi: [], ls: [], fh: [] };
    await Promise.all([
      loadTickers(),
      isolate('kline', async () => {
        const d = await bybit('/v5/market/kline', { category: 'linear', symbol: sym, interval: w.interval, limit: w.limit });
        next.kl = (d.result?.list || []).reverse().map(r => ({ ts: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], vol: +r[5] })).filter(k => isFinite(k.close));
        return next.kl.length;
      }),
      isolate('oi', async () => {
        const d = await bybit('/v5/market/open-interest', { category: 'linear', symbol: sym, intervalTime: w.period, limit: w.limit });
        next.oi = (d.result?.list || []).reverse().map(r => ({ ts: +r.timestamp, oi: +r.openInterest })).filter(o => isFinite(o.oi));
        return next.oi.length;
      }),
      isolate('ls', async () => {
        const d = await bybit('/v5/market/account-ratio', { category: 'linear', symbol: sym, period: w.period, limit: w.limit });
        next.ls = (d.result?.list || []).reverse().map(r => ({ ts: +r.timestamp, buy: +r.buyRatio })).filter(l => isFinite(l.buy));
        return next.ls.length;
      }),
      isolate('fund', async () => {
        const d = await bybit('/v5/market/funding/history', { category: 'linear', symbol: sym, limit: 200 });
        next.fh = (d.result?.list || []).reverse().map(r => ({ ts: +r.fundingRateTimestamp, rate: +r.fundingRate })).filter(f => isFinite(f.rate));
        return next.fh.length;
      }),
    ]);
    loading = false;
    if (dead || !mine()) { if (!dead) loadData(); return; }
    D = next;
    if (SOURCES.some(([k]) => src[k].ok)) lastOk = Date.now();
    nextAt = refresh ? Date.now() + refresh * 1000 : 0;
    paintStatus(); paintStats(); paintFresh(); drawChart(); if (tab === 'scan') paintScan();
    if (D.oi.length > 1 && D.oi[0].oi) {
      const t = tickers.find(x => x.sym === sym);
      try { ctx.emit('oi', { symbol: sym, window: win, oiChangePct: (D.oi[D.oi.length - 1].oi - D.oi[0].oi) / D.oi[0].oi * 100, funding: t ? t.fr : null }); } catch (e) {}
    }
  }

  // lifecycle
  const tick = setInterval(() => { paintFresh(); if (refresh && nextAt && Date.now() >= nextAt && !loading) loadData(); }, 1000);
  ctx.onCleanup(() => { dead = true; clearInterval(tick); });
  ctx.onCleanup(ctx.onResume(() => loadData()));
  ctx.onCleanup(ctx.onThemeChange(() => { C = ctx.theme.colors; dark = ctx.theme.dark; paintHeader(); paintStatus(); drawChart(); if (tab === 'scan') paintScan(); }));
  let roT = 0;
  const ro = new ResizeObserver(() => { clearTimeout(roT); roT = setTimeout(() => { if (tab === 'chart') drawChart(); }, 80); });
  ro.observe(ctx.mount); ctx.onCleanup(() => { ro.disconnect(); clearTimeout(roT); });

  paintHeader(); paintStatus(); paintStats(); drawChart();
  await loadData();
}
