export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted UI state ───────────────────────────────────────────────
  let activeTag   = ctx.state.activeTag  || '';
  let activeMode  = ctx.state.activeMode || 'latest'; // 'latest' | 'top'
  let activeView  = ctx.state.activeView || 'feed';   // 'feed' | 'reading-list'

  // ── Styles ───────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root {
      --bg:      ${colors.background};
      --text:    ${colors.text};
      --grid:    ${colors.grid};
      --accent:  ${colors.accent};
      --up:      ${colors.up};
    }
    body { background: var(--bg); color: var(--text); }
    #root {
      display: flex; flex-direction: column; height: 100%;
      font-family: system-ui, sans-serif; font-size: 13px;
      background: var(--bg); color: var(--text); overflow: hidden;
    }

    /* ── Top bar ── */
    .topbar {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 10px; border-bottom: 1px solid var(--grid);
      flex-shrink: 0; flex-wrap: wrap;
    }
    .logo { font-weight: 700; font-size: 14px; letter-spacing: -0.5px; flex-shrink: 0; }
    .logo span { color: var(--accent); }

    .seg { display: flex; border: 1px solid var(--grid); border-radius: 6px; overflow: hidden; flex-shrink: 0; }
    .seg button {
      background: transparent; border: none; cursor: pointer;
      padding: 4px 10px; font-size: 12px; color: var(--text); transition: background .15s;
    }
    .seg button.active { background: var(--accent); color: #fff; }
    .seg button:not(.active):hover { background: var(--grid); }

    .tag-wrap {
      display: flex; align-items: center; gap: 4px;
      border: 1px solid var(--grid); border-radius: 6px;
      padding: 2px 6px; flex: 1; min-width: 100px; max-width: 220px;
    }
    .tag-wrap input {
      border: none; outline: none; background: transparent;
      color: var(--text); font-size: 12px; flex: 1; min-width: 0;
    }
    .tag-wrap .hash { color: var(--accent); font-weight: 700; }
    .clear-btn {
      background: none; border: none; cursor: pointer;
      color: var(--text); opacity: .5; font-size: 14px; padding: 0 2px;
    }
    .clear-btn:hover { opacity: 1; }

    .refresh-btn {
      background: none; border: 1px solid var(--grid); border-radius: 6px;
      cursor: pointer; color: var(--text); padding: 4px 8px;
      font-size: 13px; flex-shrink: 0;
    }
    .refresh-btn:hover { background: var(--grid); }

    .view-tabs {
      display: flex; gap: 0; border: 1px solid var(--grid); border-radius: 6px;
      overflow: hidden; flex-shrink: 0; margin-left: auto;
    }
    .view-tabs button {
      background: transparent; border: none; cursor: pointer;
      padding: 4px 10px; font-size: 12px; color: var(--text);
      display: flex; align-items: center; gap: 4px;
      transition: background .15s;
    }
    .view-tabs button.active { background: var(--accent); color: #fff; }
    .view-tabs button:not(.active):hover { background: var(--grid); }
    .badge {
      background: ${dark ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.15)'};
      border-radius: 8px; padding: 0 5px; font-size: 10px; font-weight: 700;
    }
    .view-tabs button.active .badge {
      background: rgba(255,255,255,.3);
    }

    /* ── List scroll area ── */
    .scroll {
      flex: 1; overflow-y: auto; overflow-x: hidden;
      padding: 8px 10px;
    }
    .scroll::-webkit-scrollbar { width: 4px; }
    .scroll::-webkit-scrollbar-thumb { background: var(--grid); border-radius: 4px; }

    /* ── Article card ── */
    .card {
      display: flex; gap: 10px;
      border: 1px solid var(--grid); border-radius: 8px;
      padding: 10px; margin-bottom: 8px;
      transition: border-color .15s;
      position: relative;
    }
    .card:hover { border-color: var(--accent); }

    .cover {
      width: 70px; height: 50px; border-radius: 5px; object-fit: cover;
      flex-shrink: 0; background: var(--grid);
    }
    .cover-placeholder {
      width: 70px; height: 50px; border-radius: 5px; flex-shrink: 0;
      background: var(--grid); display: flex; align-items: center;
      justify-content: center; font-size: 20px;
    }

    .body { flex: 1; min-width: 0; }
    .title {
      font-weight: 600; font-size: 13px; line-height: 1.3;
      color: var(--text); text-decoration: none;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .title:hover { color: var(--accent); }
    .meta {
      font-size: 11px; opacity: .6; margin-top: 3px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
    .tag {
      background: ${dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)'};
      border-radius: 4px; padding: 1px 6px; font-size: 10px;
      cursor: pointer; transition: background .12s;
    }
    .tag:hover { background: var(--accent); color: #fff; }
    .stats {
      display: flex; gap: 8px; margin-top: 5px;
      font-size: 11px; opacity: .65;
    }

    /* ── Save button ── */
    .save-btn {
      position: absolute; top: 8px; right: 8px;
      background: none; border: 1px solid var(--grid);
      border-radius: 5px; cursor: pointer; padding: 2px 6px;
      font-size: 12px; color: var(--text); transition: all .15s;
    }
    .save-btn:hover, .save-btn.saved { background: var(--accent); border-color: var(--accent); color: #fff; }
    .save-btn.saved { font-weight: 600; }

    /* ── Reading list card (extends .card) ── */
    .rl-card .read-toggle {
      position: absolute; bottom: 8px; right: 8px;
      background: none; border: 1px solid var(--grid);
      border-radius: 5px; cursor: pointer; padding: 2px 7px;
      font-size: 11px; color: var(--text); transition: all .15s;
    }
    .rl-card .read-toggle.read { background: var(--up); border-color: var(--up); color: #fff; }
    .rl-card .read-toggle:not(.read):hover { background: var(--grid); }
    .rl-card.is-read { opacity: .55; }
    .remove-btn {
      position: absolute; top: 8px; right: 8px;
      background: none; border: none; cursor: pointer;
      color: var(--text); opacity: .35; font-size: 16px; line-height: 1;
      transition: opacity .15s;
    }
    .remove-btn:hover { opacity: 1; }

    /* ── States ── */
    .state-msg {
      text-align: center; padding: 40px 20px;
      opacity: .5; font-size: 13px; line-height: 1.8;
    }
    .spinner {
      width: 28px; height: 28px; border: 3px solid var(--grid);
      border-top-color: var(--accent); border-radius: 50%;
      animation: spin .7s linear infinite; margin: 0 auto 12px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .rl-empty { text-align: center; padding: 50px 20px; opacity: .5; }
    .rl-empty .icon { font-size: 36px; margin-bottom: 10px; }
  `;
  document.head.appendChild(style);

  // ── DOM ───────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'root';
  ctx.mount.appendChild(root);

  // Top bar
  const topbar = document.createElement('div');
  topbar.className = 'topbar';
  root.appendChild(topbar);

  // Logo
  const logo = document.createElement('div');
  logo.className = 'logo';
  logo.innerHTML = '<span>DEV</span> Digest';
  topbar.appendChild(logo);

  // Mode toggle
  const seg = document.createElement('div');
  seg.className = 'seg';
  const btnLatest = document.createElement('button');
  btnLatest.textContent = 'Latest';
  const btnTop = document.createElement('button');
  btnTop.textContent = 'Top ★';
  seg.appendChild(btnLatest);
  seg.appendChild(btnTop);
  topbar.appendChild(seg);

  // Tag input
  const tagWrap = document.createElement('div');
  tagWrap.className = 'tag-wrap';
  tagWrap.innerHTML = '<span class="hash">#</span>';
  const tagInput = document.createElement('input');
  tagInput.placeholder = 'filter by tag…';
  tagInput.value = activeTag;
  tagWrap.appendChild(tagInput);
  const clearBtn = document.createElement('button');
  clearBtn.className = 'clear-btn';
  clearBtn.textContent = '×';
  clearBtn.style.display = activeTag ? 'block' : 'none';
  tagWrap.appendChild(clearBtn);
  topbar.appendChild(tagWrap);

  // Refresh
  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'refresh-btn';
  refreshBtn.title = 'Refresh';
  refreshBtn.textContent = '↺';
  topbar.appendChild(refreshBtn);

  // View tabs
  const viewTabs = document.createElement('div');
  viewTabs.className = 'view-tabs';
  const btnFeed = document.createElement('button');
  btnFeed.innerHTML = '📰 Feed';
  const btnRL = document.createElement('button');
  btnRL.innerHTML = '🔖 List <span class="badge" id="rl-badge">0</span>';
  viewTabs.appendChild(btnFeed);
  viewTabs.appendChild(btnRL);
  topbar.appendChild(viewTabs);

  // Scroll area
  const scroll = document.createElement('div');
  scroll.className = 'scroll';
  root.appendChild(scroll);

  // ── State ────────────────────────────────────────────────────────────
  let articles = [];
  let readingList = {}; // key -> { article, read }
  let loading = false;

  // ── Reading list helpers ─────────────────────────────────────────────
  async function loadRL() {
    const items = await ctx.store.list();
    readingList = {};
    for (const { key, value } of items) {
      if (key.startsWith('rl:')) readingList[key] = value;
    }
    updateRLBadge();
  }

  function updateRLBadge() {
    const badge = root.querySelector('#rl-badge');
    if (badge) badge.textContent = Object.keys(readingList).length;
  }

  function rlKey(article) { return 'rl:' + article.id; }

  async function saveToRL(article) {
    const key = rlKey(article);
    if (readingList[key]) return;
    const item = { article, read: false, savedAt: Date.now() };
    await ctx.store.put(key, item);
    readingList[key] = item;
    updateRLBadge();
    renderSaveBtns();
    if (activeView === 'reading-list') renderReadingList();
  }

  async function removeFromRL(key) {
    await ctx.store.delete(key);
    delete readingList[key];
    updateRLBadge();
    renderSaveBtns();
    if (activeView === 'reading-list') renderReadingList();
  }

  async function toggleRead(key) {
    const item = readingList[key];
    if (!item) return;
    item.read = !item.read;
    await ctx.store.put(key, item);
    readingList[key] = item;
    if (activeView === 'reading-list') renderReadingList();
  }

  // ── Feed fetch ───────────────────────────────────────────────────────
  async function fetchFeed() {
    loading = true;
    renderFeed(); // show spinner
    try {
      let url = 'https://dev.to/api/articles?per_page=30';
      if (activeTag) url += `&tag=${encodeURIComponent(activeTag)}`;
      if (activeMode === 'top') url += '&top=7';
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      articles = Array.isArray(res.data) ? res.data : [];
    } catch (e) {
      articles = null;
      scroll.innerHTML = `<div class="state-msg">⚠️ ${e.message}</div>`;
      loading = false;
      return;
    }
    loading = false;
    renderFeed();
  }

  // ── Render helpers ───────────────────────────────────────────────────
  function timeAgo(ts) {
    const s = Math.floor((Date.now() - new Date(ts)) / 1000);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  }

  function renderSaveBtns() {
    root.querySelectorAll('.save-btn[data-id]').forEach(btn => {
      const key = 'rl:' + btn.dataset.id;
      btn.textContent = readingList[key] ? '✓ Saved' : '+ Save';
      btn.classList.toggle('saved', !!readingList[key]);
    });
  }

  function buildCard(a, isRL = false, rlKey_ = null) {
    const card = document.createElement('div');
    card.className = 'card' + (isRL ? ' rl-card' : '');
    if (isRL && readingList[rlKey_]?.read) card.classList.add('is-read');

    // Cover image or placeholder
    if (a.cover_image || a.social_image) {
      const img = document.createElement('img');
      img.className = 'cover';
      img.src = ctx.image(a.cover_image || a.social_image);
      img.alt = '';
      img.onerror = () => img.replaceWith(placeholder());
      card.appendChild(img);
    } else {
      card.appendChild(placeholder());
    }

    // Body
    const body = document.createElement('div');
    body.className = 'body';

    const title = document.createElement('a');
    title.className = 'title';
    title.href = a.url;
    title.target = '_blank';
    title.rel = 'noopener';
    title.textContent = a.title;
    body.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const author = a.user?.name || a.user?.username || 'Unknown';
    meta.textContent = `${author} · ${timeAgo(a.published_at)}`;
    body.appendChild(meta);

    // Tags
    if (a.tag_list?.length) {
      const tagsEl = document.createElement('div');
      tagsEl.className = 'tags';
      a.tag_list.slice(0, 4).forEach(t => {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = '#' + t;
        tag.addEventListener('click', () => {
          activeTag = t;
          tagInput.value = t;
          clearBtn.style.display = 'block';
          ctx.setState({ activeTag });
          setView('feed');
          fetchFeed();
        });
        tagsEl.appendChild(tag);
      });
      body.appendChild(tagsEl);
    }

    // Stats
    const stats = document.createElement('div');
    stats.className = 'stats';
    stats.innerHTML =
      `❤️ ${a.public_reactions_count ?? 0}` +
      `  💬 ${a.comments_count ?? 0}` +
      (a.reading_time_minutes ? `  🕐 ${a.reading_time_minutes} min` : '');
    body.appendChild(stats);

    card.appendChild(body);

    if (!isRL) {
      // Save button
      const key = rlKey_(a);
      const saveBtn = document.createElement('button');
      saveBtn.className = 'save-btn' + (readingList['rl:' + a.id] ? ' saved' : '');
      saveBtn.textContent = readingList['rl:' + a.id] ? '✓ Saved' : '+ Save';
      saveBtn.dataset.id = a.id;
      saveBtn.addEventListener('click', (e) => {
        e.preventDefault();
        saveToRL(a);
      });
      card.appendChild(saveBtn);
    } else {
      // Remove button (top-right)
      const removeBtn = document.createElement('button');
      removeBtn.className = 'remove-btn';
      removeBtn.title = 'Remove from reading list';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => removeFromRL(rlKey_));
      card.appendChild(removeBtn);

      // Read/Unread toggle (bottom-right)
      const readToggle = document.createElement('button');
      readToggle.className = 'read-toggle' + (readingList[rlKey_]?.read ? ' read' : '');
      readToggle.textContent = readingList[rlKey_]?.read ? '✓ Read' : 'Mark read';
      readToggle.addEventListener('click', () => toggleRead(rlKey_));
      card.appendChild(readToggle);
    }

    return card;
  }

  function placeholder() {
    const el = document.createElement('div');
    el.className = 'cover-placeholder';
    el.textContent = '📝';
    return el;
  }

  function renderFeed() {
    if (activeView !== 'feed') return;
    scroll.innerHTML = '';
    if (loading) {
      const msg = document.createElement('div');
      msg.className = 'state-msg';
      msg.innerHTML = '<div class="spinner"></div>Loading articles…';
      scroll.appendChild(msg);
      return;
    }
    if (!articles || articles.length === 0) {
      scroll.innerHTML = `<div class="state-msg">No articles found${activeTag ? ` for <strong>#${activeTag}</strong>` : ''}.</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    articles.forEach(a => frag.appendChild(buildCard(a, false, (art) => 'rl:' + art.id)));
    scroll.appendChild(frag);
  }

  function renderReadingList() {
    if (activeView !== 'reading-list') return;
    scroll.innerHTML = '';
    const keys = Object.keys(readingList).sort((a, b) =>
      (readingList[b].savedAt || 0) - (readingList[a].savedAt || 0)
    );
    if (keys.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'rl-empty';
      empty.innerHTML = '<div class="icon">🔖</div>Your reading list is empty.<br>Hit <strong>+ Save</strong> on any article.';
      scroll.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    keys.forEach(key => {
      const { article } = readingList[key];
      frag.appendChild(buildCard(article, true, key));
    });
    scroll.appendChild(frag);
  }

  // ── View switching ───────────────────────────────────────────────────
  function setView(v) {
    activeView = v;
    ctx.setState({ activeView });
    btnFeed.classList.toggle('active', v === 'feed');
    btnRL.classList.toggle('active', v === 'reading-list');
    btnLatest.disabled = btnTop.disabled = tagWrap.style.pointerEvents = v === 'reading-list' ? 'none' : '';
    if (v === 'reading-list') {
      seg.style.opacity = tagWrap.style.opacity = '0.4';
      renderReadingList();
    } else {
      seg.style.opacity = tagWrap.style.opacity = '';
      renderFeed();
    }
  }

  // ── Mode toggle ──────────────────────────────────────────────────────
  function updateModeButtons() {
    btnLatest.classList.toggle('active', activeMode === 'latest');
    btnTop.classList.toggle('active', activeMode === 'top');
  }
  btnLatest.addEventListener('click', () => {
    if (activeMode === 'latest') return;
    activeMode = 'latest';
    ctx.setState({ activeMode });
    updateModeButtons();
    fetchFeed();
  });
  btnTop.addEventListener('click', () => {
    if (activeMode === 'top') return;
    activeMode = 'top';
    ctx.setState({ activeMode });
    updateModeButtons();
    fetchFeed();
  });

  // ── Tag input ────────────────────────────────────────────────────────
  tagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      activeTag = tagInput.value.trim().replace(/^#/, '').toLowerCase();
      clearBtn.style.display = activeTag ? 'block' : 'none';
      ctx.setState({ activeTag });
      fetchFeed();
    }
  });
  clearBtn.addEventListener('click', () => {
    activeTag = '';
    tagInput.value = '';
    clearBtn.style.display = 'none';
    ctx.setState({ activeTag: '' });
    fetchFeed();
  });

  // ── Refresh ──────────────────────────────────────────────────────────
  refreshBtn.addEventListener('click', () => {
    if (activeView === 'feed') fetchFeed();
    else renderReadingList();
  });

  // ── View tab listeners ───────────────────────────────────────────────
  btnFeed.addEventListener('click', () => setView('feed'));
  btnRL.addEventListener('click', () => setView('reading-list'));

  // ── Init ─────────────────────────────────────────────────────────────
  updateModeButtons();
  await loadRL();
  updateRLBadge();
  setView(activeView);
  if (activeView === 'feed') await fetchFeed();
}
