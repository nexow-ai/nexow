export async function render(ctx) {
  const C = ctx.theme.colors;
  const INSTANCES = ['lemmy.world', 'lemmy.ml', 'lemmy.ca', 'sh.itjust.works', 'programming.dev', 'feddit.org', 'lemmy.zip'];
  const SORTS = [['Hot', 'Hot'], ['Active', 'Active'], ['New', 'New'], ['TopDay', 'Top day'], ['TopWeek', 'Top week'], ['TopMonth', 'Top month']];
  const ORDERS = [['feed', 'Feed order'], ['score', 'Score'], ['comments', 'Comments'], ['heat', 'Comments / score'], ['new', 'Newest']];
  const VIEWS = [['feed', 'Feed'], ['communities', 'Communities'], ['pulse', 'Pulse']];
  const REFRESH_MS = 120000, SEEN_CAP = 600, LIMIT = 40;
  const st = ctx.state || {};
  let insts = (Array.isArray(st.instances) ? st.instances : ['lemmy.world', 'lemmy.ml']).filter(i => INSTANCES.includes(i));
  if (!insts.length) insts = ['lemmy.world'];
  let sort = SORTS.some(s => s[0] === st.sort) ? st.sort : 'Hot';
  let order = ORDERS.some(o => o[0] === st.order) ? st.order : 'feed';
  let view = VIEWS.some(v => v[0] === st.view) ? st.view : 'feed';
  let minScore = Number(st.minScore) >= 0 ? Number(st.minScore) : 0;
  let hideSeen = !!st.hideSeen, search = st.search || '', community = st.community || '';
  let followed = new Set(Array.isArray(st.followed) ? st.followed : []);
  let seen = new Set(Array.isArray(st.seen) ? st.seen : []);
  let posts = [], expanded = new Set(), status = {}, fetchedAt = 0, loading = false, gen = 0;

  const save = () => { try { ctx.setState({ instances: insts, sort, order, view, minScore, hideSeen, search, community, followed: [...followed], seen: [...seen].slice(-SEEN_CAP) }); } catch (_) {} };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '#';
  const ago = ms => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? Math.floor(s) + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : s < 86400 ? Math.floor(s / 3600) + 'h' : Math.floor(s / 86400) + 'd'; };
  const dom = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return ''; } };
  const btn = on => `padding:3px 10px;border-radius:12px;border:1px solid ${C.grid};cursor:pointer;font-size:12px;background:${on ? C.accent : 'transparent'};color:${on ? '#fff' : C.text}`;
  const inp = `background:transparent;color:${C.text};border:1px solid ${C.grid};border-radius:6px;padding:3px 6px;font:inherit;font-size:12px`;

  ctx.mount.style.cssText = `height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;background:${C.background};color:${C.text};font:13px system-ui,sans-serif`;
  ctx.mount.innerHTML = `
    <div style="padding:8px 12px;border-bottom:1px solid ${C.grid};flex-shrink:0">
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px"><span style="opacity:.6;font-size:11px">Instances</span><span id="insts" style="display:flex;gap:4px;flex-wrap:wrap"></span><span id="stale" style="margin-left:auto;font-size:11px;opacity:.8"></span><button id="ref" style="${btn(false)}">↻</button></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <select id="sort" style="${inp}"></select><select id="order" style="${inp}"></select>
        <label style="font-size:12px;opacity:.8">score ≥ <input id="min" type="number" min="0" style="${inp};width:54px"></label>
        <input id="q" placeholder="Filter titles…" style="${inp};width:110px">
        <label style="font-size:12px;cursor:pointer"><input id="hs" type="checkbox"> hide read</label>
        <span id="views" style="display:flex;gap:4px;margin-left:auto"></span></div>
      <div id="chip"></div>
    </div>
    <div id="status" style="flex-shrink:0"></div>
    <div id="main" style="flex:1;min-height:0;overflow:auto"></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  $('sort').innerHTML = SORTS.map(([v, l]) => `<option value="${v}"${v === sort ? ' selected' : ''}>${l}</option>`).join('');
  $('order').innerHTML = ORDERS.map(([v, l]) => `<option value="${v}"${v === order ? ' selected' : ''}>${l}</option>`).join('');
  $('min').value = minScore; $('q').value = search; $('hs').checked = hideSeen;

  // ---- data: one request per instance, each isolated ----
  async function fetchOne(inst, g) {
    try {
      const r = await ctx.data.http({ url: `https://${inst}/api/v3/post/list?limit=${LIMIT}&sort=${sort}&type_=All`, cacheSeconds: 60, timeoutMs: 10000 });
      if (g !== gen) return [];
      if (r.status !== 200 || !r.data || !Array.isArray(r.data.posts)) throw new Error(r.status === 0 ? 'timed out' : 'HTTP ' + r.status);
      const out = r.data.posts.filter(pv => pv.post && !pv.post.nsfw && !pv.post.removed && !pv.post.deleted).map((pv, i) => {
        const p = pv.post, c = pv.counts || {}, cm = pv.community || {}, cr = pv.creator || {};
        let host = inst; try { host = new URL(p.ap_id).hostname; } catch (_) {}
        return { key: p.ap_id || inst + p.id, id: p.id, rank: i, via: inst, title: p.name || '(untitled)', url: p.ap_id || '#', link: p.url && p.url !== p.ap_id ? p.url : '', body: p.body || '', thumb: /^https?:/.test(p.thumbnail_url || '') ? p.thumbnail_url : '',
          community: cm.name || '', cHost: dom(cm.actor_id) || host, author: cr.display_name || cr.name || '?', score: c.score ?? 0, comments: c.comments ?? 0, ts: p.published ? Date.parse(p.published.endsWith('Z') ? p.published : p.published + 'Z') : 0 };
      });
      status[inst] = { ok: true, n: out.length, at: Date.now() };
      return out;
    } catch (e) { if (g === gen) status[inst] = { ok: false, msg: e.message || 'failed', at: Date.now() }; return []; }
  }
  async function load() {
    const g = ++gen; loading = true; insts.forEach(i => { status[i] = { ...(status[i] || {}), busy: true }; }); drawStatus();
    const lists = await Promise.all(insts.map(i => fetchOne(i, g)));
    if (g !== gen) return;
    loading = false;
    const map = new Map();    // the same federated post can arrive from two instances: keep the better-scored one
    lists.flat().forEach(p => { const o = map.get(p.key); if (!o || p.score > o.score) map.set(p.key, p); });
    if (!insts.every(i => status[i] && status[i].ok === false)) { posts = [...map.values()]; fetchedAt = Date.now(); } // all failed: keep the last good list
    draw();
  }

  // ---- derived ----
  function visible() {
    const q = search.trim().toLowerCase();
    let a = posts.filter(p => p.score >= minScore && (!community || p.community === community) && (!q || p.title.toLowerCase().includes(q) || p.community.toLowerCase().includes(q)) && !(hideSeen && seen.has(p.key)));
    const heat = p => p.comments / Math.max(1, p.score);
    const cmp = { feed: (x, y) => x.rank - y.rank, score: (x, y) => y.score - x.score, comments: (x, y) => y.comments - x.comments, heat: (x, y) => heat(y) - heat(x), new: (x, y) => y.ts - x.ts }[order];
    a.sort((x, y) => (followed.has(y.community) - followed.has(x.community)) || cmp(x, y));
    return a;
  }

  // ---- views ----
  function postHtml(p) {
    const open = expanded.has(p.key), isSeen = seen.has(p.key);
    return `<div data-k="${esc(p.key)}" style="display:flex;gap:10px;padding:8px 12px;border-bottom:1px solid ${C.grid}55;${isSeen ? 'opacity:.55' : ''}">
      <div style="width:44px;text-align:center;flex-shrink:0"><div style="font-weight:700;color:${p.score > 0 ? C.up : C.text}">${p.score}</div><div style="font-size:10px;opacity:.6">${p.comments}💬</div></div>
      ${p.thumb ? `<img src="${esc(ctx.image(p.thumb))}" loading="lazy" style="width:56px;height:56px;object-fit:cover;border-radius:6px;flex-shrink:0">` : ''}
      <div style="min-width:0;flex:1"><a data-open="${esc(p.key)}" href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener noreferrer" style="color:${C.text};font-weight:600;text-decoration:none">${esc(p.title)}</a>
        <div style="font-size:11px;opacity:.7;margin-top:2px"><a data-comm="${esc(p.community)}" style="cursor:pointer;color:${C.accent}">c/${esc(p.community)}</a><span style="opacity:.6">@${esc(p.cHost)}</span> · ${esc(p.author)} · ${p.ts ? ago(p.ts) : '?'}${p.link ? ` · ${esc(dom(p.link))}` : ''}${p.body ? ` · <a data-x="${esc(p.key)}" style="cursor:pointer;color:${C.accent}">${open ? 'hide text' : 'read text'}</a>` : ''}
          <a data-fol="${esc(p.community)}" title="Follow community (pins it to the top)" style="cursor:pointer;margin-left:4px">${followed.has(p.community) ? '★' : '☆'}</a></div>
        ${open ? `<div style="margin-top:6px;font-size:12px;white-space:pre-wrap;opacity:.9;max-height:220px;overflow:auto">${esc(p.body.slice(0, 2500))}</div>` : ''}</div></div>`;
  }
  const emptyMsg = m => `<div style="padding:40px 16px;text-align:center;opacity:.75">${m}</div>`;

  function feedHtml() {
    const v = visible();
    if (!v.length) {
      if (!posts.length) return loading ? emptyMsg('Loading posts…') : emptyMsg(`No posts came back. ${insts.every(i => status[i] && status[i].ok === false) ? 'Every selected instance failed to answer — try others or retry.' : 'The selected feeds are empty.'}`);
      return emptyMsg(`No posts match these filters (${posts.length} loaded). Lower the score threshold${community ? ', clear the community' : ''} or show read posts.`);
    }
    return v.map(postHtml).join('');
  }

  function communitiesHtml() {
    const agg = {};
    posts.forEach(p => { const k = p.community + '@' + p.cHost; const a = agg[k] || (agg[k] = { name: p.community, host: p.cHost, n: 0, score: 0, com: 0 }); a.n++; a.score += p.score; a.com += p.comments; });
    const list = Object.values(agg).sort((a, b) => b.score - a.score).slice(0, 25);
    if (!list.length) return emptyMsg('No communities yet — nothing has loaded.');
    const mx = Math.max(...list.map(a => a.score), 1);
    return `<div style="padding:8px 12px">${list.map(a => `<div data-comm="${esc(a.name)}" style="display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer"><span data-fol="${esc(a.name)}" style="width:14px">${followed.has(a.name) ? '★' : '☆'}</span><span style="width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${a.name === community ? `color:${C.accent};font-weight:700` : ''}">c/${esc(a.name)}<span style="opacity:.5">@${esc(a.host)}</span></span><span style="flex:1;height:10px;background:${C.grid}55;border-radius:3px"><i style="display:block;height:100%;width:${a.score / mx * 100}%;background:${C.accent};border-radius:3px"></i></span><span style="width:120px;text-align:right;font-size:11px;opacity:.75">${a.n} posts · ${a.score} pts</span></div>`).join('')}<div style="font-size:11px;opacity:.6;margin-top:6px">Aggregated over the ${posts.length} loaded posts. Click a row to filter the feed; the star pins a community to the top.</div></div>`;
  }

  function pulseHtml() {
    const v = posts.filter(p => p.ts);
    if (v.length < 3) return emptyMsg('Not enough dated posts to draw a pulse yet.');
    const now = Date.now(), W = 700, H = 230, pl = 36, pr = 10, pt = 10, pb = 22, iw = W - pl - pr, ih = H - pt - pb;
    const span = Math.max(3 * 3600e3, Math.min(30 * 86400e3, now - Math.min(...v.map(p => p.ts)) + 1)), mxs = Math.max(...v.map(p => p.score), 1), mxc = Math.max(...v.map(p => p.comments), 1);
    const hrs = span / 3600e3, ticks = [0, .25, .5, .75, 1].map(f => `<text x="${pl + (1 - f) * iw}" y="${H - 6}" font-size="9" text-anchor="middle" fill="${C.text}" opacity=".6">${f === 0 ? 'now' : (hrs * f >= 48 ? Math.round(hrs * f / 24) + 'd' : Math.round(hrs * f) + 'h') + ' ago'}</text>`).join('');
    const cols = [C.accent, C.up, C.down, '#e0a030', '#9060d0', '#30a0a0'], top = [...new Set(v.map(p => p.community))].slice(0, cols.length);
    const dots = v.map(p => { const x = pl + (1 - (now - p.ts) / span) * iw, y = pt + (1 - Math.sqrt(p.score / mxs)) * ih, r = 2.5 + Math.sqrt(p.comments / mxc) * 8, c = cols[top.indexOf(p.community)] || C.text;
      return `<circle data-k="${esc(p.key)}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${c}" fill-opacity=".5" stroke="${c}" style="cursor:pointer"><title>${esc(p.title)} — ${p.score} pts, ${p.comments} comments, c/${esc(p.community)}</title></circle>`; }).join('');
    // posts per bucket
    const NB = 24, bw = iw / NB, bk = new Array(NB).fill(0); v.forEach(p => { bk[Math.min(NB - 1, Math.floor((1 - (now - p.ts) / span) * NB))]++; });
    const bm = Math.max(...bk, 1), bars = bk.map((n, i) => `<rect x="${pl + i * bw + 1}" y="${pt + ih - n / bm * 24}" width="${bw - 2}" height="${n / bm * 24}" fill="${C.grid}"/>`).join('');
    return `<div style="padding:8px 12px"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block">${bars}<line x1="${pl}" x2="${pl}" y1="${pt}" y2="${pt + ih}" stroke="${C.grid}"/><line x1="${pl}" x2="${W - pr}" y1="${pt + ih}" y2="${pt + ih}" stroke="${C.grid}"/><text x="${pl - 4}" y="${pt + 8}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">${mxs}</text><text x="${pl - 4}" y="${pt + ih}" font-size="9" text-anchor="end" fill="${C.text}" opacity=".6">0</text>${dots}${ticks}</svg>
      <div style="font-size:11px;opacity:.7;display:flex;gap:10px;flex-wrap:wrap">${top.map((c, i) => `<span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${cols[i]}"></i> c/${esc(c)}</span>`).join('')}</div>
      <div style="font-size:11px;opacity:.6;margin-top:4px">Each dot is a post: height = score (square-root scale), size = comments, grey bars = how many were posted in that slice. Click a dot to open it in the feed.</div></div>`;
  }

  function drawStatus() {
    $('insts').innerHTML = INSTANCES.map(i => { const on = insts.includes(i), s = status[i]; const dot = !on ? '' : s && s.busy ? '… ' : s && s.ok ? `<span style="color:${C.up}">●</span> ` : s && s.ok === false ? `<span style="color:${C.down}">●</span> ` : '';
      return `<button data-i="${i}" title="${s && s.ok === false ? esc(s.msg) : ''}" style="${btn(on)}">${dot}${i}</button>`; }).join('');
    const bad = insts.filter(i => status[i] && status[i].ok === false);
    $('status').innerHTML = bad.length ? `<div style="padding:5px 12px;font-size:12px;color:${C.down};border-bottom:1px solid ${C.grid}">${bad.map(i => `${esc(i)}: ${esc(status[i].msg)}`).join(' · ')}${posts.length ? ' — the other instances are still shown.' : ''}</div>` : '';
    stale();
  }
  function stale() { const a = fetchedAt ? Math.round((Date.now() - fetchedAt) / 1000) : null; $('stale').innerHTML = loading ? 'refreshing…' : a == null ? '' : `<span style="color:${a > REFRESH_MS / 1000 * 1.5 ? C.down : C.up}">●</span> updated ${a < 90 ? a + 's' : Math.round(a / 60) + 'm'} ago`; }
  function draw() {
    drawStatus();
    $('views').innerHTML = VIEWS.map(([k, l]) => `<button data-v="${k}" style="${btn(k === view)}">${l}</button>`).join('');
    $('chip').innerHTML = community ? `<div style="margin-top:6px;font-size:12px">Community filter: <b>c/${esc(community)}</b> <a id="nocomm" style="cursor:pointer;color:${C.accent}">✕ clear</a></div>` : '';
    const sc = $('main').scrollTop;
    $('main').innerHTML = view === 'feed' ? feedHtml() : view === 'communities' ? communitiesHtml() : pulseHtml();
    $('main').scrollTop = sc;
  }

  // ---- interaction ----
  ctx.mount.addEventListener('click', e => {
    const T = e.target.closest ? e.target : e.target.parentElement, c = s => T.closest(s); let el;
    if ((el = c('[data-i]'))) { const i = el.dataset.i; insts = insts.includes(i) ? (insts.length > 1 ? insts.filter(x => x !== i) : insts) : [...insts, i]; save(); return load(); }
    if ((el = c('[data-v]'))) { view = el.dataset.v; save(); return draw(); }
    if ((el = c('[data-fol]'))) { const n = el.dataset.fol; followed.has(n) ? followed.delete(n) : followed.add(n); save(); e.stopPropagation(); return draw(); }
    if ((el = c('[data-x]'))) { const k = el.dataset.x; expanded.has(k) ? expanded.delete(k) : expanded.add(k); return draw(); }
    if ((el = c('[data-open]'))) { const p = posts.find(x => x.key === el.dataset.open); seen.add(p.key); save(); ctx.emit('selection', { title: p.title, url: p.url, community: p.community, score: p.score }); return setTimeout(draw, 0); }
    if ((el = c('[data-comm]'))) { community = el.dataset.comm; view = 'feed'; save(); ctx.emit('symbol', 'c/' + community); return draw(); }
    if (c('#nocomm')) { community = ''; save(); return draw(); }
    if (c('#ref')) return load();
    if ((el = c('circle[data-k]'))) { search = ''; community = ''; view = 'feed'; const p = posts.find(x => x.key === el.dataset.k); if (p) { expanded.add(p.key); seen.add(p.key); } save(); draw(); const row = [...ctx.mount.querySelectorAll('[data-k]')].find(n => n.dataset.k === el.dataset.k && n.tagName !== 'circle'); if (row && row.scrollIntoView) row.scrollIntoView(); }
  });
  $('sort').addEventListener('change', e => { sort = e.target.value; save(); load(); });
  $('order').addEventListener('change', e => { order = e.target.value; save(); draw(); });
  $('min').addEventListener('change', e => { minScore = Math.max(0, +e.target.value || 0); save(); draw(); });
  $('q').addEventListener('input', e => { search = e.target.value; save(); draw(); });
  $('hs').addEventListener('change', e => { hideSeen = e.target.checked; save(); draw(); });

  const offResume = ctx.onResume && ctx.onResume(() => load());
  const offTheme = ctx.onThemeChange && ctx.onThemeChange(() => draw());
  const timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  const tick = setInterval(stale, 1000);
  ctx.onCleanup(() => { clearInterval(timer); clearInterval(tick); gen++; try { offResume && offResume(); offTheme && offTheme(); } catch (_) {} });
  draw();
  await load();
}
