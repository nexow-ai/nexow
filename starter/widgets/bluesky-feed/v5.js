export async function render(ctx) {
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;
  const API = 'https://public.api.bsky.app/xrpc/';
  const LIMIT = 100;
  const S = ctx.state || {};
  let handle = S.handle || 'bsky.app';
  let tab = ['posts', 'engagement', 'rhythm', 'topics', 'pinned'].includes(S.tab) ? S.tab : 'posts';
  let sort = ['new', 'likes', 'reposts', 'replies', 'rate'].includes(S.sort) ? S.sort : 'new';
  let mediaOnly = !!S.mediaOnly;
  let minLikes = Number(S.minLikes) || 0;
  let logY = !!S.logY;
  let pins = Array.isArray(S.pins) ? S.pins.slice(0, 50) : []; // [{uri,url,author,handle,text,likes,time}]
  let recent = Array.isArray(S.recent) ? S.recent.slice(0, 6) : [];
  let query = '';

  const save = () => ctx.setState({ handle, tab, sort, mediaOnly, minLikes, logY, pins, recent });
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n);
  const ago = ts => {
    const t = new Date(ts).getTime(); if (!t) return '';
    const d = Date.now() - t;
    if (d < 6e4) return 'just now'; if (d < 36e5) return Math.floor(d / 6e4) + 'm ago';
    if (d < 864e5) return Math.floor(d / 36e5) + 'h ago'; if (d < 6048e5) return Math.floor(d / 864e5) + 'd ago';
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const card = dark ? '#1a2235' : '#fff';

  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${C.background};color:${C.text};display:flex;flex-direction:column;height:100%;overflow:hidden;`;
  ctx.mount.innerHTML = `
    <style>
      .bs-in{background:${dark ? '#1e2535' : '#f1f5f9'};color:${C.text};border:1px solid ${C.grid};border-radius:8px;padding:6px 10px;font-size:13px;outline:none;min-width:0}
      .bs-in:focus{border-color:${C.accent}}
      .bs-b{background:${C.accent};color:#fff;border:none;border-radius:8px;padding:6px 12px;font-size:13px;cursor:pointer;white-space:nowrap}
      .bs-g{background:transparent;color:${C.text};border:1px solid ${C.grid};border-radius:14px;padding:2px 9px;font-size:11px;cursor:pointer}
      .bs-g.on{background:${C.accent};color:#fff;border-color:${C.accent}}
      .bs-tab{padding:6px 12px;border:none;border-bottom:2px solid transparent;background:transparent;color:${C.text};font-size:13px;cursor:pointer;opacity:.6}
      .bs-tab.on{opacity:1;border-bottom-color:${C.accent};font-weight:600}
      .bs-post{background:${card};border:1px solid ${C.grid};border-radius:12px;padding:12px;margin-bottom:8px;position:relative}
      .bs-post.hl{box-shadow:0 0 0 2px ${C.accent}}
      .bs-msg{display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;text-align:center;gap:6px;padding:20px;font-size:13px}
      .bs-act{background:none;border:none;color:${C.accent};cursor:pointer;font-size:11px;padding:0}
    </style>
    <div style="padding:8px 12px 4px;display:flex;gap:8px;align-items:center;flex-shrink:0">
      <span style="font-size:18px">\u{1F98B}</span>
      <input id="bs-h" class="bs-in" style="flex:1" value="${esc(handle)}" placeholder="handle, e.g. bsky.app" aria-label="Bluesky handle" />
      <button id="bs-go" class="bs-b">Load</button>
      <button id="bs-rf" class="bs-g" title="Refresh now">&#8635;</button>
    </div>
    <div id="bs-recent" style="padding:0 12px 4px;display:flex;gap:4px;flex-wrap:wrap;flex-shrink:0"></div>
    <div id="bs-prof" style="padding:0 12px 4px;font-size:12px;flex-shrink:0"></div>
    <div id="bs-tabs" style="display:flex;border-bottom:1px solid ${C.grid};padding:0 8px;flex-shrink:0;overflow-x:auto"></div>
    <div id="bs-bar" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid ${C.grid};flex-shrink:0;font-size:11px"></div>
    <div id="bs-body" style="flex:1;min-height:0;overflow-y:auto;padding:10px 12px"></div>
    <div id="bs-foot" style="padding:3px 12px;font-size:10px;opacity:.65;flex-shrink:0;display:flex;justify-content:space-between"><span id="bs-n"></span><span id="bs-stale"></span></div>`;
  const $ = id => ctx.mount.querySelector('#' + id);
  const el = { h: $('bs-h'), go: $('bs-go'), rf: $('bs-rf'), recent: $('bs-recent'), prof: $('bs-prof'), tabs: $('bs-tabs'), bar: $('bs-bar'), body: $('bs-body'), n: $('bs-n'), stale: $('bs-stale') };

  let posts = [];
  let profile = null;
  let loadedAt = 0;
  let feedErr = null;
  let gen = 0;

  // ── tabs & toolbar ──
  const TABS = [['posts', 'Posts'], ['engagement', 'Engagement'], ['rhythm', 'Rhythm'], ['topics', 'Topics'], ['pinned', 'Pinned']];
  function renderTabs() {
    el.tabs.innerHTML = TABS.map(([k, l]) => `<button class="bs-tab${k === tab ? ' on' : ''}" data-tab="${k}">${l}${k === 'pinned' && pins.length ? ' (' + pins.length + ')' : ''}</button>`).join('');
  }
  function renderBar() {
    if (tab === 'pinned' || tab === 'rhythm') { el.bar.style.display = 'none'; return; }
    el.bar.style.display = 'flex';
    const sorts = [['new', 'Newest'], ['likes', 'Likes'], ['reposts', 'Reposts'], ['replies', 'Replies'], ['rate', 'Likes/hr']];
    el.bar.innerHTML = tab === 'engagement'
      ? `<button class="bs-g${logY ? ' on' : ''}" data-log="1">Log scale</button><span style="opacity:.6">Click a dot to jump to the post</span>`
      : `<input id="bs-q" class="bs-in" style="width:120px;padding:3px 8px;font-size:11px" placeholder="Search text" value="${esc(query)}" aria-label="Search posts" />`
      + sorts.map(([k, l]) => `<button class="bs-g${sort === k ? ' on' : ''}" data-sort="${k}">${l}</button>`).join('')
      + `<button class="bs-g${mediaOnly ? ' on' : ''}" data-media="1">Media</button>
         <label style="display:flex;gap:4px;align-items:center">min ♥ <input id="bs-ml" type="number" min="0" value="${minLikes}" class="bs-in" style="width:54px;padding:2px 4px;font-size:11px" /></label>`;
  }
  function renderRecent() {
    el.recent.innerHTML = recent.filter(h => h !== handle).map(h => `<button class="bs-g" data-r="${esc(h)}">@${esc(h)}</button>`).join('');
  }
  function renderProfile() {
    if (!profile) { el.prof.innerHTML = ''; return; }
    el.prof.innerHTML = `<b>${esc(profile.displayName || profile.handle)}</b> <span style="opacity:.6">@${esc(profile.handle)}</span> &nbsp; ${num(profile.followersCount || 0)} followers &middot; ${num(profile.followsCount || 0)} following &middot; ${num(profile.postsCount || 0)} posts`;
  }
  function renderStale() {
    if (!loadedAt) { el.stale.textContent = ''; return; }
    const s = Math.round((Date.now() - loadedAt) / 1000);
    el.stale.textContent = (s > 300 ? 'STALE - ' : 'updated ') + (s < 60 ? s + 's' : Math.round(s / 60) + 'm') + ' ago';
    el.stale.style.color = s > 300 ? C.down : C.text;
  }
  const staleTimer = setInterval(renderStale, 5000);
  ctx.onCleanup(() => clearInterval(staleTimer));

  // ── data (feed and profile fail independently) ──
  const failMsg = (r, h) => {
    if (r.status === 429) return ['Rate limited', 'Bluesky is throttling requests right now. It retries on the next refresh.'];
    if (r.status === 400 || r.status === 404) return [`@${h} not found`, 'Check the handle: it may be misspelled, deleted or blocked from public view.'];
    return [`Bluesky error ${r.status}`, (r.data && r.data.message) || 'Unexpected response from the public API.'];
  };
  async function loadFeed(g) {
    try {
      const r = await ctx.data.http({ url: `${API}app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=${LIMIT}&filter=posts_no_replies`, cacheSeconds: 60 });
      if (g !== gen) return;
      if (r.status !== 200) { feedErr = failMsg(r, handle); return; }
      feedErr = null;
      posts = (r.data?.feed ?? []).filter(i => i && i.post && !i.reason).map(i => {
        const p = i.post, rec = p.record || {}, a = p.author || {};
        const time = rec.createdAt || p.indexedAt || '';
        const hrs = Math.max(1, (Date.now() - new Date(time).getTime()) / 36e5);
        const imgs = (p.embed?.images ?? p.embed?.media?.images ?? []).map(x => x.thumb || x.fullsize || '').filter(Boolean);
        return {
          uri: p.uri || '', author: a.displayName || a.handle || '', handle: a.handle || '', avatar: a.avatar || '',
          text: rec.text || '', time, ts: new Date(time).getTime() || 0, likes: p.likeCount || 0, reposts: p.repostCount || 0, replies: p.replyCount || 0,
          images: imgs, rate: (p.likeCount || 0) / hrs,
          url: `https://bsky.app/profile/${a.handle}/post/${String(p.uri || '').split('/').pop()}`
        };
      });
      loadedAt = Date.now();
    } catch (e) {
      if (g === gen) feedErr = ['Network error', (e && e.message) || 'Could not reach Bluesky.'];
    }
  }
  async function loadProfile(g) {
    try {
      const r = await ctx.data.http({ url: `${API}app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`, cacheSeconds: 300 });
      if (g !== gen) return;
      profile = r.status === 200 && r.data ? r.data : null;
    } catch { if (g === gen) profile = null; }
  }
  async function load(manual) {
    const g = ++gen;
    handle = (el.h.value.trim().replace(/^@/, '') || 'bsky.app');
    el.h.value = handle;
    if (manual) { recent = [handle, ...recent.filter(h => h !== handle)].slice(0, 6); ctx.emit('handle', handle); }
    save(); renderRecent();
    if (!posts.length) el.body.innerHTML = `<div class="bs-msg">Loading @${esc(handle)}...</div>`;
    await Promise.all([loadFeed(g), loadProfile(g)]);
    if (g !== gen) return;
    renderProfile(); renderStale(); renderView();
  }

  // ── views ──
  function filtered() {
    const q = query.trim().toLowerCase();
    const a = posts.filter(p => (!mediaOnly || p.images.length) && p.likes >= minLikes && (!q || p.text.toLowerCase().includes(q)));
    const key = { new: 'ts', likes: 'likes', reposts: 'reposts', replies: 'replies', rate: 'rate' }[sort];
    return a.sort((x, y) => y[key] - x[key]);
  }
  const msg = (t, s) => { el.body.innerHTML = `<div class="bs-msg"><b>${esc(t)}</b><span style="opacity:.65">${esc(s || '')}</span></div>`; };
  function postCard(p, i, pinnedView) {
    const pinned = pins.some(x => x.uri === p.uri);
    const imgs = p.images && p.images.length ? `<div style="display:grid;gap:6px;margin-top:8px;grid-template-columns:${p.images.length === 1 ? '1fr' : '1fr 1fr'}">${p.images.slice(0, 4).map(s => `<img src="${esc(ctx.image(s))}" alt="" loading="lazy" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:8px;background:${C.grid}"/>`).join('')}</div>` : '';
    return `<div class="bs-post" id="p-${pinnedView ? 'pin' : ''}${i}">
      <div style="position:absolute;top:10px;right:12px;display:flex;gap:10px">
        <button class="bs-act" data-pin="${esc(p.uri)}">${pinned ? '★ Pinned' : '☆ Pin'}</button>
        <a class="bs-act" href="${esc(p.url)}" target="_blank" rel="noopener" style="text-decoration:none">Open &#8599;</a></div>
      <div style="display:flex;gap:10px;align-items:flex-start">
        ${p.avatar ? `<img src="${esc(ctx.image(p.avatar))}" alt="" style="width:34px;height:34px;border-radius:50%;object-fit:cover;background:${C.grid}"/>` : `<div style="width:34px;height:34px;border-radius:50%;background:${C.grid}"></div>`}
        <div style="min-width:0;flex:1;padding-right:90px">
          <div><b style="font-size:13px">${esc(p.author)}</b> <span style="font-size:11px;opacity:.55">@${esc(p.handle)} &middot; ${ago(p.time)}</span></div>
          <div style="font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-word;margin-top:6px">${esc(p.text)}</div>
          ${imgs}
          <div style="display:flex;gap:14px;margin-top:8px;font-size:12px;opacity:.7"><span>&#128172; ${p.replies}</span><span>&#128257; ${p.reposts}</span><span>&#9829; ${p.likes}</span></div>
        </div></div></div>`;
  }
  function viewPosts() {
    const a = filtered();
    el.n.textContent = `${a.length} of ${posts.length} posts`;
    if (!a.length) return msg('No posts match', 'Relax the filters or clear the search.');
    el.body.innerHTML = a.map((p, i) => postCard(p, i)).join('');
    shown = a;
  }
  let shown = [];
  function viewPinned() {
    el.n.textContent = `${pins.length} pinned`;
    if (!pins.length) return msg('Nothing pinned yet', 'Use Pin on any post to keep it here, even after it scrolls out of the feed.');
    el.body.innerHTML = pins.map((p, i) => postCard(p, i, true)).join('');
  }
  function viewEngagement() {
    const a = filtered().filter(p => p.ts);
    el.n.textContent = `${a.length} posts plotted`;
    if (a.length < 2) return msg('Not enough posts to chart', 'Need at least two dated posts.');
    const W = Math.max(280, el.body.clientWidth || 520), H = Math.max(200, (el.body.clientHeight || 300) - 10);
    const pad = { l: 40, r: 12, t: 12, b: 26 };
    const t0 = Math.min(...a.map(p => p.ts)), t1 = Math.max(...a.map(p => p.ts)), tr = t1 - t0 || 1;
    const ym = Math.max(...a.map(p => p.likes), 1);
    const fy = v => logY ? Math.log10(v + 1) / Math.log10(ym + 1) : v / ym;
    const x = t => pad.l + (t - t0) / tr * (W - pad.l - pad.r);
    const y = v => H - pad.b - fy(v) * (H - pad.t - pad.b);
    const rmax = Math.max(...a.map(p => p.reposts), 1);
    let o = '';
    for (let i = 0; i <= 4; i++) {
      const v = logY ? Math.round(Math.pow(ym + 1, i / 4) - 1) : Math.round(ym * i / 4), yy = y(v);
      o += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${yy}" y2="${yy}" stroke="${C.grid}" stroke-width=".5"/><text x="${pad.l - 4}" y="${yy + 3}" text-anchor="end" font-size="10" fill="${C.text}">${num(v)}</text>`;
    }
    for (let i = 0; i <= 4; i++) { const t = t0 + tr * i / 4; o += `<text x="${x(t)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="${C.text}">${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text>`; }
    // median line
    const sorted = a.map(p => p.likes).sort((m, n) => m - n), med = sorted[Math.floor(sorted.length / 2)];
    o += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(med)}" y2="${y(med)}" stroke="${C.accent}" stroke-dasharray="4 3" stroke-opacity=".7"/><text x="${W - pad.r}" y="${y(med) - 3}" text-anchor="end" font-size="10" fill="${C.accent}">median ${num(med)}</text>`;
    a.forEach((p, i) => {
      o += `<circle class="bs-dot" data-i="${i}" cx="${x(p.ts)}" cy="${y(p.likes)}" r="${4 + 6 * Math.sqrt(p.reposts / rmax)}" fill="${C.accent}" fill-opacity=".6" stroke="${C.background}" style="cursor:pointer"><title>${esc(p.text.slice(0, 80))} | ♥ ${p.likes} ↻ ${p.reposts}</title></circle>`;
    });
    el.body.innerHTML = `<div style="font-size:11px;opacity:.6;text-align:center">likes per post &middot; dot size = reposts</div><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:${H}px" role="img" aria-label="Likes per post over time">${o}</svg>`;
    shown = a;
  }
  function viewRhythm() {
    el.n.textContent = `${posts.length} posts`;
    if (posts.length < 3) return msg('Not enough history', 'Need a few posts to see a posting rhythm.');
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0)); const likes = Array.from({ length: 7 }, () => Array(24).fill(0));
    posts.forEach(p => { if (!p.ts) return; const d = new Date(p.ts); const w = (d.getUTCDay() + 6) % 7, h = d.getUTCHours(); grid[w][h]++; likes[w][h] += p.likes; });
    const mx = Math.max(...grid.flat(), 1);
    const cw = 100 / 25;
    let o = '';
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    let best = null;
    for (let w = 0; w < 7; w++) {
      o += `<text x="0" y="${w * 22 + 15}" font-size="9" fill="${C.text}">${days[w]}</text>`;
      for (let h = 0; h < 24; h++) {
        const n = grid[w][h]; const avg = n ? likes[w][h] / n : 0;
        if (n && (!best || avg > best.avg)) best = { w, h, avg, n };
        o += `<rect x="${24 + h * 23}" y="${w * 22}" width="21" height="20" rx="3" fill="${n ? C.accent : C.grid}" fill-opacity="${n ? 0.15 + 0.85 * n / mx : 0.25}"><title>${days[w]} ${h}:00 UTC - ${n} posts, avg ♥ ${avg.toFixed(1)}</title></rect>`;
      }
    }
    for (let h = 0; h < 24; h += 3) o += `<text x="${24 + h * 23 + 10}" y="172" font-size="9" text-anchor="middle" fill="${C.text}">${h}h</text>`;
    el.body.innerHTML = `<div style="font-size:11px;opacity:.6;margin-bottom:6px">When @${esc(handle)} posts (UTC), darker = more posts</div>
      <svg viewBox="0 0 ${24 + 24 * 23} 180" style="width:100%" role="img" aria-label="Posting heatmap by weekday and hour">${o}</svg>
      <div style="font-size:12px;margin-top:8px">${best ? `Best slot by average likes: <b>${days[best.w]} ${best.h}:00 UTC</b> (${best.avg.toFixed(1)} avg over ${best.n} post${best.n > 1 ? 's' : ''}).` : ''}</div>`;
  }
  function viewTopics() {
    el.n.textContent = `${posts.length} posts`;
    const tags = {}, words = {};
    const stop = new Set('the a an and or of to in on for with is are was be it this that at by from as you we i my your our not but have has had will can just all more'.split(' '));
    posts.forEach(p => {
      (p.text.match(/#[\p{L}\p{N}_]+/gu) || []).forEach(t => { const k = t.toLowerCase(); (tags[k] ??= { n: 0, likes: 0 }); tags[k].n++; tags[k].likes += p.likes; });
      (p.text.toLowerCase().replace(/https?:\/\/\S+/g, '').match(/[\p{L}]{4,}/gu) || []).filter(w => !stop.has(w)).forEach(w => { (words[w] ??= { n: 0, likes: 0 }); words[w].n++; words[w].likes += p.likes; });
    });
    const bars = (obj, label) => {
      const rows = Object.entries(obj).sort((a, b) => b[1].n - a[1].n || b[1].likes - a[1].likes).slice(0, 10);
      if (!rows.length) return `<div style="font-size:12px;opacity:.6;margin:6px 0">No ${label} in these posts.</div>`;
      const m = rows[0][1].n;
      return `<div style="font-size:11px;opacity:.6;margin:8px 0 4px">${label}</div>` + rows.map(([k, v]) => `<div style="display:flex;align-items:center;gap:6px;font-size:12px;margin:2px 0"><span style="width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(k)}</span><div style="flex:1;background:${C.grid};border-radius:4px;height:10px"><div style="width:${v.n / m * 100}%;background:${C.accent};height:10px;border-radius:4px"></div></div><span style="width:70px;text-align:right;opacity:.7">${v.n}x &middot; ♥${(v.likes / v.n).toFixed(0)}</span></div>`).join('');
    };
    el.body.innerHTML = bars(tags, 'Hashtags (count, avg likes)') + bars(words, 'Frequent words');
  }
  function renderView() {
    renderTabs(); renderBar();
    if (tab === 'pinned') return viewPinned();
    if (feedErr && !posts.length) { el.n.textContent = ''; return msg(feedErr[0], feedErr[1]); }
    if (!posts.length) { el.n.textContent = ''; return msg(`No posts found for @${handle}`, 'This account has not posted publicly yet.'); }
    ({ posts: viewPosts, engagement: viewEngagement, rhythm: viewRhythm, topics: viewTopics })[tab]();
    if (feedErr) el.n.textContent += ` (refresh failed: ${feedErr[0]}, showing last data)`;
  }

  // ── events ──
  el.tabs.addEventListener('click', e => { const t = e.target.closest('[data-tab]')?.dataset.tab; if (t) { tab = t; save(); renderView(); } });
  el.bar.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.sort) sort = b.dataset.sort; else if (b.dataset.media) mediaOnly = !mediaOnly; else if (b.dataset.log) logY = !logY;
    save(); renderView();
  });
  el.bar.addEventListener('input', e => {
    if (e.target.id === 'bs-q') { query = e.target.value; const a = el.bar.querySelector('#bs-q'); viewPosts(); a && a.focus(); }
    if (e.target.id === 'bs-ml') { minLikes = Math.max(0, parseInt(e.target.value, 10) || 0); save(); renderViewKeepBar(); }
  });
  function renderViewKeepBar() { if (tab === 'posts') viewPosts(); else if (tab === 'engagement') viewEngagement(); }
  el.body.addEventListener('click', e => {
    const pin = e.target.closest('[data-pin]')?.dataset.pin;
    if (pin) {
      const src = posts.find(p => p.uri === pin) || pins.find(p => p.uri === pin);
      pins = pins.some(p => p.uri === pin) ? pins.filter(p => p.uri !== pin) : [{ uri: src.uri, url: src.url, author: src.author, handle: src.handle, avatar: '', text: src.text, likes: src.likes, reposts: src.reposts, replies: src.replies, time: src.time, images: [] }, ...pins].slice(0, 50);
      save(); ctx.emit('pinned', pins.length); renderView(); return;
    }
    const dot = e.target.closest('.bs-dot');
    if (dot) {
      const p = shown[+dot.dataset.i]; if (!p) return;
      ctx.emit('post', { uri: p.uri, url: p.url, likes: p.likes });
      tab = 'posts'; sort = 'new'; mediaOnly = false; minLikes = 0; query = ''; save(); renderView();
      const idx = shown.findIndex(x => x.uri === p.uri);
      const c = el.body.querySelector('#p-' + idx);
      if (c) { c.scrollIntoView && c.scrollIntoView({ block: 'start' }); c.classList.add('hl'); setTimeout(() => c.classList.remove('hl'), 1800); }
    }
  });
  el.recent.addEventListener('click', e => { const h = e.target.closest('[data-r]')?.dataset.r; if (h) { el.h.value = h; posts = []; profile = null; load(true); } });
  el.go.addEventListener('click', () => { posts = []; profile = null; load(true); });
  el.rf.addEventListener('click', () => load(false));
  el.h.addEventListener('keydown', e => { if (e.key === 'Enter') { posts = []; profile = null; load(true); } });
  ctx.onCleanup(ctx.on('handle', h => { if (h && h !== handle) { el.h.value = String(h); posts = []; profile = null; load(false); } }));
  ctx.onCleanup(ctx.onThemeChange(() => renderView()));
  ctx.onCleanup(ctx.onResume(() => load(false)));
  const timer = setInterval(() => load(false), 120000);
  ctx.onCleanup(() => clearInterval(timer));

  renderTabs(); renderBar(); renderRecent();
  await load(false);
}
