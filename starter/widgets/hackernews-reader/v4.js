export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 13px; }
    #hn-root { display: flex; flex-direction: column; height: 100%; background: ${colors.background}; color: ${colors.text}; overflow: hidden; }

    /* Header */
    #hn-header { flex-shrink: 0; padding: 8px 10px 0; background: ${colors.background}; }
    #hn-top-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
    #hn-title { font-weight: 700; font-size: 14px; color: ${colors.accent}; white-space: nowrap; }
    #hn-tabs { display: flex; gap: 4px; }
    .hn-tab { padding: 4px 10px; border-radius: 12px; border: 1px solid ${colors.grid}; background: transparent; color: ${colors.text}; cursor: pointer; font-size: 12px; transition: all .15s; white-space: nowrap; }
    .hn-tab.active { background: ${colors.accent}; color: #fff; border-color: ${colors.accent}; }
    .hn-tab:hover:not(.active) { background: ${colors.grid}; }
    #hn-search-row { display: flex; gap: 6px; align-items: center; padding-bottom: 8px; border-bottom: 1px solid ${colors.grid}; }
    #hn-search-input { flex: 1; padding: 5px 10px; border-radius: 14px; border: 1px solid ${colors.grid}; background: ${dark ? '#ffffff12' : '#00000008'}; color: ${colors.text}; font-size: 12px; outline: none; }
    #hn-search-input:focus { border-color: ${colors.accent}; }
    #hn-refresh-btn, #hn-save-btn { padding: 4px 8px; border-radius: 8px; border: 1px solid ${colors.grid}; background: transparent; color: ${colors.text}; cursor: pointer; font-size: 13px; }
    #hn-refresh-btn:hover, #hn-save-btn:hover { background: ${colors.grid}; }

    /* List */
    #hn-list { flex: 1; overflow-y: auto; padding: 4px 0; }
    .hn-story { display: flex; align-items: flex-start; gap: 8px; padding: 7px 10px; border-bottom: 1px solid ${colors.grid}22; cursor: pointer; transition: background .1s; position: relative; }
    .hn-story:hover { background: ${colors.grid}33; }
    .hn-story.read .hn-story-title { opacity: 0.42; }
    .hn-story.read .hn-story-meta { opacity: 0.38; }
    .hn-rank { flex-shrink: 0; width: 22px; text-align: right; color: ${colors.grid}; font-size: 11px; padding-top: 2px; }
    .hn-body { flex: 1; min-width: 0; }
    .hn-story-title-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
    .hn-story-title { font-size: 13px; font-weight: 600; color: ${colors.text}; line-height: 1.35; word-break: break-word; }
    .hn-domain { font-size: 10px; color: ${colors.accent}; background: ${colors.accent}22; border-radius: 8px; padding: 1px 6px; white-space: nowrap; flex-shrink: 0; margin-top: 1px; }
    .hn-story-meta { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 3px; font-size: 11px; color: ${colors.grid}; }
    .hn-pts { color: ${dark ? '#ff8c38' : '#d95f00'}; font-weight: 600; }
    .hn-saved-badge { position: absolute; right: 10px; top: 8px; font-size: 11px; color: ${colors.accent}; }
    .hn-save-story-btn { margin-left: auto; padding: 2px 7px; border-radius: 8px; border: 1px solid ${colors.grid}; background: transparent; color: ${colors.grid}; cursor: pointer; font-size: 11px; flex-shrink: 0; }
    .hn-save-story-btn.saved { border-color: ${colors.accent}; color: ${colors.accent}; }
    .hn-save-story-btn:hover { background: ${colors.grid}22; }

    /* Reading list panel */
    #hn-saved-panel { flex: 1; overflow-y: auto; padding: 4px 0; }
    .hn-saved-item { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-bottom: 1px solid ${colors.grid}22; cursor: pointer; }
    .hn-saved-item:hover { background: ${colors.grid}33; }
    .hn-saved-item-title { flex: 1; font-size: 13px; font-weight: 500; color: ${colors.text}; word-break: break-word; }
    .hn-remove-btn { flex-shrink: 0; border: none; background: transparent; color: ${colors.grid}; cursor: pointer; font-size: 14px; padding: 2px 4px; }
    .hn-remove-btn:hover { color: #e53; }
    .hn-empty { padding: 40px 20px; text-align: center; color: ${colors.grid}; font-size: 13px; }

    /* Comment thread */
    #hn-thread { flex: 1; overflow-y: auto; padding: 0; }
    #hn-thread-header { padding: 10px 10px 8px; border-bottom: 1px solid ${colors.grid}33; }
    #hn-back-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px 4px 6px; border-radius: 10px; border: 1px solid ${colors.grid}; background: transparent; color: ${colors.text}; cursor: pointer; font-size: 12px; margin-bottom: 8px; }
    #hn-back-btn:hover { background: ${colors.grid}33; }
    #hn-thread-title { font-size: 14px; font-weight: 700; line-height: 1.35; color: ${colors.text}; }
    #hn-thread-title a { color: ${colors.text}; text-decoration: none; }
    #hn-thread-title a:hover { text-decoration: underline; }
    #hn-thread-meta { margin-top: 4px; font-size: 11px; color: ${colors.grid}; display: flex; gap: 10px; flex-wrap: wrap; }
    #hn-thread-meta .hn-pts { color: ${dark ? '#ff8c38' : '#d95f00'}; font-weight: 600; }
    #hn-thread-meta a { color: ${colors.grid}; text-decoration: none; }
    #hn-thread-meta a:hover { text-decoration: underline; }
    #hn-comments-list { padding: 0 10px 12px; }
    .hn-comment { margin-top: 10px; }
    .hn-comment-inner { border-left: 2px solid ${colors.grid}44; padding-left: 10px; }
    .hn-comment-meta { font-size: 11px; color: ${colors.grid}; margin-bottom: 4px; display: flex; gap: 8px; align-items: center; }
    .hn-comment-author { font-weight: 600; color: ${colors.accent}; }
    .hn-comment-toggle { background: none; border: none; cursor: pointer; color: ${colors.grid}; font-size: 11px; padding: 0 4px; }
    .hn-comment-toggle:hover { color: ${colors.text}; }
    .hn-comment-text { font-size: 12px; line-height: 1.5; color: ${colors.text}; word-break: break-word; }
    .hn-comment-text p { margin-bottom: 6px; }
    .hn-comment-text a { color: ${colors.accent}; }
    .hn-comment-text pre { background: ${colors.grid}22; padding: 6px; border-radius: 4px; overflow-x: auto; font-size: 11px; }
    .hn-replies-toggle { margin-top: 6px; background: none; border: none; cursor: pointer; color: ${colors.grid}; font-size: 11px; padding: 2px 0; }
    .hn-replies-toggle:hover { color: ${colors.accent}; }
    .hn-replies { margin-left: 10px; }
    .hn-loading { padding: 30px; text-align: center; color: ${colors.grid}; }
    .hn-error { padding: 20px; text-align: center; color: #e53; font-size: 12px; }
  `;
  document.head.appendChild(style);

  // ── Root ────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'hn-root';
  ctx.mount.appendChild(root);

  // ── Persistent state ────────────────────────────────────────────────────
  let mode = ctx.state.mode || 'top';          // 'top' | 'new' | 'search' | 'saved'
  let searchQuery = ctx.state.searchQuery || '';
  let openStoryId = null;

  // read / saved via ctx.store
  async function getRead() {
    const item = await ctx.store.get('hn:read');
    return item ? (item.value || item) : {};
  }
  async function getSaved() {
    const items = await ctx.store.list();
    return items.filter(i => i.key.startsWith('hn:saved:')).map(i => ({ key: i.key, ...(i.value) }));
  }
  async function markRead(id, title) {
    const read = await getRead();
    read[id] = { title, ts: Date.now() };
    await ctx.store.put('hn:read', read);
  }
  async function toggleSaved(story) {
    const key = 'hn:saved:' + story.id;
    const existing = await ctx.store.get(key);
    if (existing) { await ctx.store.delete(key); return false; }
    await ctx.store.put(key, { id: story.id, title: story.title, url: story.extUrl, domain: story.domain, points: story.points, comments: story.comments, author: story.author, timeAgo: story.timeAgo });
    return true;
  }

  // ── Helpers ─────────────────────────────────────────────────────────────
  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }
  function domain(url) {
    if (!url) return null;
    try { const u = new URL(url); return u.hostname.replace(/^www\./, ''); } catch { return null; }
  }
  function postToStory(post) {
    const lines = (post.text || '').split('\n');
    const title = lines[0] || '(untitled)';
    const extUrl = lines[1] || null;
    return { id: post.id, title, extUrl, domain: domain(extUrl), points: post.metrics?.likes ?? 0, comments: post.metrics?.replies ?? 0, author: post.author || post.handle, timeAgo: timeAgo(post.createdAt), discussUrl: post.url };
  }

  // ── Fetch stories ────────────────────────────────────────────────────────
  async function fetchStories() {
    if (mode === 'search' && searchQuery.trim()) {
      const posts = await ctx.data.feed({ provider: 'hackernews', query: searchQuery.trim(), limit: 30 });
      return posts.map(postToStory);
    }
    if (mode === 'new') {
      const r = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30', cacheSeconds: 60 });
      if (r.status !== 200) throw new Error('HTTP ' + r.status);
      return (r.data.hits || []).map(h => ({
        id: h.objectID, title: h.title || '(untitled)', extUrl: h.url || null,
        domain: domain(h.url), points: h.points || 0, comments: h.num_comments || 0,
        author: h.author, timeAgo: timeAgo(h.created_at_i), discussUrl: 'https://news.ycombinator.com/item?id=' + h.objectID
      }));
    }
    // top / front page
    const posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
    return posts.map(postToStory);
  }

  // ── Fetch comment thread ─────────────────────────────────────────────────
  async function fetchThread(id) {
    const r = await ctx.data.http({ url: `https://hacker-news.firebaseio.com/v0/item/${id}.json`, cacheSeconds: 120 });
    if (r.status !== 200) throw new Error('HTTP ' + r.status);
    return r.data;
  }
  async function fetchComment(id) {
    const r = await ctx.data.http({ url: `https://hacker-news.firebaseio.com/v0/item/${id}.json`, cacheSeconds: 300 });
    if (r.status !== 200) return null;
    return r.data;
  }
  async function loadComments(kids, depth = 0) {
    if (!kids || kids.length === 0 || depth > 4) return [];
    const batch = kids.slice(0, depth === 0 ? 30 : 10);
    const results = await Promise.all(batch.map(id => fetchComment(id)));
    return results.filter(c => c && !c.deleted && !c.dead && c.text);
  }

  // ── Render: header ───────────────────────────────────────────────────────
  function buildHeader(onTabChange, onSearch, onRefresh, onSaved) {
    const header = document.createElement('div');
    header.id = 'hn-header';

    const topRow = document.createElement('div');
    topRow.id = 'hn-top-row';

    const title = document.createElement('span');
    title.id = 'hn-title';
    title.textContent = 'HN';
    topRow.appendChild(title);

    const tabs = document.createElement('div');
    tabs.id = 'hn-tabs';
    [['top', 'Top'], ['new', 'New'], ['search', 'Search'], ['saved', '🔖 Saved']].forEach(([m, label]) => {
      const btn = document.createElement('button');
      btn.className = 'hn-tab' + (mode === m ? ' active' : '');
      btn.textContent = label;
      btn.dataset.mode = m;
      btn.addEventListener('click', () => onTabChange(m));
      tabs.appendChild(btn);
    });
    topRow.appendChild(tabs);

    const refreshBtn = document.createElement('button');
    refreshBtn.id = 'hn-refresh-btn';
    refreshBtn.title = 'Refresh';
    refreshBtn.textContent = '⟳';
    refreshBtn.addEventListener('click', onRefresh);
    topRow.appendChild(refreshBtn);

    header.appendChild(topRow);

    const searchRow = document.createElement('div');
    searchRow.id = 'hn-search-row';
    const input = document.createElement('input');
    input.id = 'hn-search-input';
    input.type = 'text';
    input.placeholder = 'Search stories…';
    input.value = searchQuery;
    let debTimer;
    input.addEventListener('input', () => {
      searchQuery = input.value;
      ctx.setState({ searchQuery });
      clearTimeout(debTimer);
      if (searchQuery.trim()) {
        debTimer = setTimeout(() => onSearch(searchQuery), 400);
      }
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && searchQuery.trim()) { clearTimeout(debTimer); onSearch(searchQuery); }
    });
    searchRow.appendChild(input);
    header.appendChild(searchRow);

    return header;
  }

  // ── Render: story list ───────────────────────────────────────────────────
  async function renderList() {
    root.innerHTML = '';
    const onTabChange = (m) => { mode = m; ctx.setState({ mode }); if (m !== 'search') searchQuery = ''; ctx.setState({ searchQuery }); renderList(); };
    const onSearch = (q) => { searchQuery = q; mode = 'search'; ctx.setState({ mode, searchQuery }); renderList(); };
    const onRefresh = () => renderList();
    root.appendChild(buildHeader(onTabChange, onSearch, onRefresh));

    if (mode === 'saved') { await renderSaved(); return; }

    const list = document.createElement('div');
    list.id = 'hn-list';
    const loading = document.createElement('div');
    loading.className = 'hn-loading';
    loading.textContent = 'Loading…';
    list.appendChild(loading);
    root.appendChild(list);

    let stories, read, saved;
    try {
      [stories, read, saved] = await Promise.all([fetchStories(), getRead(), getSaved()]);
    } catch (e) {
      list.innerHTML = `<div class="hn-error">Failed to load: ${e.message}</div>`;
      return;
    }

    const savedIds = new Set(saved.map(s => s.id));
    list.innerHTML = '';

    if (!stories.length) {
      list.innerHTML = '<div class="hn-empty">No stories found.</div>';
      return;
    }

    stories.forEach((story, i) => {
      const isRead = !!read[story.id];
      const isSaved = savedIds.has(story.id);

      const row = document.createElement('div');
      row.className = 'hn-story' + (isRead ? ' read' : '');

      const rank = document.createElement('div');
      rank.className = 'hn-rank';
      rank.textContent = i + 1;
      row.appendChild(rank);

      const body = document.createElement('div');
      body.className = 'hn-body';

      const titleRow = document.createElement('div');
      titleRow.className = 'hn-story-title-row';

      const titleEl = document.createElement('span');
      titleEl.className = 'hn-story-title';
      titleEl.textContent = story.title;
      titleRow.appendChild(titleEl);

      if (story.domain) {
        const dom = document.createElement('span');
        dom.className = 'hn-domain';
        dom.textContent = story.domain;
        titleRow.appendChild(dom);
      }
      body.appendChild(titleRow);

      const meta = document.createElement('div');
      meta.className = 'hn-story-meta';
      meta.innerHTML = `<span class="hn-pts">▲ ${story.points}</span><span>${story.author}</span><span>${story.timeAgo}</span><span>💬 ${story.comments}</span>`;
      body.appendChild(meta);

      const saveBtn = document.createElement('button');
      saveBtn.className = 'hn-save-story-btn' + (isSaved ? ' saved' : '');
      saveBtn.textContent = isSaved ? '🔖' : '+ save';
      saveBtn.title = isSaved ? 'Remove from reading list' : 'Save to reading list';
      saveBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nowSaved = await toggleSaved(story);
        saveBtn.className = 'hn-save-story-btn' + (nowSaved ? ' saved' : '');
        saveBtn.textContent = nowSaved ? '🔖' : '+ save';
        saveBtn.title = nowSaved ? 'Remove from reading list' : 'Save to reading list';
      });
      body.appendChild(saveBtn);

      row.appendChild(body);

      row.addEventListener('click', async () => {
        await markRead(story.id, story.title);
        row.classList.add('read');
        openStoryId = story.id;
        await renderThread(story);
      });

      list.appendChild(row);
    });
  }

  // ── Render: reading list ─────────────────────────────────────────────────
  async function renderSaved() {
    const saved = await getSaved();
    const panel = document.createElement('div');
    panel.id = 'hn-saved-panel';

    if (!saved.length) {
      panel.innerHTML = '<div class="hn-empty">No saved stories yet.<br>Hit "+ save" on any story.</div>';
    } else {
      saved.forEach(story => {
        const row = document.createElement('div');
        row.className = 'hn-saved-item';

        const titleEl = document.createElement('span');
        titleEl.className = 'hn-saved-item-title';
        titleEl.textContent = story.title;
        row.appendChild(titleEl);

        const removeBtn = document.createElement('button');
        removeBtn.className = 'hn-remove-btn';
        removeBtn.textContent = '✕';
        removeBtn.title = 'Remove from reading list';
        removeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          await ctx.store.delete(story.key);
          row.remove();
          const remaining = panel.querySelectorAll('.hn-saved-item');
          if (!remaining.length) panel.innerHTML = '<div class="hn-empty">No saved stories yet.<br>Hit "+ save" on any story.</div>';
        });
        row.appendChild(removeBtn);

        row.addEventListener('click', async () => {
          await markRead(story.id, story.title);
          openStoryId = story.id;
          await renderThread(story);
        });

        panel.appendChild(row);
      });
    }
    root.appendChild(panel);
  }

  // ── Render: comment thread ───────────────────────────────────────────────
  async function renderThread(story) {
    root.innerHTML = '';

    const thread = document.createElement('div');
    thread.id = 'hn-thread';

    // Thread header
    const thdr = document.createElement('div');
    thdr.id = 'hn-thread-header';

    const backBtn = document.createElement('button');
    backBtn.id = 'hn-back-btn';
    backBtn.innerHTML = '← Back';
    backBtn.addEventListener('click', () => renderList());
    thdr.appendChild(backBtn);

    const titleEl = document.createElement('div');
    titleEl.id = 'hn-thread-title';
    if (story.extUrl) {
      titleEl.innerHTML = `<a href="${story.extUrl}" target="_blank" rel="noopener">${story.title}</a>`;
    } else {
      titleEl.textContent = story.title;
    }
    thdr.appendChild(titleEl);

    const metaEl = document.createElement('div');
    metaEl.id = 'hn-thread-meta';
    const discussUrl = story.discussUrl || `https://news.ycombinator.com/item?id=${story.id}`;
    metaEl.innerHTML = `<span class="hn-pts">▲ ${story.points || ''}</span><span>${story.author || ''}</span><span>${story.timeAgo || ''}</span><a href="${discussUrl}" target="_blank" rel="noopener">💬 ${story.comments || 0} comments ↗</a>`;
    thdr.appendChild(metaEl);
    thread.appendChild(thdr);

    const commentsList = document.createElement('div');
    commentsList.id = 'hn-comments-list';
    commentsList.innerHTML = '<div class="hn-loading">Loading comments…</div>';
    thread.appendChild(commentsList);
    root.appendChild(thread);

    // Fetch item + top-level comments
    let item;
    try {
      item = await fetchThread(story.id);
    } catch (e) {
      commentsList.innerHTML = `<div class="hn-error">Failed: ${e.message}</div>`;
      return;
    }

    const topKids = item.kids || [];
    if (!topKids.length) {
      commentsList.innerHTML = '<div class="hn-empty">No comments yet.</div>';
      return;
    }

    const topComments = await loadComments(topKids, 0);
    commentsList.innerHTML = '';

    if (!topComments.length) {
      commentsList.innerHTML = '<div class="hn-empty">No comments to show.</div>';
      return;
    }

    topComments.forEach(c => {
      const el = buildComment(c, 0);
      if (el) commentsList.appendChild(el);
    });
  }

  function buildComment(c, depth) {
    if (!c || c.deleted || c.dead || !c.text) return null;

    const wrap = document.createElement('div');
    wrap.className = 'hn-comment';

    const inner = document.createElement('div');
    inner.className = 'hn-comment-inner';

    const metaRow = document.createElement('div');
    metaRow.className = 'hn-comment-meta';

    const author = document.createElement('span');
    author.className = 'hn-comment-author';
    author.textContent = c.by || '[deleted]';
    metaRow.appendChild(author);

    const ago = document.createElement('span');
    ago.textContent = timeAgo(c.time);
    metaRow.appendChild(ago);

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'hn-comment-toggle';
    collapseBtn.textContent = '−';
    collapseBtn.title = 'Collapse';
    metaRow.appendChild(collapseBtn);

    inner.appendChild(metaRow);

    const textEl = document.createElement('div');
    textEl.className = 'hn-comment-text';
    textEl.innerHTML = c.text; // HN returns HTML
    inner.appendChild(textEl);

    // Replies toggle
    const kids = c.kids || [];
    let repliesLoaded = false;
    let repliesVisible = false;
    const repliesWrap = document.createElement('div');
    repliesWrap.className = 'hn-replies';

    if (kids.length > 0 && depth < 3) {
      const repliesBtn = document.createElement('button');
      repliesBtn.className = 'hn-replies-toggle';
      repliesBtn.textContent = `▶ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;

      repliesBtn.addEventListener('click', async () => {
        repliesVisible = !repliesVisible;
        if (repliesVisible) {
          repliesBtn.textContent = `▼ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;
          if (!repliesLoaded) {
            repliesWrap.innerHTML = '<div class="hn-loading" style="padding:8px 0;">Loading…</div>';
            const children = await loadComments(kids, depth + 1);
            repliesWrap.innerHTML = '';
            repliesLoaded = true;
            children.forEach(child => {
              const el = buildComment(child, depth + 1);
              if (el) repliesWrap.appendChild(el);
            });
            if (!repliesWrap.children.length) repliesWrap.innerHTML = '<div style="font-size:11px;color:' + colors.grid + ';padding:4px 0;">No visible replies.</div>';
          } else {
            repliesWrap.style.display = '';
          }
        } else {
          repliesBtn.textContent = `▶ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;
          repliesWrap.style.display = 'none';
        }
      });

      inner.appendChild(repliesBtn);
      inner.appendChild(repliesWrap);
    }

    // Collapse top-level comment
    collapseBtn.addEventListener('click', () => {
      const collapsed = textEl.style.display === 'none';
      textEl.style.display = collapsed ? '' : 'none';
      repliesWrap.style.display = collapsed ? '' : 'none';
      inner.querySelectorAll('.hn-replies-toggle').forEach(b => b.style.display = collapsed ? '' : 'none');
      collapseBtn.textContent = collapsed ? '−' : '+';
      collapseBtn.title = collapsed ? 'Collapse' : 'Expand';
    });

    wrap.appendChild(inner);
    return wrap;
  }

  // ── Boot ─────────────────────────────────────────────────────────────────
  await renderList();
}
