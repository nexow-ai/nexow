export async function render(ctx) {
  const C = ctx.theme.colors, dark = ctx.theme.dark;
  const UP = C.up || '#16a34a', DN = C.down || '#dc2626';
  const SOFT = dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)';
  const CARD = dark ? '#151c25' : '#ffffff';
  const REFRESH_MS = 300000;
  const API = 'https://dev.to/api/articles';
  const pick = (v, list, d) => list.includes(v) ? v : d;

  /* ── persisted state (old keys kept: activeTab, feedMode, density, activeTag -> tags) ── */
  const st = ctx.state || {};
  let tab = pick(st.activeTab, ['feed', 'insights', 'reading-list'], 'feed');
  let tags = Array.isArray(st.tags) ? st.tags.filter(Boolean) : st.activeTag ? [String(st.activeTag)] : [];
  let off = Array.isArray(st.off) ? st.off : [];
  let mode = pick(st.feedMode, ['latest', 'rising', 'top'], 'latest');
  let topDays = pick(st.topDays, [1, 7, 30, 365], 7);
  let sort = pick(st.sort, ['recent', 'reactions', 'comments', 'hot', 'short'], 'recent');
  let maxRead = pick(st.maxRead, [0, 5, 10], 0);
  let density = pick(st.density, ['compact', 'comfortable'], 'comfortable');
  let lens = typeof st.lens === 'string' ? st.lens : '';
  let selId = st.selId || null;
  let seen = Array.isArray(st.seen) ? st.seen : [];
  let rlFilter = pick(st.rlFilter, ['all', 'unread', 'read'], 'all');
  let rlSort = pick(st.rlSort, ['saved', 'short', 'reactions'], 'saved');
  const seenBefore = new Set(seen);
  let q = '';
  const persist = () => ctx.setState({ activeTab: tab, tags, off, feedMode: mode, topDays, sort, maxRead, density, lens, selId, seen, rlFilter, rlSort });

  let items = [], srcStatus = {}, fetchedAt = 0, failed = '', busy = false, rl = [], seq = 0;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ago = ts => { const s = Math.max(0, (Date.now() - ts) / 1000); return s < 3600 ? Math.round(s / 60) + 'm' : s < 86400 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd'; };
  const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
  const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '#';

  /* ── data: one request per followed tag, each isolated; the feed provider is the fallback ── */
  const tagsOf = t => Array.isArray(t) ? t : String(t || '').split(',').map(x => x.trim()).filter(Boolean);
  const norm = a => ({
    id: a.id, title: a.title || 'Untitled', desc: a.description || '', url: a.url || a.canonical_url || '',
    ts: Date.parse(a.published_at || a.created_at || '') || 0, rx: a.public_reactions_count ?? a.positive_reactions_count ?? 0,
    cm: a.comments_count || 0, read: a.reading_time_minutes || 0, tags: tagsOf(a.tag_list ?? a.tags),
    author: (a.user && (a.user.name || a.user.username)) || 'Unknown', handle: (a.user && a.user.username) || '', cover: a.cover_image || a.social_image || '',
  });
  const fromPost = p => ({
    id: p.id, title: String(p.text || '').split('\n')[0] || 'Untitled', desc: (String(p.text || '').split('\n').filter(l => l.trim())[1]) || '', url: p.url || '',
    ts: (p.createdAt || 0) * 1000, rx: (p.metrics && p.metrics.likes) || 0, cm: (p.metrics && p.metrics.replies) || 0, read: (p.stats && p.stats.reading_minutes) || 0,
    tags: (String(p.text || '').match(/#\w+/g) || []).map(t => t.slice(1)).filter(t => t !== 'tag'), author: p.author || p.handle || 'Unknown', handle: p.handle || '', cover: (p.media && p.media[0]) || '',
  });
  async function pull(tag) {
    const url = `${API}?per_page=30${tag ? '&tag=' + encodeURIComponent(tag) : ''}${mode === 'rising' ? '&state=rising' : mode === 'top' ? '&top=' + topDays : ''}`;
    let why = '';
    try {
      const r = await ctx.data.http({ url, cacheSeconds: 120 });
      if (r && r.status === 200 && Array.isArray(r.data)) return { tag, ok: true, items: r.data.map(norm) };
      why = 'HTTP ' + (r && r.status);
    } catch (e) { why = String((e && e.message) || e).slice(0, 60); }
    try { // fallback: the built-in provider (latest only)
      if (mode === 'latest' && ctx.data.feed) {
        const posts = await ctx.data.feed({ provider: 'devto', limit: 30, ...(tag ? { query: tag } : {}) });
        if (Array.isArray(posts) && posts.length) return { tag, ok: true, items: posts.map(fromPost) };
      }
    } catch (e) { /* keep the first reason */ }
    return { tag, ok: false, why };
  }
  const activeTags = () => { const a = tags.filter(t => !off.includes(t)); return a.length ? a : ['']; };

  async function load() {
    if (busy) return;
    busy = true; const my = ++seq; drawChrome();
    const res = await Promise.all(activeTags().map(pull));
    if (my !== seq) return;
    busy = false;
    const status = {}, byId = new Map();
    res.forEach(r => {
      status[r.tag || 'all'] = r.ok ? 'ok' : r.why;
      if (r.ok) r.items.forEach(p => { if (p.id != null && !byId.has(p.id)) byId.set(p.id, p); });
    });
    srcStatus = status;
    if (byId.size) {
      items = [...byId.values()]; fetchedAt = Date.now(); failed = '';
      seen = [...new Set([...items.map(p => p.id), ...seen])].slice(0, 400); persist();
    } else failed = res.map(r => (r.tag ? '#' + r.tag + ': ' : '') + (r.why || 'no articles')).join(' · ');
    drawChrome(); drawBody();
  }

  /* ── reading list (ctx.store, keys rl:<id>) ── */
  async function loadRL() {
    try { rl = (await ctx.store.list()).filter(i => String(i.key).startsWith('rl:')).map(i => ({ key: i.key, ...i.value })); } catch (e) { rl = []; }
  }
  const isSaved = id => rl.some(r => r.id === id);
  async function toggleSave(p) {
    const key = 'rl:' + p.id;
    if (isSaved(p.id)) await ctx.store.delete(key);
    else await ctx.store.put(key, { id: p.id, url: p.url, title: p.title, author: p.author, handle: p.handle, tags: p.tags, readingTime: p.read, reactions: p.rx, coverImage: p.cover || null, createdAt: Math.round(p.ts / 1000), savedAt: Date.now(), read: false });
    await loadRL();
  }

  /* ── view helpers ── */
  function visible() {
    const s = q.toLowerCase();
    const a = items.filter(p => (!s || (p.title + ' ' + p.tags.join(' ') + ' ' + p.author).toLowerCase().includes(s)) && (!maxRead || (p.read && p.read <= maxRead)) && (!lens || p.tags.includes(lens)));
    const score = { recent: p => p.ts, reactions: p => p.rx, comments: p => p.cm, hot: p => p.rx / Math.max(2, (Date.now() - p.ts) / 36e5), short: p => -(p.read || 99) }[sort];
    return a.sort((x, y) => score(y) - score(x));
  }
  const meta = p => [p.read ? `⏱ ${p.read}m` : '', p.rx ? `♥ ${p.rx}` : '', p.cm ? `💬 ${p.cm}` : ''].filter(Boolean).join('  ');

  function card(p) {
    const compact = density === 'compact', sel = p.id === selId, saved = isSaved(p.id), isNew = seenBefore.size > 0 && !seenBefore.has(p.id);
    return `<div class="dv-card${sel ? ' sel' : ''}" data-sel="${p.id}">
      ${!compact && p.cover ? `<div class="dv-cover"><img src="${esc(ctx.image ? ctx.image(p.cover) : p.cover)}" alt="" loading="lazy" onerror="this.parentNode.style.display='none'"></div>` : ''}
      <div style="padding:${compact ? '7px 11px' : '11px 13px'}">
        <div class="sm" style="display:flex;gap:6px;align-items:center"><span class="av">${esc((p.author || '?')[0].toUpperCase())}</span>${esc(p.author)} · ${p.ts ? ago(p.ts) : ''}${isNew ? `<span class="new">NEW</span>` : ''}</div>
        <a class="ttl" href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener" style="font-size:${compact ? 13 : 15}px">${esc(p.title)}</a>
        ${!compact && p.desc ? `<div class="sm" style="margin:3px 0 4px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(p.desc)}</div>` : ''}
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:5px">${p.tags.slice(0, compact ? 2 : 4).map(t => `<span class="tg" data-addtag="${esc(t)}" title="Follow #${esc(t)}">#${esc(t)}</span>`).join('')}<span style="flex:1"></span><span class="sm">${meta(p)}</span><button data-save="${p.id}" class="${saved ? 'ok' : ''}">${saved ? '✓ Saved' : '+ Save'}</button></div>
      </div></div>`;
  }

  /* ── insights (all SVG, computed from the filtered feed) ── */
  function scatter(list) {
    const W = 560, H = 230, pad = { l: 40, r: 12, t: 12, b: 28 }, pts = list.filter(p => p.read > 0);
    if (pts.length < 3) return '<div class="dv-note">Too few articles with a reading time to chart.</div>';
    const xMax = Math.min(30, Math.max(8, ...pts.map(p => p.read))), yMax = Math.log10(1 + Math.max(10, ...pts.map(p => p.rx)));
    const sx = v => pad.l + Math.min(v, xMax) / xMax * (W - pad.l - pad.r), sy = v => H - pad.b - Math.log10(1 + v) / yMax * (H - pad.t - pad.b);
    let s = '';
    [0, 10, 100, 1000, 10000].filter(v => Math.log10(1 + v) <= yMax).forEach(v => { s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${sy(v)}" y2="${sy(v)}" stroke="${C.grid}" stroke-width=".6"/><text x="${pad.l - 5}" y="${sy(v) + 3}" text-anchor="end" font-size="9" fill="${C.text}" opacity=".55">${v}</text>`; });
    for (let x = 0; x <= xMax; x += xMax > 16 ? 10 : 5) s += `<text x="${sx(x)}" y="${H - pad.b + 13}" text-anchor="middle" font-size="9" fill="${C.text}" opacity=".55">${x}m</text>`;
    pts.forEach(p => { s += `<circle data-sel="${p.id}" cx="${sx(p.read).toFixed(1)}" cy="${sy(p.rx).toFixed(1)}" r="${(3 + Math.sqrt(p.cm) * 1.4).toFixed(1)}" fill="${C.accent}" fill-opacity=".55" stroke="${p.id === selId ? C.text : C.accent}" stroke-width="${p.id === selId ? 2.5 : 1}" style="cursor:pointer"><title>${esc(p.title)}\n${p.rx} reactions · ${p.cm} comments · ${p.read} min</title></circle>`; });
    s += `<text x="${W / 2}" y="${H - 2}" text-anchor="middle" font-size="9" fill="${C.text}" opacity=".5">reading time → · reactions ↑ (log) · bubble = comments</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="dv-svg" role="img" aria-label="Reading time versus reactions">${s}</svg>`;
  }
  function byHour(list) {
    const W = 560, H = 90, n = new Array(24).fill(0);
    list.forEach(p => { if (p.ts) n[new Date(p.ts).getUTCHours()]++; });
    const m = Math.max(1, ...n), bw = (W - 20) / 24;
    return `<svg viewBox="0 0 ${W} ${H}" class="dv-svg" role="img" aria-label="Articles by UTC hour">${n.map((v, h) => `<rect x="${10 + h * bw + 1}" y="${H - 16 - v / m * (H - 30)}" width="${bw - 2}" height="${v / m * (H - 30)}" fill="${C.accent}" opacity=".75" rx="2"><title>${String(h).padStart(2, '0')}:00 UTC — ${v} article${v === 1 ? '' : 's'}</title></rect>` + (h % 3 === 0 ? `<text x="${10 + h * bw + bw / 2}" y="${H - 3}" text-anchor="middle" font-size="9" fill="${C.text}" opacity=".5">${String(h).padStart(2, '0')}</text>` : '')).join('')}</svg>`;
  }
  function insights(list) {
    if (!list.length) return '<div class="dv-note">Nothing to chart with the current filters.</div>';
    const freq = {}; list.forEach(p => p.tags.forEach(t => { freq[t] = (freq[t] || 0) + 1; }));
    const top = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 10), mx = top.length ? top[0][1] : 1;
    const au = {}; list.forEach(p => { const a = au[p.author] || (au[p.author] = { n: 0, rx: 0 }); a.n++; a.rx += p.rx; });
    const authors = Object.entries(au).sort((a, b) => b[1].rx - a[1].rx).slice(0, 5);
    const rx = list.reduce((s, p) => s + p.rx, 0), sp = items.find(p => p.id === selId);
    const T = (l, v) => `<div class="tile"><i>${l}</i><b>${v}</b></div>`;
    return `<div class="row">${T('Articles', list.length)}${T('Reactions', rx.toLocaleString())}${T('Avg / article', Math.round(rx / list.length))}${T('Median read', med(list.map(p => p.read).filter(Boolean)) + ' min')}</div>
      <div class="panel"><div class="sm">REACTIONS VS READING TIME  (click a bubble)</div>${scatter(list)}${sp ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${C.grid}"><a class="ttl" href="${esc(safeUrl(sp.url))}" target="_blank" rel="noopener">${esc(sp.title)}</a><div class="sm">${esc(sp.author)} · ${meta(sp)}</div></div>` : ''}</div>
      <div class="row" style="align-items:stretch"><div class="panel" style="flex:1 1 260px"><div class="sm" style="margin-bottom:5px">TOPICS IN THIS FEED  (click to filter${lens ? ', now #' + esc(lens) : ''})</div>${top.map(([t, c]) => `<div class="bar" data-lens="${esc(t)}"><span class="l">#${esc(t)}</span><span class="tr"><span class="f" style="width:${Math.max(4, c / mx * 100)}%;${t === lens ? `background:${UP}` : ''}"></span></span><span class="sm">${c}</span></div>`).join('') || '<span class="sm">no tags</span>'}</div>
        <div class="panel" style="flex:1 1 260px"><div class="sm">WHEN THEY WERE PUBLISHED (UTC hour)</div>${byHour(list)}<div class="sm" style="margin:6px 0 3px">TOP AUTHORS BY REACTIONS</div>${authors.map(([a, v]) => `<div class="sm" style="display:flex;justify-content:space-between;opacity:.9"><span>${esc(a)}</span><span>${v.rx} ♥ · ${v.n}</span></div>`).join('')}</div></div>`;
  }

  /* ── reading list view ── */
  function rlView() {
    let a = rl.filter(r => rlFilter === 'all' || (rlFilter === 'read') === !!r.read);
    const key = { saved: r => r.savedAt || 0, short: r => -(r.readingTime || 99), reactions: r => r.reactions || 0 }[rlSort];
    a = a.sort((x, y) => key(y) - key(x));
    const unread = rl.filter(r => !r.read), mins = unread.reduce((s, r) => s + (r.readingTime || 0), 0);
    const ctl = `<div class="row" style="margin-bottom:8px"><span class="sm">${unread.length} unread · ~${mins} min to clear</span><span style="flex:1"></span>${['all', 'unread', 'read'].map(f => `<button data-rlf="${f}" class="${f === rlFilter ? 'on' : ''}">${f}</button>`).join('')}<select data-rls>${[['saved', 'Recently saved'], ['short', 'Shortest first'], ['reactions', 'Most reactions']].map(([v, l]) => `<option value="${v}" ${v === rlSort ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
    if (!rl.length) return ctl + '<div class="dv-note" style="text-align:center;padding:36px">Your reading list is empty.<br>Hit “+ Save” on any article; it stays here between sessions.</div>';
    if (!a.length) return ctl + '<div class="dv-note">Nothing matches this filter.</div>';
    return ctl + a.map(r => `<div class="dv-card" style="display:flex;opacity:${r.read ? .6 : 1}"><div style="width:4px;background:${r.read ? C.grid : C.accent}"></div><div style="flex:1;padding:9px 12px;min-width:0"><a class="ttl" href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener" style="font-size:13px;${r.read ? 'text-decoration:line-through' : ''}">${esc(r.title)}</a><div class="sm">${esc(r.author || r.handle)} · ${(r.tags || []).slice(0, 3).map(t => '#' + esc(t)).join(' ')} <span style="float:right">${[r.readingTime ? '⏱ ' + r.readingTime + 'm' : '', r.reactions ? '♥ ' + r.reactions : ''].filter(Boolean).join('  ')}</span></div><div style="margin-top:5px;display:flex;gap:6px"><button data-rltoggle="${esc(r.key)}">${r.read ? '↩ Unread' : '✓ Mark read'}</button><button data-rlrm="${esc(r.key)}">× Remove</button></div></div></div>`).join('');
  }

  /* ── shell ── */
  const css = `<style>
    .dv{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;color:${C.text}}
    .dv button,.dv select{font:inherit;font-size:12px;color:${C.text};background:transparent;border:1px solid ${C.grid};border-radius:5px;padding:3px 9px;cursor:pointer}
    .dv button.on{background:${C.accent};color:#fff;border-color:${C.accent};font-weight:600}.dv button.ok{color:${UP};border-color:${UP}}
    .dv input{font:inherit;font-size:12px;color:${C.text};background:${SOFT};border:1px solid ${C.grid};border-radius:5px;padding:3px 8px;min-width:0}
    .dv .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.sm{font-size:11px;opacity:.6}
    .dv-card{background:${CARD};border:1px solid ${C.grid};border-radius:10px;margin-bottom:9px;overflow:hidden;cursor:pointer}.dv-card.sel{border-color:${C.accent};box-shadow:0 0 0 1px ${C.accent}}
    .dv-cover{height:150px;background:${SOFT}}.dv-cover img{width:100%;height:100%;object-fit:cover;display:block}
    .ttl{display:block;color:${C.text};text-decoration:none;font-weight:600;line-height:1.35;margin:3px 0}.ttl:hover{color:${C.accent}}
    .av{width:18px;height:18px;border-radius:50%;background:${C.accent};color:#fff;font-size:10px;display:inline-flex;align-items:center;justify-content:center}
    .tg{font-size:11px;padding:1px 6px;border-radius:4px;color:${C.accent};background:${dark ? '#1e2a3a' : '#e8f0fe'};cursor:pointer}
    .new{font-size:9px;font-weight:700;color:#fff;background:${UP};border-radius:3px;padding:0 4px}
    .tile{background:${SOFT};border:1px solid ${C.grid};border-radius:7px;padding:5px 10px;flex:1 1 90px}.tile i{display:block;font-style:normal;font-size:9.5px;opacity:.55;text-transform:uppercase;letter-spacing:.06em}.tile b{font-size:17px}
    .panel{background:${SOFT};border:1px solid ${C.grid};border-radius:8px;padding:8px 10px}.dv-svg{width:100%;height:auto;display:block}
    .bar{display:flex;align-items:center;gap:6px;margin:3px 0;cursor:pointer}.bar .l{width:84px;text-align:right;font-size:11px;color:${C.accent};overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar .tr{flex:1;height:9px;background:${dark ? '#1e2630' : '#e5e7eb'};border-radius:3px}.bar .f{display:block;height:100%;background:${C.accent};border-radius:3px}
    .dv-note{padding:20px 8px;opacity:.65;font-size:12px}.chip{display:inline-flex;gap:5px;align-items:center;border:1px solid ${C.grid};border-radius:12px;padding:2px 4px 2px 9px;font-size:12px}.chip.off{opacity:.45}.chip.bad{border-color:${DN};color:${DN}}.chip .x{cursor:pointer;opacity:.6;padding:0 4px}
  </style>`;
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `background:${C.background};color:${C.text};height:100%;overflow:hidden;display:flex;flex-direction:column`;
  const chrome = document.createElement('div'), body = document.createElement('div');
  chrome.style.cssText = `flex-shrink:0;padding:9px 13px 6px;border-bottom:1px solid ${C.grid}`;
  body.style.cssText = 'flex:1;overflow-y:auto;padding:10px 13px 14px;min-height:0';
  ctx.mount.append(chrome, body);
  chrome.className = 'dv'; body.className = 'dv';
  const style = document.createElement('div'); style.innerHTML = css; ctx.mount.prepend(style.firstChild);

  function ageText() {
    if (!fetchedAt) return busy ? 'loading…' : '';
    const s = Math.round((Date.now() - fetchedAt) / 1000), stale = !!failed || s > REFRESH_MS / 1000 * 2;
    return (stale ? 'STALE · ' : 'updated · ') + (s < 90 ? s + 's' : Math.round(s / 60) + 'm') + ' ago' + (busy ? ' · …' : '');
  }
  function drawChrome() {
    const stale = !!failed || (fetchedAt && Date.now() - fetchedAt > REFRESH_MS * 2);
    const feedCtl = tab !== 'reading-list';
    chrome.innerHTML = `<div class="row" style="margin-bottom:6px">${[['feed', '📰 Feed'], ['insights', '📊 Insights'], ['reading-list', `🔖 Reading list${rl.length ? ` (${rl.length})` : ''}`]].map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}<span style="flex:1"></span><span id="dv-age" class="sm" style="${stale ? `color:${DN};opacity:1` : ''}">${esc(ageText())}</span><button data-density title="Density">${density === 'compact' ? '⊟' : '⊞'}</button><button data-refresh title="Refresh">↺</button></div>` +
      (feedCtl ? `<div class="row" style="margin-bottom:6px"><input data-tagin placeholder="Follow a tag (Enter)…" style="width:150px">${tags.map(t => { const bad = srcStatus[t] && srcStatus[t] !== 'ok'; return `<span class="chip${off.includes(t) ? ' off' : ''}${bad ? ' bad' : ''}" title="${bad ? esc(srcStatus[t]) : 'toggle'}"><span data-togtag="${esc(t)}" style="cursor:pointer">#${esc(t)}${bad ? ' ⚠' : ''}</span><span class="x" data-rmtag="${esc(t)}">×</span></span>`; }).join('')}${lens ? `<span class="chip" style="border-color:${UP}">lens #${esc(lens)}<span class="x" data-lens="">×</span></span>` : ''}</div>
        <div class="row">${[['latest', 'Latest'], ['rising', 'Rising'], ['top', 'Top']].map(([k, l]) => `<button data-mode="${k}" class="${k === mode ? 'on' : ''}">${l}</button>`).join('')}${mode === 'top' ? `<select data-days>${[[1, '24 h'], [7, 'week'], [30, 'month'], [365, 'year']].map(([v, l]) => `<option value="${v}" ${v === topDays ? 'selected' : ''}>${l}</option>`).join('')}</select>` : ''}
        <select data-sort>${[['recent', 'Newest'], ['hot', 'Hot (♥/hr)'], ['reactions', 'Most ♥'], ['comments', 'Most 💬'], ['short', 'Shortest']].map(([v, l]) => `<option value="${v}" ${v === sort ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <select data-maxread>${[[0, 'any length'], [5, '≤ 5 min'], [10, '≤ 10 min']].map(([v, l]) => `<option value="${v}" ${v === maxRead ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input data-q placeholder="Filter results…" value="${esc(q)}" style="flex:1;min-width:90px"></div>` : '');
  }
  function drawBody() {
    if (tab === 'reading-list') { body.innerHTML = rlView(); return; }
    const list = visible();
    const warn = Object.entries(srcStatus).filter(([, v]) => v !== 'ok');
    const banner = failed && items.length ? `<div class="dv-note" style="padding:4px 0;color:${DN}">Refresh failed (${esc(failed)}) — showing the last articles.</div>` : warn.length ? `<div class="dv-note" style="padding:4px 0">Could not load ${warn.map(([k, v]) => esc((k === 'all' ? 'feed' : '#' + k) + ' (' + v + ')')).join(', ')} — the rest is shown.</div>` : '';
    if (!items.length) {
      body.innerHTML = busy || !failed ? '<div class="dv-note" style="text-align:center;padding:40px">Loading articles…</div>' : `<div class="dv-note" style="text-align:center;padding:36px;color:${DN}">DEV is not reachable right now.<div class="sm" style="margin:6px 0">${esc(failed)}</div><button data-refresh>Retry</button></div>`;
      return;
    }
    if (tab === 'insights') { body.innerHTML = banner + insights(list); return; }
    body.innerHTML = banner + (list.length ? `<div class="sm" style="margin-bottom:6px">${list.length} of ${items.length} articles</div>` + list.map(card).join('') : '<div class="dv-note" style="text-align:center">No articles match these filters.</div>');
  }

  /* ── interaction ── */
  function selectArticle(id) {
    selId = id; persist();
    const p = items.find(x => x.id === id);
    if (p && ctx.emit) ctx.emit('selection', { source: 'devto', id: p.id, title: p.title, url: p.url, tags: p.tags, reactions: p.rx });
  }
  const refetch = () => { persist(); drawChrome(); load(); };
  chrome.addEventListener('click', ev => {
    const D = (ev.target.closest('[data-tab],[data-density],[data-refresh],[data-togtag],[data-rmtag],[data-lens],[data-mode]') || {}).dataset;
    if (!D) return;
    if (D.tab) { tab = D.tab; persist(); loadRL().then(() => { drawChrome(); drawBody(); }); drawChrome(); drawBody(); }
    else if ('density' in D) { density = density === 'compact' ? 'comfortable' : 'compact'; persist(); drawChrome(); drawBody(); }
    else if ('refresh' in D) { tab === 'reading-list' ? loadRL().then(drawBody) : load(); }
    else if (D.togtag) { off = off.includes(D.togtag) ? off.filter(t => t !== D.togtag) : [...off, D.togtag]; refetch(); }
    else if (D.rmtag) { tags = tags.filter(t => t !== D.rmtag); off = off.filter(t => t !== D.rmtag); refetch(); }
    else if ('lens' in D) { lens = ''; persist(); drawChrome(); drawBody(); }
    else if (D.mode) { mode = D.mode; refetch(); }
  });
  chrome.addEventListener('change', ev => {
    const d = ev.target.dataset || {};
    if ('days' in d) { topDays = +ev.target.value; refetch(); }
    else if ('sort' in d) { sort = ev.target.value; persist(); drawBody(); }
    else if ('maxread' in d) { maxRead = +ev.target.value; persist(); drawBody(); }
  });
  chrome.addEventListener('input', ev => { if (ev.target.dataset && 'q' in ev.target.dataset) { q = ev.target.value; drawBody(); } });
  chrome.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' || !ev.target.dataset || !('tagin' in ev.target.dataset)) return;
    const t = ev.target.value.trim().replace(/^#/, '').toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!t) return;
    if (!tags.includes(t)) tags = [...tags, t].slice(-8);
    off = off.filter(x => x !== t); refetch();
  });
  body.addEventListener('click', async ev => {
    const t = ev.target.closest('[data-save],[data-addtag],[data-lens],[data-sel],[data-rlf],[data-rltoggle],[data-rlrm],[data-refresh]');
    if (!t) return;
    const D = t.dataset;
    if (D.save) { ev.preventDefault(); const p = items.find(x => String(x.id) === D.save); if (p) { await toggleSave(p); drawChrome(); drawBody(); } }
    else if (D.addtag) { ev.preventDefault(); if (!tags.includes(D.addtag)) tags = [...tags, D.addtag].slice(-8); off = off.filter(x => x !== D.addtag); refetch(); }
    else if ('lens' in D && D.lens) { lens = lens === D.lens ? '' : D.lens; persist(); drawChrome(); drawBody(); }
    else if ('refresh' in D) load();
    else if (D.rlf) { rlFilter = D.rlf; persist(); drawBody(); }
    else if (D.rltoggle) { const r = rl.find(x => x.key === D.rltoggle); if (r) { const { key, ...v } = r; await ctx.store.put(key, { ...v, read: !r.read }); await loadRL(); drawBody(); } }
    else if (D.rlrm) { await ctx.store.delete(D.rlrm); await loadRL(); drawChrome(); drawBody(); }
    else if (D.sel) {
      const id = items.find(x => String(x.id) === D.sel)?.id;
      if (id == null || ev.target.closest('a')) { if (id != null) selectArticle(id); return; }
      selectArticle(id); drawBody();
    }
  });
  body.addEventListener('change', ev => { if (ev.target.dataset && 'rls' in ev.target.dataset) { rlSort = ev.target.value; persist(); drawBody(); } });

  const refresh = setInterval(() => { if (!document.hidden && tab !== 'reading-list') load(); }, REFRESH_MS);
  const ager = setInterval(() => { const el = chrome.querySelector('#dv-age'); if (el) el.textContent = ageText(); }, 5000);
  ctx.onCleanup(() => { clearInterval(refresh); clearInterval(ager); seq++; });

  await loadRL();
  drawChrome(); drawBody();
  await load();
}
