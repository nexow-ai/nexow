export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────────
  const saved = ctx.state;
  let activeTab    = saved.activeTab    || 'feed';       // 'feed' | 'list'
  let feedMode     = saved.feedMode     || 'latest';     // 'latest' | 'top'
  let tagFilter    = saved.tagFilter    || '';
  let density      = saved.density      || 'comfortable'; // 'compact' | 'comfortable'

  // ── Root styles ──────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --bg: ${colors.background};
      --text: ${colors.text};
      --accent: ${colors.accent};
      --grid: ${colors.grid};
      --up: ${colors.up};
      --down: ${colors.down};
      --radius: 10px;
      --card-bg: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'};
      --card-hover: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.055)'};
      --border: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.10)'};
      --muted: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
      --tag-bg: ${dark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.07)'};
    }
    body, html { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; }

    #root { display:flex; flex-direction:column; height:100%; overflow:hidden; background:var(--bg); color:var(--text); font-size:14px; }

    /* ── toolbar ── */
    #toolbar { display:flex; align-items:center; gap:8px; padding:10px 12px 8px; flex-shrink:0; flex-wrap:wrap; border-bottom:1px solid var(--border); }
    .tab-btn { padding:5px 13px; border-radius:20px; border:1px solid var(--border); background:transparent; color:var(--muted); cursor:pointer; font-size:13px; font-weight:500; transition:all .15s; white-space:nowrap; }
    .tab-btn.active { background:var(--accent); color:#fff; border-color:var(--accent); }
    .sep { flex:1; }
    .mode-group { display:flex; border:1px solid var(--border); border-radius:20px; overflow:hidden; }
    .mode-btn { padding:4px 11px; background:transparent; color:var(--muted); border:none; cursor:pointer; font-size:12px; font-weight:500; transition:all .15s; white-space:nowrap; }
    .mode-btn.active { background:var(--accent); color:#fff; }
    .density-btn { padding:5px 10px; border-radius:20px; border:1px solid var(--border); background:transparent; color:var(--muted); cursor:pointer; font-size:12px; font-weight:500; transition:all .15s; white-space:nowrap; }
    .density-btn.active { background:var(--grid); color:var(--text); }
    .refresh-btn { width:30px; height:30px; border-radius:50%; border:1px solid var(--border); background:transparent; color:var(--muted); cursor:pointer; font-size:14px; display:flex; align-items:center; justify-content:center; transition:all .15s; }
    .refresh-btn:hover { color:var(--text); border-color:var(--accent); }

    /* ── tag input ── */
    #tag-row { display:flex; align-items:center; gap:6px; padding:7px 12px 6px; flex-shrink:0; border-bottom:1px solid var(--border); }
    #tag-wrap { display:flex; align-items:center; gap:6px; flex:1; background:var(--card-bg); border:1px solid var(--border); border-radius:20px; padding:4px 10px; }
    #tag-input { flex:1; background:transparent; border:none; outline:none; color:var(--text); font-size:13px; min-width:60px; }
    #tag-input::placeholder { color:var(--muted); }
    .tag-clear { background:none; border:none; color:var(--muted); cursor:pointer; font-size:15px; line-height:1; padding:0; }
    .tag-hint { font-size:11px; color:var(--muted); white-space:nowrap; }

    /* ── badge ── */
    .badge { display:inline-flex; align-items:center; justify-content:center; background:var(--accent); color:#fff; border-radius:10px; font-size:10px; font-weight:700; min-width:16px; height:16px; padding:0 4px; margin-left:4px; vertical-align:middle; }

    /* ── scroll area ── */
    #scroll { flex:1; overflow-y:auto; padding:10px 12px 14px; display:flex; flex-direction:column; gap:0; }
    #scroll::-webkit-scrollbar { width:5px; }
    #scroll::-webkit-scrollbar-track { background:transparent; }
    #scroll::-webkit-scrollbar-thumb { background:var(--border); border-radius:3px; }

    /* ── cards (comfortable) ── */
    .card {
      display:flex; flex-direction:column;
      background:var(--card-bg); border:1px solid var(--border);
      border-radius:var(--radius); overflow:hidden;
      transition:background .15s; cursor:pointer;
      margin-bottom:10px;
      text-decoration:none; color:inherit;
    }
    .card:hover { background:var(--card-hover); }
    .card-cover { width:100%; aspect-ratio:1.91/1; object-fit:cover; display:block; flex-shrink:0; }
    .card-body { padding:11px 13px 10px; display:flex; flex-direction:column; gap:6px; flex:1; }
    .card-title { font-size:15px; font-weight:650; line-height:1.35; color:var(--text); }
    .card-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:11.5px; color:var(--muted); }
    .card-meta-sep { opacity:.4; }
    .card-tags { display:flex; flex-wrap:wrap; gap:4px; }
    .tag-chip { padding:2px 8px; border-radius:12px; background:var(--tag-bg); color:var(--muted); font-size:11px; font-weight:500; cursor:pointer; border:none; transition:background .15s; }
    .tag-chip:hover { background:var(--accent); color:#fff; }
    .card-footer { display:flex; align-items:center; gap:10px; margin-top:2px; }
    .card-stat { display:flex; align-items:center; gap:3px; font-size:12px; color:var(--muted); }
    .card-actions { margin-left:auto; display:flex; gap:6px; }
    .save-btn { padding:3px 9px; border-radius:12px; border:1px solid var(--border); background:transparent; color:var(--muted); cursor:pointer; font-size:11px; font-weight:500; transition:all .15s; white-space:nowrap; }
    .save-btn:hover, .save-btn.saved { background:var(--accent); color:#fff; border-color:var(--accent); }

    /* ── compact override ── */
    .compact .card { flex-direction:row; margin-bottom:6px; }
    .compact .card-cover { width:90px; aspect-ratio:unset; height:auto; min-height:70px; border-radius:0; }
    .compact .card-body { padding:8px 10px; gap:4px; }
    .compact .card-title { font-size:13px; }
    .compact .card-meta { font-size:11px; }
    .compact .card-tags { gap:3px; }
    .compact .tag-chip { font-size:10px; padding:1px 6px; }
    .compact .card-stat { font-size:11px; }

    /* ── reading list items ── */
    .rl-item { display:flex; gap:10px; background:var(--card-bg); border:1px solid var(--border); border-radius:var(--radius); overflow:hidden; margin-bottom:8px; align-items:stretch; }
    .rl-cover { width:80px; object-fit:cover; display:block; flex-shrink:0; }
    .rl-body { flex:1; padding:9px 11px 8px; display:flex; flex-direction:column; gap:5px; min-width:0; }
    .rl-title { font-size:13.5px; font-weight:600; line-height:1.3; color:var(--text); text-decoration:none; }
    .rl-title:hover { text-decoration:underline; }
    .rl-title.read { opacity:0.5; text-decoration:line-through; }
    .rl-meta { font-size:11px; color:var(--muted); }
    .rl-footer { display:flex; align-items:center; gap:6px; margin-top:auto; flex-wrap:wrap; }
    .rl-btn { padding:2px 8px; border-radius:10px; border:1px solid var(--border); background:transparent; color:var(--muted); cursor:pointer; font-size:11px; font-weight:500; transition:all .15s; white-space:nowrap; }
    .rl-btn.read-btn.done { background:var(--up); color:#fff; border-color:var(--up); }
    .rl-btn.remove-btn:hover { background:var(--down); color:#fff; border-color:var(--down); }

    /* ── states ── */
    .center-msg { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; height:100%; color:var(--muted); font-size:14px; text-align:center; padding:24px; }
    .spinner { width:28px; height:28px; border:3px solid var(--border); border-top-color:var(--accent); border-radius:50%; animation:spin .7s linear infinite; }
    @keyframes spin { to { transform:rotate(360deg); } }
  `;
  document.head.appendChild(style);

  // ── DOM ──────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'root';

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.id = 'toolbar';

  const feedTab = mkBtn('📰 Feed', 'tab-btn', () => switchTab('feed'));
  const listTab = mkBtn('🔖 Reading List', 'tab-btn', () => switchTab('list'));

  const sep = document.createElement('div');
  sep.className = 'sep';

  const modeGroup = document.createElement('div');
  modeGroup.className = 'mode-group';
  const latestBtn = mkBtn('Latest', 'mode-btn', () => setMode('latest'));
  const topBtn    = mkBtn('Top Week', 'mode-btn', () => setMode('top'));
  modeGroup.append(latestBtn, topBtn);

  const comfortBtn = mkBtn('▣ Comfortable', 'density-btn', () => setDensity('comfortable'));
  const compactBtn  = mkBtn('☰ Compact', 'density-btn', () => setDensity('compact'));

  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'refresh-btn';
  refreshBtn.title = 'Refresh';
  refreshBtn.textContent = '↺';
  refreshBtn.onclick = () => loadFeed();

  toolbar.append(feedTab, listTab, sep, modeGroup, comfortBtn, compactBtn, refreshBtn);

  // tag row
  const tagRow = document.createElement('div');
  tagRow.id = 'tag-row';

  const tagWrap = document.createElement('div');
  tagWrap.id = 'tag-wrap';

  const tagIcon = document.createElement('span');
  tagIcon.textContent = '#';
  tagIcon.style.cssText = 'color:var(--muted);font-size:13px;font-weight:600;';

  const tagInput = document.createElement('input');
  tagInput.id = 'tag-input';
  tagInput.type = 'text';
  tagInput.placeholder = 'Filter by tag… (press Enter)';
  tagInput.value = tagFilter;

  const tagClear = document.createElement('button');
  tagClear.className = 'tag-clear';
  tagClear.textContent = '×';
  tagClear.title = 'Clear tag';
  tagClear.style.display = tagFilter ? 'block' : 'none';
  tagClear.onclick = () => { tagInput.value = ''; tagFilter = ''; tagClear.style.display='none'; ctx.setState({ tagFilter: '' }); loadFeed(); };

  const tagHint = document.createElement('span');
  tagHint.className = 'tag-hint';
  tagHint.textContent = 'press Enter';

  tagWrap.append(tagIcon, tagInput, tagClear);
  tagRow.append(tagWrap, tagHint);

  tagInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const v = tagInput.value.trim().replace(/^#/, '').toLowerCase();
      tagFilter = v;
      tagClear.style.display = v ? 'block' : 'none';
      ctx.setState({ tagFilter: v });
      loadFeed();
    }
  });

  // scroll area
  const scroll = document.createElement('div');
  scroll.id = 'scroll';

  root.append(toolbar, tagRow, scroll);
  ctx.mount.appendChild(root);

  // ── State helpers ─────────────────────────────────────────────────────────
  function mkBtn(label, cls, fn) {
    const b = document.createElement('button');
    b.className = cls;
    b.innerHTML = label;
    b.onclick = fn;
    return b;
  }

  function syncToolbar() {
    feedTab.classList.toggle('active', activeTab === 'feed');
    listTab.classList.toggle('active', activeTab === 'list');
    latestBtn.classList.toggle('active', feedMode === 'latest');
    topBtn.classList.toggle('active', feedMode === 'top');
    comfortBtn.classList.toggle('active', density === 'comfortable');
    compactBtn.classList.toggle('active', density === 'compact');
    modeGroup.style.display = activeTab === 'feed' ? 'flex' : 'none';
    tagRow.style.display = activeTab === 'feed' ? 'flex' : 'none';
    scroll.className = density === 'compact' ? 'compact' : '';
    scroll.id = 'scroll';
    updateBadge();
  }

  function switchTab(tab) {
    activeTab = tab;
    ctx.setState({ activeTab });
    syncToolbar();
    if (tab === 'feed') loadFeed();
    else renderList();
  }

  function setMode(m) {
    feedMode = m;
    ctx.setState({ feedMode });
    syncToolbar();
    loadFeed();
  }

  function setDensity(d) {
    density = d;
    ctx.setState({ density });
    syncToolbar();
  }

  // badge on list tab
  function updateBadge() {
    listTab.innerHTML = '🔖 Reading List';
    ctx.store.list().then(items => {
      const n = items.filter(i => i.key.startsWith('rl:')).length;
      if (n > 0) listTab.innerHTML = `🔖 Reading List <span class="badge">${n}</span>`;
    });
  }

  // ── Reading list helpers ───────────────────────────────────────────────────
  async function getListMap() {
    const items = await ctx.store.list();
    const map = {};
    items.filter(i => i.key.startsWith('rl:')).forEach(i => { map[i.key] = i.value; });
    return map;
  }

  // ── Feed loading ──────────────────────────────────────────────────────────
  let currentPosts = [];

  function showLoading() {
    scroll.innerHTML = '';
    const c = document.createElement('div');
    c.className = 'center-msg';
    c.innerHTML = '<div class="spinner"></div><span>Loading articles…</span>';
    scroll.appendChild(c);
  }

  function showMsg(html) {
    scroll.innerHTML = '';
    const c = document.createElement('div');
    c.className = 'center-msg';
    c.innerHTML = html;
    scroll.appendChild(c);
  }

  async function loadFeed() {
    if (activeTab !== 'feed') return;
    syncToolbar();
    showLoading();
    try {
      // top=7 cannot be combined with tag= on the DEV API (returns 404).
      // When a tag filter is active, always use latest for that tag.
      // top=7 only applies to the unfiltered feed.
      const useTop = feedMode === 'top' && !tagFilter;

      let url;
      if (useTop) {
        url = 'https://dev.to/api/articles?per_page=30&top=7';
      } else if (tagFilter) {
        url = `https://dev.to/api/articles?per_page=30&tag=${encodeURIComponent(tagFilter)}`;
      } else {
        url = 'https://dev.to/api/articles?per_page=30';
      }

      const res = await ctx.data.http({ url, cacheSeconds: 120 });
      if (res.status !== 200) { showMsg(`⚠️ API error ${res.status}`); return; }
      currentPosts = (res.data || []).map(articleToPost);

      if (!currentPosts.length) {
        showMsg(tagFilter ? `No articles found for <b>#${tagFilter}</b>` : 'No articles found.');
        return;
      }
      const listMap = await getListMap();
      renderFeed(currentPosts, listMap);
    } catch (e) {
      showMsg('⚠️ ' + (e.message || 'Failed to load articles.'));
    }
  }

  function articleToPost(a) {
    return {
      id: String(a.id),
      author: a.user?.name || a.user?.username || 'Unknown',
      handle: a.user?.username || '',
      text: a.title + '\n\n' + (a.description || '') + '\n\n' + (a.tag_list || []).map(t => '#' + t).join(' '),
      createdAt: a.published_at ? Math.floor(new Date(a.published_at).getTime() / 1000) : 0,
      url: a.url || a.canonical_url || '',
      metrics: { likes: a.public_reactions_count || 0, replies: a.comments_count || 0 },
      media: a.cover_image ? [a.cover_image] : (a.social_image ? [a.social_image] : []),
      readingTime: a.reading_time_minutes || null,
      tags: a.tag_list || [],
      title: a.title || '(no title)',
    };
  }

  // ── Feed render ────────────────────────────────────────────────────────────
  function timeAgo(ts) {
    if (!ts) return '';
    const diff = Math.floor(Date.now() / 1000) - ts;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 86400 * 30) return Math.floor(diff / 86400) + 'd ago';
    return new Date(ts * 1000).toLocaleDateString();
  }

  function renderFeed(posts, listMap) {
    scroll.innerHTML = '';
    posts.forEach(post => {
      const isSaved = !!listMap['rl:' + post.id];
      const card = makeCard(post, isSaved);
      scroll.appendChild(card);
    });
  }

  function makeCard(post, saved) {
    const title = post.title || post.text.split('\n')[0] || '(no title)';
    const tags  = post.tags && post.tags.length ? post.tags : [];
    const cover = post.media && post.media[0] ? post.media[0] : null;

    const card = document.createElement('div');
    card.className = 'card';

    // cover image — only shown when one exists
    if (cover) {
      const img = document.createElement('img');
      img.className = 'card-cover';
      img.src = ctx.image(cover);
      img.alt = title;
      img.onerror = () => { img.style.display = 'none'; };
      card.appendChild(img);
    }

    // body
    const body = document.createElement('div');
    body.className = 'card-body';

    // title (link)
    const titleEl = document.createElement('a');
    titleEl.className = 'card-title';
    titleEl.href = post.url;
    titleEl.target = '_blank';
    titleEl.rel = 'noopener noreferrer';
    titleEl.textContent = title;
    titleEl.style.textDecoration = 'none';
    titleEl.onclick = e => e.stopPropagation();

    // meta
    const meta = document.createElement('div');
    meta.className = 'card-meta';
    meta.innerHTML = `<span>✍️ ${escHtml(post.author)}</span>
      <span class="card-meta-sep">·</span>
      <span>🕐 ${timeAgo(post.createdAt)}</span>
      ${post.readingTime ? `<span class="card-meta-sep">·</span><span>📖 ${post.readingTime} min read</span>` : ''}`;

    // tags
    const tagsEl = document.createElement('div');
    tagsEl.className = 'card-tags';
    tags.slice(0, 5).forEach(t => {
      const chip = document.createElement('button');
      chip.className = 'tag-chip';
      chip.textContent = '#' + t;
      chip.onclick = e => {
        e.stopPropagation();
        tagInput.value = t;
        tagFilter = t;
        tagClear.style.display = 'block';
        ctx.setState({ tagFilter: t });
        loadFeed();
      };
      tagsEl.appendChild(chip);
    });

    // footer
    const footer = document.createElement('div');
    footer.className = 'card-footer';

    const likes = document.createElement('div');
    likes.className = 'card-stat';
    likes.textContent = `❤️ ${post.metrics?.likes ?? 0}`;

    const comments = document.createElement('div');
    comments.className = 'card-stat';
    comments.textContent = `💬 ${post.metrics?.replies ?? 0}`;

    const actions = document.createElement('div');
    actions.className = 'card-actions';

    const saveBtn = document.createElement('button');
    saveBtn.className = 'save-btn' + (saved ? ' saved' : '');
    saveBtn.textContent = saved ? '✓ Saved' : '+ Save';
    saveBtn.onclick = async e => {
      e.stopPropagation();
      const key = 'rl:' + post.id;
      const already = await ctx.store.get(key);
      if (already) {
        await ctx.store.delete(key);
        saveBtn.className = 'save-btn';
        saveBtn.textContent = '+ Save';
      } else {
        await ctx.store.put(key, {
          id: post.id, title, author: post.author, url: post.url,
          cover: cover || null, readingTime: post.readingTime,
          tags, likes: post.metrics?.likes ?? 0, savedAt: Date.now(), read: false
        });
        saveBtn.className = 'save-btn saved';
        saveBtn.textContent = '✓ Saved';
      }
      updateBadge();
    };

    actions.appendChild(saveBtn);
    footer.append(likes, comments, actions);
    body.append(titleEl, meta, tagsEl, footer);
    card.appendChild(body);
    return card;
  }

  // ── Reading list render ────────────────────────────────────────────────────
  async function renderList() {
    scroll.innerHTML = '';
    const listMap = await getListMap();
    const items = Object.entries(listMap);
    if (!items.length) {
      showMsg('📋 Your reading list is empty.<br><small style="color:var(--muted)">Hit <b>+ Save</b> on any article to add it here.</small>');
      return;
    }
    // sort newest saved first
    items.sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0));
    items.forEach(([key, art]) => {
      const el = makeListItem(key, art);
      scroll.appendChild(el);
    });
  }

  function makeListItem(key, art) {
    const wrap = document.createElement('div');
    wrap.className = 'rl-item';

    if (art.cover) {
      const img = document.createElement('img');
      img.className = 'rl-cover';
      img.src = ctx.image(art.cover);
      img.alt = art.title;
      img.onerror = () => { img.style.display = 'none'; };
      wrap.appendChild(img);
    }

    const body = document.createElement('div');
    body.className = 'rl-body';

    const titleLink = document.createElement('a');
    titleLink.className = 'rl-title' + (art.read ? ' read' : '');
    titleLink.href = art.url;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.textContent = art.title || '(no title)';

    const metaEl = document.createElement('div');
    metaEl.className = 'rl-meta';
    metaEl.textContent = `✍️ ${art.author}${art.readingTime ? ' · 📖 ' + art.readingTime + ' min' : ''}`;

    const tagsEl = document.createElement('div');
    tagsEl.className = 'card-tags';
    (art.tags || []).slice(0, 4).forEach(t => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.style.cursor = 'default';
      chip.textContent = '#' + t;
      tagsEl.appendChild(chip);
    });

    const footer = document.createElement('div');
    footer.className = 'rl-footer';

    const readBtn = document.createElement('button');
    readBtn.className = 'rl-btn read-btn' + (art.read ? ' done' : '');
    readBtn.textContent = art.read ? '✓ Read' : '○ Unread';
    readBtn.onclick = async () => {
      const updated = { ...art, read: !art.read };
      await ctx.store.put(key, updated);
      titleLink.className = 'rl-title' + (updated.read ? ' read' : '');
      readBtn.className = 'rl-btn read-btn' + (updated.read ? ' done' : '');
      readBtn.textContent = updated.read ? '✓ Read' : '○ Unread';
    };

    const removeBtn = document.createElement('button');
    removeBtn.className = 'rl-btn remove-btn';
    removeBtn.textContent = '× Remove';
    removeBtn.onclick = async () => {
      await ctx.store.delete(key);
      wrap.remove();
      updateBadge();
      const remaining = scroll.querySelectorAll('.rl-item');
      if (!remaining.length) showMsg('📋 Your reading list is empty.<br><small style="color:var(--muted)">Hit <b>+ Save</b> on any article to add it here.</small>');
    };

    footer.append(readBtn, removeBtn);
    body.append(titleLink, metaEl, tagsEl, footer);
    wrap.appendChild(body);
    return wrap;
  }

  function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  syncToolbar();
  if (activeTab === 'feed') loadFeed();
  else renderList();
}
