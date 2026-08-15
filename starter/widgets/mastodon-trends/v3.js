export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── persisted state ──────────────────────────────────────────────
  let instance = ctx.state.instance || 'mastodon.social';
  let activeTab = ctx.state.tab || 'posts';

  // ── root layout ──────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .mast-header{display:flex;flex-direction:column;gap:6px;padding:10px 12px 0;flex-shrink:0;}
      .mast-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
      .mast-logo{font-size:18px;}
      .mast-title{font-weight:700;font-size:15px;flex:1;min-width:0;}
      .mast-instance-badge{font-size:11px;color:${colors.accent};background:${colors.accent}22;border-radius:20px;padding:2px 8px;white-space:nowrap;cursor:pointer;border:1px solid ${colors.accent}55;transition:background .15s;}
      .mast-instance-badge:hover{background:${colors.accent}44;}
      .mast-instance-form{display:none;align-items:center;gap:6px;flex-wrap:wrap;}
      .mast-instance-form.open{display:flex;}
      .mast-input{background:${dark?'#1e2028':'#f0f2f5'};border:1px solid ${colors.grid};border-radius:8px;color:${colors.text};font-size:13px;padding:5px 10px;outline:none;flex:1;min-width:120px;max-width:220px;}
      .mast-input:focus{border-color:${colors.accent};}
      .mast-btn{background:${colors.accent};color:#fff;border:none;border-radius:8px;padding:5px 12px;font-size:13px;cursor:pointer;white-space:nowrap;}
      .mast-btn:hover{opacity:.85;}
      .mast-cancel{background:transparent;border:1px solid ${colors.grid};color:${colors.text};border-radius:8px;padding:5px 10px;font-size:13px;cursor:pointer;}
      .mast-tabs{display:flex;gap:4px;padding:6px 12px 0;}
      .mast-tab{background:transparent;border:none;cursor:pointer;font-size:13px;font-weight:600;padding:5px 12px;border-radius:20px;color:${colors.text};opacity:.55;transition:all .15s;}
      .mast-tab.active{background:${colors.accent};color:#fff;opacity:1;}
      .mast-tab:hover:not(.active){opacity:.8;background:${colors.accent}22;}
      .mast-scroll{flex:1;overflow-y:auto;padding:10px 12px 12px;}
      .mast-scroll::-webkit-scrollbar{width:4px;}
      .mast-scroll::-webkit-scrollbar-thumb{background:${colors.grid};border-radius:2px;}

      /* post cards */
      .post-card{background:${dark?'#1a1d27':'#f7f8fc'};border:1px solid ${colors.grid}22;border-radius:12px;padding:12px;margin-bottom:8px;cursor:pointer;transition:background .15s;text-decoration:none;display:block;color:inherit;}
      .post-card:hover{background:${dark?'#21253a':'#eef0f8'};}
      .post-meta{display:flex;align-items:center;gap:8px;margin-bottom:6px;}
      .post-avatar{width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0;}
      .post-author{font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .post-handle{font-size:11px;opacity:.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .post-time{font-size:11px;opacity:.4;margin-left:auto;white-space:nowrap;}
      .post-content{font-size:13px;line-height:1.5;overflow:hidden;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;}
      .post-media{margin-top:8px;border-radius:8px;width:100%;max-height:160px;object-fit:cover;}
      .post-stats{display:flex;gap:12px;margin-top:8px;font-size:12px;opacity:.6;}
      .post-stat{display:flex;align-items:center;gap:3px;}

      /* tag cards */
      .tag-card{background:${dark?'#1a1d27':'#f7f8fc'};border:1px solid ${colors.grid}22;border-radius:12px;padding:10px 14px;margin-bottom:8px;display:flex;align-items:center;gap:12px;text-decoration:none;color:inherit;cursor:pointer;transition:background .15s;}
      .tag-card:hover{background:${dark?'#21253a':'#eef0f8'};}
      .tag-rank{font-size:12px;font-weight:700;opacity:.35;width:18px;text-align:right;flex-shrink:0;}
      .tag-info{flex:1;min-width:0;}
      .tag-name{font-weight:700;font-size:14px;color:${colors.accent};}
      .tag-counts{font-size:11px;opacity:.55;margin-top:1px;}
      .tag-bars{display:flex;align-items:flex-end;gap:2px;height:28px;flex-shrink:0;}
      .tag-bar{width:8px;border-radius:2px 2px 0 0;background:${colors.accent};opacity:.7;min-height:2px;}

      /* link cards */
      .link-card{background:${dark?'#1a1d27':'#f7f8fc'};border:1px solid ${colors.grid}22;border-radius:12px;margin-bottom:8px;overflow:hidden;cursor:pointer;text-decoration:none;color:inherit;display:block;transition:background .15s;}
      .link-card:hover{background:${dark?'#21253a':'#eef0f8'};}
      .link-img{width:100%;height:130px;object-fit:cover;display:block;}
      .link-body{padding:10px 12px;}
      .link-provider{font-size:11px;color:${colors.accent};font-weight:600;text-transform:uppercase;letter-spacing:.04em;margin-bottom:3px;}
      .link-title{font-weight:700;font-size:13px;line-height:1.4;margin-bottom:4px;}
      .link-desc{font-size:12px;opacity:.6;line-height:1.4;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;}
      .link-footer{display:flex;align-items:center;justify-content:space-between;margin-top:6px;font-size:11px;opacity:.5;}

      /* states */
      .mast-loading{text-align:center;padding:40px 20px;opacity:.5;font-size:14px;}
      .mast-error{text-align:center;padding:30px 20px;font-size:13px;color:#e66;line-height:1.5;}
    </style>
    <div class="mast-header">
      <div class="mast-top">
        <span class="mast-logo">🐘</span>
        <div class="mast-title">Trending on Mastodon</div>
        <div class="mast-instance-badge" id="badge">@<span id="badge-text"></span></div>
      </div>
      <div class="mast-instance-form" id="inst-form">
        <input class="mast-input" id="inst-input" placeholder="e.g. fosstodon.org" spellcheck="false"/>
        <button class="mast-btn" id="inst-go">Go</button>
        <button class="mast-cancel" id="inst-cancel">Cancel</button>
      </div>
    </div>
    <div class="mast-tabs">
      <button class="mast-tab" data-tab="posts">📝 Posts</button>
      <button class="mast-tab" data-tab="tags"># Tags</button>
      <button class="mast-tab" data-tab="links">🔗 Links</button>
    </div>
    <div class="mast-scroll" id="scroll-area">
      <div class="mast-loading" id="loading">Loading…</div>
    </div>
  `;

  const badge      = ctx.mount.querySelector('#badge');
  const badgeText  = ctx.mount.querySelector('#badge-text');
  const instForm   = ctx.mount.querySelector('#inst-form');
  const instInput  = ctx.mount.querySelector('#inst-input');
  const instGo     = ctx.mount.querySelector('#inst-go');
  const instCancel = ctx.mount.querySelector('#inst-cancel');
  const scrollArea = ctx.mount.querySelector('#scroll-area');
  const loading    = ctx.mount.querySelector('#loading');
  const tabs       = ctx.mount.querySelectorAll('.mast-tab');

  // ── helpers ───────────────────────────────────────────────────────
  const stripHtml = h => {
    const d = document.createElement('div'); d.innerHTML = h; return d.textContent || '';
  };
  const relTime = iso => {
    const s = Math.floor((Date.now() - new Date(iso)) / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s/60)}m`;
    if (s < 86400) return `${Math.floor(s/3600)}h`;
    return `${Math.floor(s/86400)}d`;
  };
  const fmtNum = n => n >= 1000 ? (n/1000).toFixed(1)+'k' : String(n);

  // ── instance badge + edit ─────────────────────────────────────────
  const setBadge = () => { badgeText.textContent = instance; };
  setBadge();

  badge.addEventListener('click', () => {
    instForm.classList.add('open');
    instInput.value = instance;
    instInput.focus();
    badge.style.display = 'none';
  });
  const closeForm = () => {
    instForm.classList.remove('open');
    badge.style.display = '';
  };
  instCancel.addEventListener('click', closeForm);
  const applyInstance = async () => {
    const val = instInput.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*/, '');
    if (!val) return;
    if (val === instance) { closeForm(); return; }
    instance = val;
    ctx.setState({ instance, tab: activeTab });
    setBadge();
    closeForm();
    await loadData();
  };
  instGo.addEventListener('click', applyInstance);
  instInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyInstance(); } });

  // ── tabs ──────────────────────────────────────────────────────────
  const setActiveTab = tab => {
    activeTab = tab;
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  };
  setActiveTab(activeTab);
  tabs.forEach(t => t.addEventListener('click', async () => {
    if (t.dataset.tab === activeTab) return;
    ctx.setState({ instance, tab: t.dataset.tab });
    setActiveTab(t.dataset.tab);
    await loadData();
  }));

  // ── render helpers ────────────────────────────────────────────────
  const renderPosts = posts => {
    if (!posts.length) { scrollArea.innerHTML = `<div class="mast-loading">No trending posts found.</div>`; return; }
    scrollArea.innerHTML = '';
    posts.forEach(p => {
      const card = document.createElement('a');
      card.className = 'post-card';
      card.href = p.url || '#';
      card.target = '_blank';
      card.rel = 'noopener';
      const acct = p.account || {};
      const avatar = acct.avatar_static || acct.avatar || '';
      const name   = acct.display_name || acct.username || 'Unknown';
      const handle = acct.acct ? `@${acct.acct}` : '';
      const time   = p.created_at ? relTime(p.created_at) : '';
      const text   = stripHtml(p.content || '');
      const boosts = p.reblogs_count || 0;
      const favs   = p.favourites_count || 0;
      const replies= p.replies_count || 0;
      const media  = (p.media_attachments || []).find(m => m.type === 'image' || m.type === 'gifv');
      card.innerHTML = `
        <div class="post-meta">
          ${avatar ? `<img class="post-avatar" src="${ctx.image(avatar)}" alt="" loading="lazy"/>` : `<div class="post-avatar" style="background:${colors.accent}44;display:flex;align-items:center;justify-content:center;font-size:16px;">🐘</div>`}
          <div style="min-width:0;flex:1;">
            <div class="post-author">${name}</div>
            <div class="post-handle">${handle}</div>
          </div>
          <div class="post-time">${time}</div>
        </div>
        <div class="post-content">${text}</div>
        ${media ? `<img class="post-media" src="${ctx.image(media.preview_url || media.url)}" alt="" loading="lazy"/>` : ''}
        <div class="post-stats">
          <span class="post-stat">🔁 ${fmtNum(boosts)}</span>
          <span class="post-stat">⭐ ${fmtNum(favs)}</span>
          <span class="post-stat">💬 ${fmtNum(replies)}</span>
        </div>`;
      scrollArea.appendChild(card);
    });
  };

  const renderTags = (tags, globalPeak) => {
    if (!tags.length) { scrollArea.innerHTML = `<div class="mast-loading">No trending tags found.</div>`; return; }
    scrollArea.innerHTML = '';
    tags.forEach((tag, i) => {
      const hist = (tag.history || []).slice().reverse(); // oldest → newest
      const todayUses = parseInt((tag.history || [])[0]?.uses || '0');
      const todayAccts = parseInt((tag.history || [])[0]?.accounts || '0');
      const bars = hist.map(h => parseInt(h.uses || '0'));
      const barsHtml = bars.map(v => {
        const pct = globalPeak > 0 ? Math.max(2, Math.round((v / globalPeak) * 28)) : 2;
        return `<div class="tag-bar" style="height:${pct}px;opacity:${v>0?.85:.2};"></div>`;
      }).join('');
      const card = document.createElement('a');
      card.className = 'tag-card';
      card.href = tag.url || `https://${instance}/tags/${tag.name}`;
      card.target = '_blank'; card.rel = 'noopener';
      card.innerHTML = `
        <div class="tag-rank">${i+1}</div>
        <div class="tag-info">
          <div class="tag-name">#${tag.name}</div>
          <div class="tag-counts">${fmtNum(todayUses)} uses · ${fmtNum(todayAccts)} accounts today</div>
        </div>
        <div class="tag-bars">${barsHtml}</div>`;
      scrollArea.appendChild(card);
    });
  };

  const renderLinks = links => {
    if (!links.length) { scrollArea.innerHTML = `<div class="mast-loading">No trending links found.</div>`; return; }
    scrollArea.innerHTML = '';
    links.forEach(link => {
      const shares = (link.history || []).reduce((s, h) => s + parseInt(h.uses || '0'), 0);
      const pub = link.published_at ? relTime(link.published_at) : null;
      const card = document.createElement('a');
      card.className = 'link-card';
      card.href = link.url;
      card.target = '_blank'; card.rel = 'noopener';
      const imgHtml = link.image
        ? `<img class="link-img" src="${ctx.image(link.image)}" alt="" loading="lazy"/>`
        : '';
      const author = link.author_name || (link.authors || [])[0]?.name || '';
      card.innerHTML = `
        ${imgHtml}
        <div class="link-body">
          <div class="link-provider">${link.provider_name || new URL(link.url).hostname}</div>
          <div class="link-title">${link.title || link.url}</div>
          ${link.description ? `<div class="link-desc">${link.description}</div>` : ''}
          <div class="link-footer">
            <span>${author ? `By ${author}` : ''}</span>
            <span>${fmtNum(shares)} shares${pub ? ` · ${pub} ago` : ''}</span>
          </div>
        </div>`;
      scrollArea.appendChild(card);
    });
  };

  // ── data fetching ─────────────────────────────────────────────────
  async function loadData() {
    scrollArea.innerHTML = `<div class="mast-loading">Loading from ${instance}…</div>`;
    const base = `https://${instance}/api/v1/trends`;
    try {
      if (activeTab === 'posts') {
        const res = await ctx.data.http({ url: `${base}/statuses?limit=40`, cacheSeconds: 60 });
        if (res.status !== 200) throw new Error(`${instance} returned ${res.status}`);
        renderPosts(Array.isArray(res.data) ? res.data : []);
      } else if (activeTab === 'tags') {
        const res = await ctx.data.http({ url: `${base}/tags?limit=20`, cacheSeconds: 60 });
        if (res.status !== 200) throw new Error(`${instance} returned ${res.status}`);
        const tags = Array.isArray(res.data) ? res.data : [];
        // compute global peak across all tags & all days for bar scaling
        let globalPeak = 1;
        tags.forEach(tag => (tag.history || []).forEach(h => {
          const v = parseInt(h.uses || '0');
          if (v > globalPeak) globalPeak = v;
        }));
        renderTags(tags, globalPeak);
      } else {
        const res = await ctx.data.http({ url: `${base}/links?limit=20`, cacheSeconds: 60 });
        if (res.status !== 200) throw new Error(`${instance} returned ${res.status}`);
        renderLinks(Array.isArray(res.data) ? res.data : []);
      }
    } catch (err) {
      scrollArea.innerHTML = `<div class="mast-error">
        ⚠️ Could not load from <strong>${instance}</strong><br>
        <small>${err.message}</small><br><br>
        <span style="opacity:.6">Try another instance (click the badge above)</span>
      </div>`;
    }
  }

  await loadData();
}
