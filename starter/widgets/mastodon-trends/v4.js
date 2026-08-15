export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ── */
  const saved = ctx.state;
  let instance = saved.instance || 'mastodon.social';
  let activeTab = saved.tab || 'posts';          // 'posts' | 'tags' | 'links'
  let tagDrill = null;                            // { tag, posts, loading, error }

  /* ── root layout ── */
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;`;

  /* ── header ── */
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 14px 0;flex-shrink:0;flex-wrap:wrap;`;

  const title = document.createElement('span');
  title.textContent = '🐘 Mastodon Trends';
  title.style.cssText = `font-weight:700;font-size:15px;margin-right:4px;`;

  /* instance badge / editor */
  const badge = document.createElement('button');
  badge.style.cssText = `font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid ${colors.grid};background:${dark?'#1e2a1e':'#e8f5e9'};color:${colors.text};cursor:pointer;`;
  badge.title = 'Click to change instance';

  const instanceInput = document.createElement('input');
  instanceInput.style.cssText = `display:none;font-size:12px;padding:2px 6px;border-radius:4px;border:1px solid ${colors.accent};background:${colors.background};color:${colors.text};width:160px;`;

  const goBtn = document.createElement('button');
  goBtn.textContent = 'Go';
  goBtn.style.cssText = `display:none;font-size:12px;padding:2px 8px;border-radius:4px;border:none;background:${colors.accent};color:#fff;cursor:pointer;`;

  function updateBadge() { badge.textContent = `@${instance}`; }
  updateBadge();

  badge.onclick = () => {
    badge.style.display = 'none';
    instanceInput.style.display = '';
    goBtn.style.display = '';
    instanceInput.value = instance;
    instanceInput.focus();
  };

  function commitInstance() {
    const v = instanceInput.value.trim().replace(/^https?:\/\//,'').replace(/\/.*$/,'');
    if (!v) return;
    instance = v;
    ctx.setState({ instance, tab: activeTab });
    badge.style.display = '';
    instanceInput.style.display = 'none';
    goBtn.style.display = 'none';
    updateBadge();
    tagDrill = null;
    loadActive();
  }

  goBtn.onclick = commitInstance;
  instanceInput.addEventListener('keydown', e => { if (e.key === 'Enter') commitInstance(); if (e.key === 'Escape') { badge.style.display=''; instanceInput.style.display='none'; goBtn.style.display='none'; } });

  /* tabs */
  const tabs = document.createElement('div');
  tabs.style.cssText = `display:flex;gap:4px;margin-left:auto;`;

  const tabDefs = [
    { id: 'posts', label: '🔥 Posts' },
    { id: 'tags',  label: '# Tags' },
    { id: 'links', label: '🔗 Links' },
  ];

  const tabBtns = {};
  tabDefs.forEach(({ id, label }) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.dataset.tab = id;
    btn.style.cssText = `font-size:12px;padding:4px 10px;border-radius:20px;border:1px solid ${colors.grid};cursor:pointer;transition:background .15s;`;
    btn.onclick = () => {
      if (activeTab === id && !tagDrill) return;
      activeTab = id;
      tagDrill = null;
      ctx.setState({ instance, tab: activeTab });
      applyTabStyle();
      loadActive();
    };
    tabBtns[id] = btn;
    tabs.appendChild(btn);
  });

  function applyTabStyle() {
    Object.entries(tabBtns).forEach(([id, btn]) => {
      const active = id === activeTab && !tagDrill;
      btn.style.background = active ? colors.accent : colors.background;
      btn.style.color = active ? '#fff' : colors.text;
      btn.style.borderColor = active ? colors.accent : colors.grid;
    });
  }
  applyTabStyle();

  header.append(title, badge, instanceInput, goBtn, tabs);
  ctx.mount.appendChild(header);

  /* ── scroll body ── */
  const body = document.createElement('div');
  body.style.cssText = `flex:1;overflow-y:auto;padding:10px 14px 14px;`;
  ctx.mount.appendChild(body);

  function setBody(el) { body.innerHTML = ''; body.appendChild(el); }

  function loading() {
    const d = document.createElement('div');
    d.style.cssText = `color:${colors.grid};font-size:14px;padding:40px 0;text-align:center;`;
    d.textContent = 'Loading…';
    return d;
  }

  function errorMsg(msg) {
    const d = document.createElement('div');
    d.style.cssText = `color:#e57373;font-size:13px;padding:30px 0;text-align:center;line-height:1.6;`;
    d.textContent = msg;
    return d;
  }

  /* ── helpers ── */
  function rel(ts) {
    const s = Math.floor((Date.now()/1000) - ts);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s/60)}m`;
    if (s < 86400) return `${Math.floor(s/3600)}h`;
    return `${Math.floor(s/86400)}d`;
  }

  function stripHtml(html) {
    const t = document.createElement('div'); t.innerHTML = html; return t.textContent || '';
  }

  function num(n) {
    n = +n || 0;
    if (n >= 1000) return (n/1000).toFixed(1)+'k';
    return String(n);
  }

  /* ── POST CARD (shared between trending posts and tag-drill posts) ── */
  function postCard(p) {
    const card = document.createElement('a');
    card.href = p.url || '#';
    card.target = '_blank';
    card.rel = 'noopener';
    card.style.cssText = `display:block;text-decoration:none;color:inherit;background:${dark?'#1a1a2e':'#f9f9f9'};border:1px solid ${colors.grid};border-radius:10px;padding:12px;margin-bottom:10px;transition:border-color .15s;`;
    card.onmouseenter = () => card.style.borderColor = colors.accent;
    card.onmouseleave = () => card.style.borderColor = colors.grid;

    const top = document.createElement('div');
    top.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:6px;`;

    const avatarDiv = document.createElement('div');
    avatarDiv.style.cssText = `width:36px;height:36px;border-radius:50%;overflow:hidden;flex-shrink:0;background:${colors.grid};`;
    if (p.avatarUrl) {
      const img = document.createElement('img');
      img.src = ctx.image(p.avatarUrl);
      img.style.cssText = `width:100%;height:100%;object-fit:cover;`;
      avatarDiv.appendChild(img);
    }

    const meta = document.createElement('div');
    meta.style.cssText = `flex:1;min-width:0;`;
    meta.innerHTML = `<div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(p.author||'Unknown')}</div><div style="font-size:11px;color:${colors.grid};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">@${escHtml(p.handle||'')} · ${rel(p.createdAt)}</div>`;

    top.append(avatarDiv, meta);

    const content = document.createElement('div');
    content.style.cssText = `font-size:13px;line-height:1.5;overflow:hidden;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;margin-bottom:8px;`;
    content.textContent = stripHtml(p.text || '');

    const metrics = document.createElement('div');
    metrics.style.cssText = `display:flex;gap:16px;font-size:12px;color:${colors.grid};`;
    metrics.innerHTML = `<span>🔁 ${num(p.metrics?.reposts)}</span><span>⭐ ${num(p.metrics?.likes)}</span><span>💬 ${num(p.metrics?.replies)}</span>`;

    card.append(top, content, metrics);

    if (p.media && p.media.length) {
      const img = document.createElement('img');
      img.src = ctx.image(p.media[0]);
      img.style.cssText = `width:100%;max-height:180px;object-fit:cover;border-radius:6px;margin-bottom:8px;display:block;`;
      card.insertBefore(img, content);
    }

    return card;
  }

  function escHtml(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

  /* ── LOAD POSTS ── */
  async function loadPosts() {
    setBody(loading());
    try {
      const url = `https://${instance}/api/v1/trends/statuses?limit=40`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (r.status !== 200) { setBody(errorMsg(`${instance} returned ${r.status}. Try another instance.`)); return; }
      const posts = r.data;
      if (!Array.isArray(posts) || !posts.length) { setBody(errorMsg('No trending posts right now.')); return; }

      const frag = document.createDocumentFragment();
      posts.forEach(p => {
        const status = p.reblog || p;
        const sp = {
          author: status.account?.display_name || status.account?.username,
          handle: status.account?.acct,
          avatarUrl: status.account?.avatar,
          text: status.content,
          url: status.url,
          createdAt: Math.floor(new Date(status.created_at).getTime()/1000),
          metrics: { reposts: p.reblogs_count, likes: p.favourites_count, replies: p.replies_count },
          media: (status.media_attachments||[]).filter(a=>a.type==='image'||a.type==='gifv').map(a=>a.preview_url||a.url),
        };
        frag.appendChild(postCard(sp));
      });
      setBody(frag);
    } catch(e) { setBody(errorMsg(`Error: ${e.message}`)); }
  }

  /* ── LOAD TAGS ── */
  async function loadTags() {
    setBody(loading());
    try {
      const url = `https://${instance}/api/v1/trends/tags?limit=20`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (r.status !== 200) { setBody(errorMsg(`${instance} returned ${r.status}. Try another instance.`)); return; }
      const tags = r.data;
      if (!Array.isArray(tags) || !tags.length) { setBody(errorMsg('No trending tags right now.')); return; }

      /* global peak across all tags & all days */
      let peak = 1;
      tags.forEach(t => (t.history||[]).forEach(h => { if (+h.uses > peak) peak = +h.uses; }));

      const frag = document.createDocumentFragment();
      tags.forEach((t, i) => {
        const row = document.createElement('div');
        row.style.cssText = `display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid ${colors.grid};border-radius:10px;margin-bottom:8px;cursor:pointer;transition:border-color .15s,background .15s;`;
        row.onmouseenter = () => { row.style.borderColor = colors.accent; row.style.background = dark?'#1a2a3a':'#f0f7ff'; };
        row.onmouseleave = () => { row.style.borderColor = colors.grid; row.style.background = 'transparent'; };

        const rank = document.createElement('span');
        rank.style.cssText = `font-size:13px;color:${colors.grid};width:22px;text-align:right;flex-shrink:0;`;
        rank.textContent = `${i+1}`;

        const info = document.createElement('div');
        info.style.cssText = `flex:1;min-width:0;`;
        const tagName = document.createElement('div');
        tagName.style.cssText = `font-weight:700;font-size:14px;color:${colors.accent};`;
        tagName.textContent = `#${t.name}`;
        const counts = document.createElement('div');
        counts.style.cssText = `font-size:11px;color:${colors.grid};margin-top:2px;`;
        const today = t.history?.[0];
        counts.textContent = today ? `${num(today.uses)} posts · ${num(today.accounts)} accounts today` : '';
        info.append(tagName, counts);

        /* mini bar chart — last 7 days, oldest→newest */
        const bars = document.createElement('div');
        bars.style.cssText = `display:flex;align-items:flex-end;gap:2px;height:28px;flex-shrink:0;`;
        const hist = [...(t.history||[])].reverse().slice(0,7);
        hist.forEach(h => {
          const bar = document.createElement('div');
          const pct = Math.max(2, Math.round((+h.uses / peak) * 100));
          bar.style.cssText = `width:7px;height:${pct}%;background:${colors.accent};border-radius:2px 2px 0 0;opacity:0.8;`;
          bar.title = `${h.uses} posts`;
          bars.appendChild(bar);
        });

        const arrow = document.createElement('span');
        arrow.style.cssText = `font-size:16px;color:${colors.grid};flex-shrink:0;`;
        arrow.textContent = '›';

        row.append(rank, info, bars, arrow);

        row.onclick = () => drillTag(t.name);

        frag.appendChild(row);
      });
      setBody(frag);
    } catch(e) { setBody(errorMsg(`Error: ${e.message}`)); }
  }

  /* ── TAG DRILL ── */
  async function drillTag(tag) {
    tagDrill = { tag };
    applyTabStyle();  // de-highlight tags tab to signal we're in a sub-view
    setBody(loading());
    try {
      const url = `https://${instance}/api/v1/timelines/tag/${encodeURIComponent(tag)}?limit=40`;
      const r = await ctx.data.http({ url, cacheSeconds: 30 });
      if (r.status !== 200) { setBody(buildDrillError(tag, `${instance} returned ${r.status}`)); return; }
      const posts = r.data;
      renderDrill(tag, Array.isArray(posts) ? posts : []);
    } catch(e) { setBody(buildDrillError(tag, e.message)); }
  }

  function buildDrillError(tag, msg) {
    const wrap = document.createElement('div');
    wrap.appendChild(backBar(tag));
    wrap.appendChild(errorMsg(msg));
    return wrap;
  }

  function backBar(tag) {
    const bar = document.createElement('div');
    bar.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:12px;`;

    const backBtn = document.createElement('button');
    backBtn.style.cssText = `font-size:12px;padding:4px 10px;border-radius:20px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};cursor:pointer;display:flex;align-items:center;gap:4px;`;
    backBtn.innerHTML = `‹ Back to Tags`;
    backBtn.onclick = () => { tagDrill = null; applyTabStyle(); loadTags(); };

    const heading = document.createElement('span');
    heading.style.cssText = `font-size:15px;font-weight:700;color:${colors.accent};`;
    heading.textContent = `#${tag}`;

    const from = document.createElement('span');
    from.style.cssText = `font-size:11px;color:${colors.grid};margin-left:auto;`;
    from.textContent = instance;

    bar.append(backBtn, heading, from);
    return bar;
  }

  function renderDrill(tag, posts) {
    const wrap = document.createElement('div');
    wrap.appendChild(backBar(tag));

    if (!posts.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `color:${colors.grid};text-align:center;padding:30px 0;font-size:14px;`;
      empty.textContent = 'No posts found for this tag.';
      wrap.appendChild(empty);
    } else {
      posts.forEach(p => {
        const status = p.reblog || p;
        const sp = {
          author: status.account?.display_name || status.account?.username,
          handle: status.account?.acct,
          avatarUrl: status.account?.avatar,
          text: status.content,
          url: status.url,
          createdAt: Math.floor(new Date(status.created_at).getTime()/1000),
          metrics: { reposts: p.reblogs_count, likes: p.favourites_count, replies: p.replies_count },
          media: (status.media_attachments||[]).filter(a=>a.type==='image'||a.type==='gifv').map(a=>a.preview_url||a.url),
        };
        wrap.appendChild(postCard(sp));
      });
    }
    setBody(wrap);
  }

  /* ── LOAD LINKS ── */
  async function loadLinks() {
    setBody(loading());
    try {
      const url = `https://${instance}/api/v1/trends/links?limit=20`;
      const r = await ctx.data.http({ url, cacheSeconds: 60 });
      if (r.status !== 200) { setBody(errorMsg(`${instance} returned ${r.status}. Try another instance.`)); return; }
      const links = r.data;
      if (!Array.isArray(links) || !links.length) { setBody(errorMsg('No trending links right now.')); return; }

      const frag = document.createDocumentFragment();
      links.forEach(lk => {
        const card = document.createElement('a');
        card.href = lk.url || '#';
        card.target = '_blank';
        card.rel = 'noopener';
        card.style.cssText = `display:flex;gap:10px;text-decoration:none;color:inherit;background:${dark?'#1a1a2e':'#f9f9f9'};border:1px solid ${colors.grid};border-radius:10px;padding:10px;margin-bottom:10px;transition:border-color .15s;`;
        card.onmouseenter = () => card.style.borderColor = colors.accent;
        card.onmouseleave = () => card.style.borderColor = colors.grid;

        if (lk.image) {
          const thumb = document.createElement('img');
          thumb.src = ctx.image(lk.image);
          thumb.style.cssText = `width:80px;height:64px;object-fit:cover;border-radius:6px;flex-shrink:0;`;
          card.appendChild(thumb);
        }

        const info = document.createElement('div');
        info.style.cssText = `flex:1;min-width:0;`;

        const pub = document.createElement('div');
        pub.style.cssText = `font-size:10px;color:${colors.grid};text-transform:uppercase;letter-spacing:.5px;margin-bottom:2px;`;
        pub.textContent = lk.provider_name || new URL(lk.url||'https://x').hostname;

        const ttl = document.createElement('div');
        ttl.style.cssText = `font-weight:700;font-size:13px;line-height:1.3;margin-bottom:3px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;`;
        ttl.textContent = lk.title || '';

        const desc = document.createElement('div');
        desc.style.cssText = `font-size:12px;color:${colors.grid};overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;`;
        desc.textContent = lk.description || '';

        const meta2 = document.createElement('div');
        meta2.style.cssText = `font-size:11px;color:${colors.grid};margin-top:4px;`;
        meta2.textContent = [lk.author_name, lk.shares_count ? `${num(lk.shares_count)} shares` : ''].filter(Boolean).join(' · ');

        info.append(pub, ttl, desc, meta2);
        card.appendChild(info);
        frag.appendChild(card);
      });
      setBody(frag);
    } catch(e) { setBody(errorMsg(`Error: ${e.message}`)); }
  }

  /* ── router ── */
  function loadActive() {
    if (activeTab === 'posts') loadPosts();
    else if (activeTab === 'tags') loadTags();
    else if (activeTab === 'links') loadLinks();
  }

  loadActive();
}
