export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const BASE = 'https://mastodon.social';

  // ── State ──────────────────────────────────────────────────────────────────
  let view = ctx.state.view || 'posts'; // 'posts' | 'tags' | 'links'

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif;
  `;

  // ── Header / tab bar ───────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:10px 14px 0;
    flex-shrink:0;
  `;

  const logo = document.createElement('span');
  logo.textContent = '🐘';
  logo.style.fontSize = '18px';
  header.appendChild(logo);

  const title = document.createElement('span');
  title.textContent = 'Trending on mastodon.social';
  title.style.cssText = `font-weight:700; font-size:14px; flex:1; opacity:.9;`;
  header.appendChild(title);

  const tabs = document.createElement('div');
  tabs.style.cssText = `display:flex; gap:4px;`;

  const tabDefs = [
    { id: 'posts', label: '🔥 Posts' },
    { id: 'tags',  label: '# Tags' },
    { id: 'links', label: '🔗 Links' },
  ];

  function tabStyle(active) {
    return `
      border:none; cursor:pointer; border-radius:20px; font-size:12px;
      padding:4px 11px; font-weight:600; transition:all .15s;
      background:${active ? colors.accent : (dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.07)')};
      color:${active ? '#fff' : colors.text};
    `;
  }

  const tabBtns = {};
  tabDefs.forEach(({ id, label }) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = tabStyle(view === id);
    btn.addEventListener('click', () => switchView(id));
    tabs.appendChild(btn);
    tabBtns[id] = btn;
  });

  header.appendChild(tabs);
  ctx.mount.appendChild(header);

  // ── Scroll container ───────────────────────────────────────────────────────
  const scroller = document.createElement('div');
  scroller.style.cssText = `flex:1; overflow-y:auto; padding:10px 12px 14px;`;
  ctx.mount.appendChild(scroller);

  // ── Shared helpers ─────────────────────────────────────────────────────────
  function relativeTime(isoOrUnix) {
    const d = typeof isoOrUnix === 'number'
      ? new Date(isoOrUnix * 1000)
      : new Date(isoOrUnix);
    const s = Math.round((Date.now() - d) / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  }

  function fmt(n) {
    if (!n) return '0';
    if (n >= 1000) return (n/1000).toFixed(1) + 'k';
    return String(n);
  }

  function stripHtml(html) {
    const d = document.createElement('div');
    d.innerHTML = html;
    return d.textContent || '';
  }

  function card(extra) {
    const el = document.createElement('div');
    el.style.cssText = `
      background:${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};
      border:1px solid ${dark ? 'rgba(255,255,255,.08)' : 'rgba(0,0,0,.08)'};
      border-radius:12px; padding:12px; margin-bottom:8px; cursor:pointer;
      transition:background .12s;
    `;
    el.addEventListener('mouseenter', () => {
      el.style.background = dark ? 'rgba(255,255,255,.09)' : 'rgba(0,0,0,.07)';
    });
    el.addEventListener('mouseleave', () => {
      el.style.background = dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)';
    });
    if (extra) Object.assign(el.style, extra);
    return el;
  }

  function statChip(icon, value) {
    const s = document.createElement('span');
    s.style.cssText = `
      display:inline-flex; align-items:center; gap:3px;
      font-size:12px; opacity:.65;
    `;
    s.innerHTML = `${icon} ${fmt(value)}`;
    return s;
  }

  function showLoading(msg = 'Loading…') {
    scroller.innerHTML = `
      <div style="text-align:center;opacity:.5;padding:40px 0;font-size:14px;">${msg}</div>`;
  }

  function showError(msg) {
    scroller.innerHTML = `
      <div style="text-align:center;color:#e05;padding:40px 12px;font-size:13px;">⚠️ ${msg}</div>`;
  }

  // ── View: Posts ────────────────────────────────────────────────────────────
  async function loadPosts() {
    showLoading('Fetching trending posts…');
    const res = await ctx.data.http({
      url: `${BASE}/api/v1/trends/statuses?limit=40`,
      cacheSeconds: 120,
    });
    if (res.status !== 200) { showError(`HTTP ${res.status}`); return; }
    const posts = res.data;
    if (!posts || !posts.length) { showLoading('No trending posts right now.'); return; }

    scroller.innerHTML = '';
    posts.forEach(p => {
      const url = p.url;
      const author = p.account?.display_name || p.account?.username || 'Unknown';
      const handle = p.account?.acct ? `@${p.account.acct}` : '';
      const avatar = p.account?.avatar_static || p.account?.avatar;
      const content = stripHtml(p.content || '');
      const boosts = p.reblogs_count || 0;
      const favs = p.favourites_count || 0;
      const replies = p.replies_count || 0;
      const time = p.created_at ? relativeTime(p.created_at) : '';
      const media = p.media_attachments || [];
      const img = media.find(m => m.type === 'image' || m.type === 'gifv');

      const el = card();
      el.addEventListener('click', () => window.open(url, '_blank'));

      // Author row
      const authorRow = document.createElement('div');
      authorRow.style.cssText = `display:flex; align-items:center; gap:8px; margin-bottom:8px;`;

      if (avatar) {
        const av = document.createElement('img');
        av.src = ctx.image(avatar);
        av.style.cssText = `width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0;`;
        authorRow.appendChild(av);
      }

      const nameWrap = document.createElement('div');
      nameWrap.style.cssText = `flex:1; min-width:0;`;
      nameWrap.innerHTML = `
        <div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${author}</div>
        <div style="font-size:11px;opacity:.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${handle}</div>
      `;
      authorRow.appendChild(nameWrap);

      const timeEl = document.createElement('div');
      timeEl.textContent = time;
      timeEl.style.cssText = `font-size:11px;opacity:.45;white-space:nowrap;flex-shrink:0;`;
      authorRow.appendChild(timeEl);
      el.appendChild(authorRow);

      // Content
      if (content) {
        const body = document.createElement('div');
        body.textContent = content;
        body.style.cssText = `
          font-size:13px; line-height:1.5; margin-bottom:8px;
          display:-webkit-box; -webkit-line-clamp:5; -webkit-box-orient:vertical;
          overflow:hidden;
        `;
        el.appendChild(body);
      }

      // Optional image
      if (img) {
        const thumb = document.createElement('img');
        thumb.src = ctx.image(img.preview_url || img.url);
        thumb.style.cssText = `
          width:100%; max-height:180px; object-fit:cover;
          border-radius:8px; margin-bottom:8px; display:block;
        `;
        el.appendChild(thumb);
      }

      // Stats row
      const stats = document.createElement('div');
      stats.style.cssText = `display:flex; gap:14px;`;
      stats.appendChild(statChip('🔁', boosts));
      stats.appendChild(statChip('⭐', favs));
      stats.appendChild(statChip('💬', replies));
      el.appendChild(stats);

      scroller.appendChild(el);
    });
  }

  // ── View: Tags ─────────────────────────────────────────────────────────────
  async function loadTags() {
    showLoading('Fetching trending hashtags…');
    const res = await ctx.data.http({
      url: `${BASE}/api/v1/trends/tags?limit=20`,
      cacheSeconds: 120,
    });
    if (res.status !== 200) { showError(`HTTP ${res.status}`); return; }
    const tags = res.data;
    if (!tags || !tags.length) { showLoading('No trending tags right now.'); return; }

    scroller.innerHTML = '';

    // Find global max for bar scaling
    let globalMax = 1;
    tags.forEach(t => {
      (t.history || []).forEach(h => {
        globalMax = Math.max(globalMax, parseInt(h.uses) || 0);
      });
    });

    tags.forEach((t, i) => {
      const el = card();
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.gap = '12px';
      el.addEventListener('click', () => window.open(t.url, '_blank'));

      // Rank + name
      const left = document.createElement('div');
      left.style.cssText = `flex:1; min-width:0;`;

      const nameRow = document.createElement('div');
      nameRow.style.cssText = `display:flex; align-items:baseline; gap:6px; margin-bottom:4px;`;

      const rank = document.createElement('span');
      rank.textContent = `${i + 1}`;
      rank.style.cssText = `font-size:11px; opacity:.35; min-width:16px;`;
      nameRow.appendChild(rank);

      const name = document.createElement('span');
      name.textContent = `#${t.name}`;
      name.style.cssText = `font-weight:700; font-size:14px; color:${colors.accent};`;
      nameRow.appendChild(name);

      // Today's uses
      const todayUses = parseInt((t.history && t.history[0] && t.history[0].uses) || '0');
      const todayAccounts = parseInt((t.history && t.history[0] && t.history[0].accounts) || '0');
      const usesEl = document.createElement('span');
      usesEl.textContent = `${fmt(todayUses)} uses · ${fmt(todayAccounts)} accounts today`;
      usesEl.style.cssText = `font-size:11px; opacity:.5;`;
      nameRow.appendChild(usesEl);

      left.appendChild(nameRow);

      // Sparkline bar chart — 7 days, oldest→newest
      const history = (t.history || []).slice().reverse(); // oldest first
      const barWrap = document.createElement('div');
      barWrap.style.cssText = `display:flex; align-items:flex-end; gap:2px; height:28px;`;

      history.forEach(h => {
        const uses = parseInt(h.uses) || 0;
        const pct = globalMax > 0 ? (uses / globalMax) : 0;
        const bar = document.createElement('div');
        bar.style.cssText = `
          flex:1; border-radius:2px 2px 0 0; min-height:2px;
          height:${Math.max(2, Math.round(pct * 26))}px;
          background:${colors.accent}; opacity:${0.35 + pct * 0.65};
          transition:height .3s;
        `;
        bar.title = `${new Date(parseInt(h.day) * 1000).toLocaleDateString()}: ${h.uses} uses`;
        barWrap.appendChild(bar);
      });
      left.appendChild(barWrap);

      el.appendChild(left);
      scroller.appendChild(el);
    });

    // Legend
    const legend = document.createElement('div');
    legend.style.cssText = `font-size:10px;opacity:.35;text-align:right;margin-top:4px;`;
    legend.textContent = 'Bar = daily uses over past 7 days';
    scroller.appendChild(legend);
  }

  // ── View: Links ────────────────────────────────────────────────────────────
  async function loadLinks() {
    showLoading('Fetching trending links…');
    const res = await ctx.data.http({
      url: `${BASE}/api/v1/trends/links?limit=20`,
      cacheSeconds: 120,
    });
    if (res.status !== 200) { showError(`HTTP ${res.status}`); return; }
    const links = res.data;
    if (!links || !links.length) { showLoading('No trending links right now.'); return; }

    scroller.innerHTML = '';
    links.forEach(lnk => {
      const el = card();
      el.addEventListener('click', () => window.open(lnk.url, '_blank'));

      const inner = document.createElement('div');
      inner.style.cssText = `display:flex; gap:10px; align-items:flex-start;`;

      // Thumbnail
      if (lnk.image) {
        const thumb = document.createElement('img');
        thumb.src = ctx.image(lnk.image);
        thumb.style.cssText = `
          width:72px; height:52px; object-fit:cover; border-radius:6px;
          flex-shrink:0;
        `;
        inner.appendChild(thumb);
      }

      const right = document.createElement('div');
      right.style.cssText = `flex:1; min-width:0;`;

      // Provider
      if (lnk.provider_name) {
        const prov = document.createElement('div');
        prov.textContent = lnk.provider_name.toUpperCase();
        prov.style.cssText = `font-size:10px; opacity:.45; font-weight:600; margin-bottom:2px; letter-spacing:.04em;`;
        right.appendChild(prov);
      }

      // Title
      const titleEl = document.createElement('div');
      titleEl.textContent = lnk.title || lnk.url;
      titleEl.style.cssText = `
        font-weight:700; font-size:13px; line-height:1.35; margin-bottom:4px;
        display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
      `;
      right.appendChild(titleEl);

      // Description
      if (lnk.description) {
        const desc = document.createElement('div');
        desc.textContent = lnk.description;
        desc.style.cssText = `
          font-size:12px; opacity:.6; line-height:1.4;
          display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
          margin-bottom:5px;
        `;
        right.appendChild(desc);
      }

      // Stats row: shares today + author
      const meta = document.createElement('div');
      meta.style.cssText = `display:flex; align-items:center; gap:10px; flex-wrap:wrap;`;

      const todayUses = parseInt((lnk.history && lnk.history[0] && lnk.history[0].uses) || '0');
      const todayAccounts = parseInt((lnk.history && lnk.history[0] && lnk.history[0].accounts) || '0');
      const sharesEl = document.createElement('span');
      sharesEl.textContent = `${fmt(todayUses)} shares · ${fmt(todayAccounts)} accounts`;
      sharesEl.style.cssText = `font-size:11px; opacity:.5;`;
      meta.appendChild(sharesEl);

      const authorName = lnk.author_name || (lnk.authors && lnk.authors[0] && lnk.authors[0].name) || '';
      if (authorName) {
        const auth = document.createElement('span');
        auth.textContent = `by ${authorName}`;
        auth.style.cssText = `font-size:11px; opacity:.4;`;
        meta.appendChild(auth);
      }

      if (lnk.published_at) {
        const pub = document.createElement('span');
        pub.textContent = relativeTime(lnk.published_at);
        pub.style.cssText = `font-size:11px; opacity:.4; margin-left:auto;`;
        meta.appendChild(pub);
      }

      right.appendChild(meta);
      inner.appendChild(right);
      el.appendChild(inner);
      scroller.appendChild(el);
    });
  }

  // ── Switch view ────────────────────────────────────────────────────────────
  function switchView(v) {
    view = v;
    ctx.setState({ view });
    Object.entries(tabBtns).forEach(([id, btn]) => {
      btn.style.cssText = tabStyle(id === v);
    });
    if (v === 'posts') loadPosts();
    else if (v === 'tags') loadTags();
    else if (v === 'links') loadLinks();
  }

  // ── Theme reactivity ───────────────────────────────────────────────────────
  ctx.onThemeChange(() => switchView(view));

  // ── Initial load ───────────────────────────────────────────────────────────
  switchView(view);
}
