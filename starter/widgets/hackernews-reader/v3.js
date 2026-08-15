export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── styles ── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #hn-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-size: 13px; overflow: hidden;
    }
    /* tabs */
    #hn-tabs {
      display: flex; align-items: center; gap: 4px;
      padding: 8px 10px 0; border-bottom: 1px solid ${colors.grid};
      background: ${colors.background}; flex-shrink: 0;
    }
    .hn-tab {
      padding: 6px 12px; border-radius: 6px 6px 0 0; cursor: pointer;
      border: 1px solid transparent; border-bottom: none;
      color: ${colors.text}; opacity: .55; font-size: 13px;
      background: transparent; transition: opacity .15s;
    }
    .hn-tab.active {
      opacity: 1; border-color: ${colors.grid};
      background: ${dark ? '#1a1a1a' : '#fff'};
    }
    .hn-tab:hover:not(.active) { opacity: .8; }
    #hn-search-row {
      padding: 8px 10px; border-bottom: 1px solid ${colors.grid};
      display: flex; gap: 6px; flex-shrink: 0;
    }
    #hn-search-row input {
      flex: 1; padding: 6px 10px; border-radius: 6px;
      border: 1px solid ${colors.grid};
      background: ${dark ? '#2a2a2a' : '#f5f5f5'}; color: ${colors.text};
      font-size: 13px; outline: none;
    }
    #hn-search-row button {
      padding: 6px 12px; border-radius: 6px; cursor: pointer;
      border: 1px solid ${colors.grid}; font-size: 13px;
      background: ${colors.accent}; color: #fff;
    }
    /* toolbar */
    #hn-toolbar {
      display: flex; align-items: center; justify-content: space-between;
      padding: 6px 10px; border-bottom: 1px solid ${colors.grid}; flex-shrink: 0;
    }
    #hn-toolbar span { font-size: 12px; opacity: .6; }
    #hn-refresh {
      background: none; border: none; cursor: pointer;
      color: ${colors.text}; font-size: 16px; opacity: .6; padding: 2px 6px;
    }
    #hn-refresh:hover { opacity: 1; }
    /* scroll area */
    #hn-scroll {
      flex: 1; overflow-y: auto; padding: 4px 0;
    }
    /* story list */
    .hn-story {
      display: grid; grid-template-columns: 32px 1fr;
      gap: 0 8px; padding: 8px 10px; border-bottom: 1px solid ${colors.grid};
      cursor: pointer; transition: background .1s;
    }
    .hn-story:hover { background: ${dark ? '#ffffff0d' : '#00000008'}; }
    .hn-rank {
      color: ${colors.accent}; font-weight: 700; font-size: 14px;
      padding-top: 1px; text-align: right;
    }
    .hn-title {
      font-size: 14px; font-weight: 600; line-height: 1.35;
      color: ${colors.text}; margin-bottom: 3px;
    }
    .hn-domain { font-size: 11px; opacity: .5; }
    .hn-meta { font-size: 11px; opacity: .6; margin-top: 2px; }
    .hn-meta span { margin-right: 8px; }
    /* comment thread */
    #hn-thread { padding: 0; }
    #hn-back {
      display: flex; align-items: center; gap: 6px;
      padding: 10px; border-bottom: 1px solid ${colors.grid};
      cursor: pointer; font-size: 13px; flex-shrink: 0;
      background: ${dark ? '#1a1a1a' : '#f9f9f9'};
      color: ${colors.accent};
    }
    #hn-back:hover { opacity: .8; }
    #hn-story-header {
      padding: 10px; border-bottom: 1px solid ${colors.grid}; flex-shrink: 0;
    }
    #hn-story-header .hn-title { font-size: 15px; }
    #hn-story-header a { color: ${colors.accent}; text-decoration: none; }
    #hn-story-header a:hover { text-decoration: underline; }
    #hn-story-header .hn-meta { margin-top: 4px; }
    /* comments */
    .hn-comment {
      border-bottom: 1px solid ${colors.grid}; overflow: hidden;
    }
    .hn-comment-header {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 10px; cursor: pointer;
      transition: background .1s;
    }
    .hn-comment-header:hover { background: ${dark ? '#ffffff0d' : '#00000008'}; }
    .hn-comment-author { font-weight: 600; font-size: 12px; color: ${colors.accent}; }
    .hn-comment-time { font-size: 11px; opacity: .5; }
    .hn-comment-toggle {
      margin-left: auto; font-size: 11px; opacity: .5;
      background: none; border: none; color: ${colors.text}; cursor: pointer;
    }
    .hn-comment-body {
      padding: 0 10px 10px 10px; display: none;
      font-size: 13px; line-height: 1.55; opacity: .85;
    }
    .hn-comment-body.open { display: block; }
    .hn-comment-body a { color: ${colors.accent}; }
    .hn-comment-body pre { overflow-x: auto; font-size: 11px;
      background: ${dark ? '#2a2a2a' : '#f0f0f0'}; padding: 8px; border-radius: 4px; }
    /* replies */
    .hn-replies { padding: 0 0 6px 24px; display: none; border-top: 1px solid ${colors.grid}; }
    .hn-replies.open { display: block; }
    .hn-reply {
      border-top: 1px solid ${colors.grid}; margin: 0;
    }
    .hn-reply .hn-comment-header { padding-left: 10px; }
    .hn-reply .hn-comment-body { padding-left: 10px; }
    .hn-load-replies {
      font-size: 11px; color: ${colors.accent}; padding: 4px 10px 4px 0;
      cursor: pointer; background: none; border: none;
      display: block; margin-left: auto;
    }
    .hn-load-replies:hover { opacity: .7; }
    /* msg */
    .hn-msg { padding: 24px; text-align: center; opacity: .5; font-size: 13px; }
  `;
  document.head.appendChild(style);

  /* ── root DOM ── */
  const root = document.createElement('div');
  root.id = 'hn-root';
  ctx.mount.appendChild(root);

  /* ── state ── */
  let mode = ctx.state.mode || 'front';   // 'front' | 'new' | 'search'
  let query = ctx.state.query || '';
  let view = 'list';   // 'list' | 'thread'
  let currentStory = null;

  /* ── helpers ── */
  const timeAgo = ts => {
    const s = Math.floor(Date.now() / 1000 - ts);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  };
  const domain = url => {
    if (!url) return '';
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  };
  const sanitize = html => {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    return d;
  };

  /* ── fetch stories ── */
  async function fetchStories() {
    let posts;
    if (mode === 'front') {
      posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
    } else if (mode === 'new') {
      const r = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30' });
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      posts = r.data.hits.map(h => ({
        id: h.objectID,
        text: h.title,
        author: h.author,
        createdAt: h.created_at_i,
        url: `https://news.ycombinator.com/item?id=${h.objectID}`,
        _extUrl: h.url,
        metrics: { likes: h.points || 0, replies: h.num_comments || 0 }
      }));
    } else {
      posts = await ctx.data.feed({ provider: 'hackernews', query: query || 'hacker news', limit: 30 });
    }
    return posts;
  }

  /* ── fetch item from Firebase ── */
  async function fetchItem(id) {
    const r = await ctx.data.http({ url: `https://hacker-news.firebaseio.com/v0/item/${id}.json` });
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    return r.data;
  }

  /* ── build a single comment element ── */
  function buildComment(item, depth) {
    if (!item || item.deleted || item.dead) return null;
    const wrap = document.createElement('div');
    wrap.className = depth === 0 ? 'hn-comment' : 'hn-reply hn-comment';

    const header = document.createElement('div');
    header.className = 'hn-comment-header';

    const author = document.createElement('span');
    author.className = 'hn-comment-author';
    author.textContent = item.by || '[deleted]';

    const time = document.createElement('span');
    time.className = 'hn-comment-time';
    time.textContent = timeAgo(item.time);

    const toggle = document.createElement('button');
    toggle.className = 'hn-comment-toggle';
    const replyCount = (item.kids || []).length;
    toggle.textContent = `▼ ${replyCount ? replyCount + ' repl' + (replyCount === 1 ? 'y' : 'ies') : ''}`;

    header.appendChild(author);
    header.appendChild(time);
    header.appendChild(toggle);

    const body = document.createElement('div');
    body.className = 'hn-comment-body';
    const parsed = sanitize(item.text || '<i>—</i>');
    body.appendChild(parsed);

    // replies container
    const repliesEl = document.createElement('div');
    repliesEl.className = 'hn-replies';
    let repliesLoaded = false;
    let repliesOpen = false;

    async function loadReplies() {
      if (repliesLoaded) return;
      repliesLoaded = true;
      const kids = item.kids || [];
      if (!kids.length) return;
      repliesEl.innerHTML = '<div class="hn-msg">Loading replies…</div>';
      try {
        const items = await Promise.all(kids.map(id => fetchItem(id)));
        repliesEl.innerHTML = '';
        items.forEach(child => {
          const el = buildComment(child, depth + 1);
          if (el) repliesEl.appendChild(el);
        });
        if (!repliesEl.children.length) repliesEl.innerHTML = '';
      } catch (e) {
        repliesEl.innerHTML = `<div class="hn-msg">Error loading replies</div>`;
      }
    }

    // toggle comment body + replies
    async function toggleOpen() {
      const open = body.classList.toggle('open');
      if (open) {
        toggle.textContent = `▲ ${replyCount ? replyCount + ' repl' + (replyCount === 1 ? 'y' : 'ies') : ''}`;
        repliesOpen = true;
        repliesEl.classList.add('open');
        await loadReplies();
      } else {
        toggle.textContent = `▼ ${replyCount ? replyCount + ' repl' + (replyCount === 1 ? 'y' : 'ies') : ''}`;
        repliesOpen = false;
        repliesEl.classList.remove('open');
      }
    }

    header.addEventListener('click', toggleOpen);

    wrap.appendChild(header);
    wrap.appendChild(body);
    if ((item.kids || []).length) wrap.appendChild(repliesEl);
    return wrap;
  }

  /* ── render comment thread ── */
  async function renderThread(story) {
    currentStory = story;
    view = 'thread';
    root.innerHTML = '';

    // Back row
    const back = document.createElement('div');
    back.id = 'hn-back';
    back.innerHTML = '← Back to stories';
    back.addEventListener('click', () => { view = 'list'; renderList(); });

    // Story header
    const header = document.createElement('div');
    header.id = 'hn-story-header';

    const storyId = story.id || story._id;
    // get external url from text second line or _extUrl
    let extUrl = story._extUrl || null;
    if (!extUrl && story.text) {
      const lines = story.text.split('\n');
      if (lines.length > 1) extUrl = lines[1].trim();
    }

    const titleEl = document.createElement('div');
    titleEl.className = 'hn-title';
    if (extUrl) {
      const a = document.createElement('a');
      a.href = extUrl; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = story.text ? story.text.split('\n')[0] : 'Story';
      titleEl.appendChild(a);
      const dom = document.createElement('span');
      dom.className = 'hn-domain';
      dom.textContent = ' (' + domain(extUrl) + ')';
      titleEl.appendChild(dom);
    } else {
      titleEl.textContent = story.text ? story.text.split('\n')[0] : 'Story';
    }

    const meta = document.createElement('div');
    meta.className = 'hn-meta';
    meta.innerHTML = `<span>▲ ${story.metrics?.likes ?? 0} points</span><span>by ${story.author}</span><span>${timeAgo(story.createdAt)}</span><span><a href="${story.url}" target="_blank" rel="noopener">${story.metrics?.replies ?? 0} comments on HN</a></span>`;

    header.appendChild(titleEl);
    header.appendChild(meta);

    // scroll area
    const scroll = document.createElement('div');
    scroll.id = 'hn-scroll';

    const loading = document.createElement('div');
    loading.className = 'hn-msg';
    loading.textContent = 'Loading comments…';
    scroll.appendChild(loading);

    root.appendChild(back);
    root.appendChild(header);
    root.appendChild(scroll);

    // fetch top-level comments
    try {
      const itemData = await fetchItem(storyId);
      const kids = itemData.kids || [];
      scroll.innerHTML = '';
      if (!kids.length) {
        scroll.innerHTML = '<div class="hn-msg">No comments yet.</div>';
        return;
      }
      const items = await Promise.all(kids.map(id => fetchItem(id)));
      items.forEach(item => {
        const el = buildComment(item, 0);
        if (el) scroll.appendChild(el);
      });
    } catch (e) {
      scroll.innerHTML = `<div class="hn-msg">Error loading comments: ${e.message}</div>`;
    }
  }

  /* ── render story list ── */
  async function renderList(isRefresh = false) {
    view = 'list';
    root.innerHTML = '';

    // Tabs
    const tabs = document.createElement('div');
    tabs.id = 'hn-tabs';
    const tabDefs = [
      { key: 'front', label: '🔥 Front Page' },
      { key: 'new', label: '🆕 Newest' },
      { key: 'search', label: '🔍 Search' },
    ];
    tabDefs.forEach(({ key, label }) => {
      const t = document.createElement('button');
      t.className = 'hn-tab' + (mode === key ? ' active' : '');
      t.textContent = label;
      t.addEventListener('click', () => {
        if (mode === key) return;
        mode = key;
        ctx.setState({ mode, query });
        renderList();
      });
      tabs.appendChild(t);
    });
    root.appendChild(tabs);

    // Search row
    if (mode === 'search') {
      const row = document.createElement('div');
      row.id = 'hn-search-row';
      const input = document.createElement('input');
      input.placeholder = 'Search Hacker News…';
      input.value = query;
      const btn = document.createElement('button');
      btn.textContent = 'Search';
      const doSearch = () => {
        const q = input.value.trim();
        if (!q) return;
        query = q;
        ctx.setState({ mode, query });
        renderList();
      };
      btn.addEventListener('click', doSearch);
      input.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
      row.appendChild(input);
      row.appendChild(btn);
      root.appendChild(row);
    }

    // Toolbar
    const toolbar = document.createElement('div');
    toolbar.id = 'hn-toolbar';
    const label = document.createElement('span');
    label.textContent = mode === 'front' ? 'Top Stories' : mode === 'new' ? 'Newest Stories' : `Results for "${query}"`;
    const refreshBtn = document.createElement('button');
    refreshBtn.id = 'hn-refresh';
    refreshBtn.textContent = '↻';
    refreshBtn.title = 'Refresh';
    refreshBtn.addEventListener('click', () => renderList(true));
    toolbar.appendChild(label);
    toolbar.appendChild(refreshBtn);
    root.appendChild(toolbar);

    // Scroll area
    const scroll = document.createElement('div');
    scroll.id = 'hn-scroll';
    const loading = document.createElement('div');
    loading.className = 'hn-msg';
    loading.textContent = 'Loading…';
    scroll.appendChild(loading);
    root.appendChild(scroll);

    try {
      const posts = await fetchStories();
      scroll.innerHTML = '';
      if (!posts || !posts.length) {
        scroll.innerHTML = '<div class="hn-msg">No stories found.</div>';
        return;
      }
      posts.forEach((post, i) => {
        const title = post.text ? post.text.split('\n')[0] : '(no title)';
        let extUrl = post._extUrl || null;
        if (!extUrl && post.text) {
          const lines = post.text.split('\n');
          if (lines.length > 1) extUrl = lines[1].trim();
        }
        const dom = domain(extUrl || '');
        const row = document.createElement('div');
        row.className = 'hn-story';

        const rank = document.createElement('div');
        rank.className = 'hn-rank';
        rank.textContent = i + 1;

        const info = document.createElement('div');

        const titleEl = document.createElement('div');
        titleEl.className = 'hn-title';
        titleEl.textContent = title;
        if (dom) {
          const d = document.createElement('span');
          d.className = 'hn-domain';
          d.textContent = ' (' + dom + ')';
          titleEl.appendChild(d);
        }

        const meta = document.createElement('div');
        meta.className = 'hn-meta';
        meta.innerHTML = `<span>▲ ${post.metrics?.likes ?? 0}</span><span>by ${post.author}</span><span>${timeAgo(post.createdAt)}</span><span>💬 ${post.metrics?.replies ?? 0}</span>`;

        info.appendChild(titleEl);
        info.appendChild(meta);
        row.appendChild(rank);
        row.appendChild(info);

        row.addEventListener('click', () => renderThread(post));
        scroll.appendChild(row);
      });
    } catch (e) {
      scroll.innerHTML = `<div class="hn-msg">Error: ${e.message}</div>`;
    }
  }

  /* ── initial render ── */
  await renderList();

  ctx.onCleanup(() => {
    style.remove();
  });
}
