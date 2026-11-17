export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TABS = [
    { id: 'events', label: 'Events', icon: '⚡' },
    { id: 'births', label: 'Births', icon: '🐣' },
    { id: 'deaths', label: 'Deaths', icon: '🕯️' },
    { id: 'holidays', label: 'Holidays', icon: '🎉' },
    { id: 'favs', label: 'Saved', icon: '★' },
  ];
  const COLOR = { events: colors.accent, births: '#2fa36b', deaths: '#d9534f', holidays: '#e0a21b' };
  const sub = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';
  const line = dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.14)';

  // persisted prefs
  let tab = TABS.some(t => t.id === ctx.state.tab) ? ctx.state.tab : 'events';
  let date = /^\d\d-\d\d$/.test(ctx.state.date || '') ? ctx.state.date : `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  let favs = Array.isArray(ctx.state.favs) ? ctx.state.favs.slice(0, 200) : [];
  let born = Number(ctx.state.born) || 0;
  let data = null;      // { events, births, deaths, holidays } for `date`
  let sel = null;       // selected item
  let loadId = 0;

  const style = document.createElement('style');
  style.textContent = `
  .otd{box-sizing:border-box;display:flex;flex-direction:column;height:100%;font-family:system-ui,sans-serif;color:${colors.text};background:${colors.background};overflow:hidden;font-size:13px}
  .otd *{box-sizing:border-box}
  .otd button,.otd input{font:inherit;color:inherit}
  .otd .bar{display:flex;align-items:center;gap:6px;padding:10px 12px 6px;flex-wrap:wrap}
  .otd .ttl{font-weight:700;font-size:15px;margin-right:auto}
  .otd .btn{background:${sub};border:1px solid ${line};border-radius:6px;padding:4px 8px;cursor:pointer}
  .otd .btn:hover{border-color:${colors.accent}}
  .otd input{background:${sub};border:1px solid ${line};border-radius:6px;padding:4px 6px}
  .otd input.yr{width:78px}
  .otd .tabs{display:flex;gap:4px;padding:0 12px 6px}
  .otd .tab{flex:1;border:0;border-radius:6px;padding:6px 2px;background:${sub};cursor:pointer;opacity:.65;font-weight:600;font-size:12px}
  .otd .tab.on{background:${colors.accent};color:#fff;opacity:1}
  .otd .chart{padding:0 12px;flex-shrink:0}
  .otd svg{width:100%;height:92px;display:block;touch-action:manipulation}
  .otd .dot{cursor:pointer;transition:r .1s}
  .otd .detail{margin:6px 12px;padding:8px;border:1px solid ${line};border-radius:8px;display:flex;gap:10px;min-height:76px;flex-shrink:0}
  .otd .detail .txt{min-width:0;flex:1}
  .otd .list{flex:1;overflow-y:auto;padding:0 12px 10px;scrollbar-width:thin}
  .otd .row{display:flex;gap:10px;padding:8px 6px;border-bottom:1px solid ${sub};cursor:pointer;border-radius:6px;align-items:flex-start}
  .otd .row:hover,.otd .row.sel{background:${sub}}
  .otd .row.me{outline:2px solid #e0a21b}
  .otd .y{min-width:48px;font-weight:800;color:${colors.accent};font-size:12px}
  .otd .t{flex:1;line-height:1.4}
  .otd .th{width:56px;height:56px;border-radius:8px;background:${sub};display:flex;align-items:center;justify-content:center;font-size:24px;overflow:hidden;flex-shrink:0}
  .otd .th img{width:100%;height:100%;object-fit:cover}
  .otd .star{border:0;background:none;cursor:pointer;font-size:18px;color:${colors.text};opacity:.5}
  .otd .star.on{color:#e0a21b;opacity:1}
  .otd a{color:${colors.accent};font-size:11px;margin-right:8px}
  .otd .msg{padding:28px;text-align:center;opacity:.65}
  .otd .badge{font-size:11px;color:#e0a21b;font-weight:700}`;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'otd';
  root.innerHTML = `
    <div class="bar"><span class="ttl">📅 On This Day</span>
      <button class="btn" data-a="prev" title="Previous day" aria-label="Previous day">◀</button>
      <input type="date" id="dt" aria-label="Date">
      <button class="btn" data-a="next" title="Next day" aria-label="Next day">▶</button>
      <button class="btn" data-a="rand" title="Random day">🎲</button>
      <button class="btn" data-a="today" title="Today">Today</button>
      <input class="yr" id="by" type="number" placeholder="Born in…" min="1" max="${now.getFullYear()}" title="Highlight the year you were born">
    </div>
    <div class="tabs"></div>
    <div class="chart"></div>
    <div class="detail"></div>
    <div class="list"></div>`;
  ctx.mount.appendChild(root);
  const $ = s => root.querySelector(s);
  const tabsEl = $('.tabs'), chart = $('.chart'), detail = $('.detail'), list = $('.list'), dt = $('#dt'), by = $('#by');
  by.value = born || '';
  const save = p => ctx.setState(p);
  const isFav = it => favs.some(f => f.y === it.year && f.t === it.text);
  const dateLabel = () => new Date(2000, +date.slice(0, 2) - 1, +date.slice(3)).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
  const thumbOf = it => { for (const p of it.pages || []) if (p.thumbnail?.source) return p.thumbnail.source; return null; };
  const kindOf = it => it._k || tab;

  function itemsForTab() {
    if (tab === 'favs') return favs.map(f => ({ year: f.y, text: f.t, pages: f.p || [], _k: f.k || 'events' }));
    if (!data) return [];
    return (data[tab] || []).slice().sort((a, b) => (a.year ?? -9999) - (b.year ?? -9999)).map(i => ({ ...i, _k: tab }));
  }

  function thumbEl(it) {
    const el = document.createElement('div');
    el.className = 'th';
    const fb = () => { el.textContent = (TABS.find(t => t.id === kindOf(it)) || TABS[0]).icon; };
    const src = thumbOf(it);
    if (!src) { fb(); return el; }
    const img = document.createElement('img');
    img.alt = '';
    img.onerror = () => { img.remove(); fb(); };
    img.src = ctx.image ? ctx.image(src) : src;
    el.appendChild(img);
    return el;
  }

  function toggleFav(it) {
    if (isFav(it)) favs = favs.filter(f => !(f.y === it.year && f.t === it.text));
    else favs = [{ y: it.year, t: it.text, k: kindOf(it), p: (it.pages || []).slice(0, 3).map(p => ({ title: p.title, content_urls: { desktop: { page: p.content_urls?.desktop?.page } }, thumbnail: p.thumbnail })) }, ...favs].slice(0, 200);
    save({ favs });
    drawAll();
  }

  function drawChart(items) {
    const pts = items.filter(i => i.year != null);
    if (!pts.length || tab === 'favs') { chart.innerHTML = ''; chart.style.display = 'none'; return; }
    chart.style.display = '';
    const W = 600, H = 92, L = 24, R = 12;
    const ys = pts.map(p => p.year);
    let lo = Math.min(...ys), hi = Math.max(...ys, born || -1e9);
    if (born && born < lo) lo = born;
    if (hi === lo) hi = lo + 1;
    const x = y => L + (y - lo) / (hi - lo) * (W - L - R);
    const ticks = [];
    const step = [10, 25, 50, 100, 250, 500, 1000].find(s => (hi - lo) / s <= 8) || 1000;
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) ticks.push(t);
    // deterministic jitter so same-era dots don't stack
    const dots = pts.map((p, i) => {
      const cy = 18 + ((i * 37 + (p.year % 7) * 11) % 48);
      return `<circle class="dot" data-i="${items.indexOf(p)}" cx="${x(p.year).toFixed(1)}" cy="${cy}" r="${p === sel ? 7 : 4.5}" fill="${COLOR[kindOf(p)] || colors.accent}" fill-opacity="${p === sel ? 1 : .7}" stroke="${p === sel ? colors.text : 'none'}"><title>${esc(p.year)}</title></circle>`;
    }).join('');
    chart.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Timeline of ${pts.length} entries">
      <line x1="${L}" x2="${W - R}" y1="78" y2="78" stroke="${line}"/>
      ${ticks.map(t => `<g><line x1="${x(t)}" x2="${x(t)}" y1="74" y2="82" stroke="${line}"/><text x="${x(t)}" y="91" font-size="10" text-anchor="middle" fill="${colors.text}" opacity=".6">${t}</text></g>`).join('')}
      ${born ? `<line x1="${x(born)}" x2="${x(born)}" y1="4" y2="78" stroke="#e0a21b" stroke-dasharray="3 3"/><text x="${x(born)}" y="11" font-size="10" text-anchor="middle" fill="#e0a21b">🎂 ${born}</text>` : ''}
      ${dots}</svg>`;
  }

  function drawDetail(items) {
    if (!sel) {
      detail.innerHTML = `<div class="txt" style="opacity:.6">${items.length ? 'Tap a dot or a row to read more.' : ''}</div>`;
      return;
    }
    detail.innerHTML = '';
    detail.appendChild(thumbEl(sel));
    const t = document.createElement('div');
    t.className = 'txt';
    const age = born && sel.year != null && sel.year >= born ? ` <span class="badge">· ${sel.year - born} yrs after you were born</span>` : '';
    t.innerHTML = `<div class="y" style="min-width:0">${esc(sel.year ?? '')}${age}</div><div>${esc(sel.text)}</div><div style="margin-top:4px">${(sel.pages || []).slice(0, 3).map(p => p.content_urls?.desktop?.page ? `<a href="${esc(p.content_urls.desktop.page)}" target="_blank" rel="noopener">${esc(p.title || 'Article')}</a>` : '').join('')}</div>`;
    detail.appendChild(t);
  }

  function drawList(items) {
    list.innerHTML = '';
    if (!items.length) {
      list.innerHTML = `<div class="msg">${tab === 'favs' ? 'Nothing saved yet — tap ☆ on any entry to keep it.' : `No ${tab} found for ${esc(dateLabel())}.`}</div>`;
      return;
    }
    items.forEach((it, i) => {
      const row = document.createElement('div');
      row.className = 'row' + (it === sel ? ' sel' : '') + (born && it.year === born ? ' me' : '');
      row.dataset.i = i;
      const y = document.createElement('div'); y.className = 'y'; y.textContent = it.year ?? '';
      const t = document.createElement('div'); t.className = 't'; t.textContent = it.text || '';
      if (born && it.year === born) { const b = document.createElement('div'); b.className = 'badge'; b.textContent = '🎂 the year you were born'; t.appendChild(b); }
      const star = document.createElement('button');
      star.className = 'star' + (isFav(it) ? ' on' : '');
      star.textContent = isFav(it) ? '★' : '☆';
      star.setAttribute('aria-label', 'Save');
      star.onclick = e => { e.stopPropagation(); toggleFav(it); };
      row.append(y, t, thumbEl(it), star);
      list.appendChild(row);
    });
  }

  let cur = [];
  function drawAll() {
    cur = itemsForTab();
    if (sel) sel = cur.find(i => i.year === sel.year && i.text === sel.text) || null;
    tabsEl.innerHTML = '';
    TABS.forEach(t => {
      const b = document.createElement('button');
      b.className = 'tab' + (t.id === tab ? ' on' : '');
      b.dataset.tab = t.id;
      b.textContent = `${t.icon} ${t.label}${t.id === 'favs' && favs.length ? ` ${favs.length}` : ''}`;
      tabsEl.appendChild(b);
    });
    dt.value = `${now.getFullYear()}-${date}`;
    drawChart(cur); drawDetail(cur); drawList(cur);
  }

  function pick(i) {
    sel = cur[i] || null;
    drawAll();
    const r = list.querySelector('.row.sel');
    if (r && r.scrollIntoView) r.scrollIntoView({ block: 'nearest' });
  }

  async function load() {
    const my = ++loadId;
    sel = null;
    list.innerHTML = '<div class="msg">Loading…</div>';
    const [m, d] = date.split('-');
    try {
      const res = await ctx.data.http({ url: `https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/${m}/${d}`, cacheSeconds: 3600 });
      if (my !== loadId) return;
      if (res.status !== 200 || !res.data || typeof res.data !== 'object') throw new Error(`HTTP ${res.status}`);
      data = res.data;
      // fall back to the whole-feed summary when a tab is empty everywhere
      if (!['events', 'births', 'deaths', 'holidays'].some(k => (data[k] || []).length)) throw new Error('empty feed');
      drawAll();
    } catch (e) {
      if (my !== loadId) return;
      data = null;
      chart.innerHTML = ''; chart.style.display = 'none';
      detail.innerHTML = '';
      list.innerHTML = `<div class="msg">Couldn't load Wikipedia's feed for ${esc(dateLabel())} (${esc(e.message)}).<br><br><button class="btn" data-a="retry">Retry</button>${favs.length ? ' <button class="btn" data-tab="favs">Show saved</button>' : ''}</div>`;
    }
  }

  function shift(n) {
    const d = new Date(2000, +date.slice(0, 2) - 1, +date.slice(3) + n); // 2000 is a leap year: Feb 29 exists
    setDate(`${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  function setDate(v) { date = v; save({ date }); load(); }
  function setTab(t) { tab = t; sel = null; save({ tab }); drawAll(); }

  root.addEventListener('click', e => {
    const dot = e.target.closest('.dot');
    if (dot) return pick(+dot.dataset.i);
    const tb = e.target.closest('[data-tab]');
    if (tb) return setTab(tb.dataset.tab);
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'prev') shift(-1);
    else if (a === 'next') shift(1);
    else if (a === 'retry') load();
    else if (a === 'today') setDate(`${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
    else if (a === 'rand') shift(Math.floor(Math.random() * 365));
    else { const row = e.target.closest('.row'); if (row) pick(+row.dataset.i); }
  });
  root.addEventListener('mouseover', e => {
    const dot = e.target.closest?.('.dot');
    if (dot && cur[+dot.dataset.i] && cur[+dot.dataset.i] !== sel) { sel = cur[+dot.dataset.i]; drawDetail(cur); }
  });
  dt.addEventListener('change', () => { if (dt.value) setDate(dt.value.slice(5)); });
  by.addEventListener('change', () => {
    const v = parseInt(by.value, 10);
    born = v > 0 && v <= now.getFullYear() ? v : 0;
    save({ born }); drawAll();
  });

  ctx.onCleanup(() => { loadId++; style.remove(); root.remove(); });
  drawAll();
  await load();
}
