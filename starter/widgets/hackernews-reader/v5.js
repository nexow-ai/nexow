export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist state ─────────────────────────────────────────────
  let mode = ctx.state.mode || 'front';   // 'front' | 'newest' | 'search'
  let lastQuery = ctx.state.query || '';
  let selectedIdx = 0;
  let stories = [];
  let loading = false;
  let errorMsg = '';
  let view = 'list'; // 'list' | 'story'
  let currentStory = null;

  // ── Durable sets ──────────────────────────────────────────────
  let readSet = new Set();
  let savedMap = {};  // id -> story object

  // Load persisted read/saved from ctx.store
  async function loadStore() {
    const items = await ctx.store.list();
    for (const { key, value } of items) {
      if (key.startsWith('read:')) readSet.add(key.slice(5));
      if (key.startsWith('saved:')) savedMap[key.slice(6)] = value;
    }
  }

  async function markRead(id) {
    const sid = String(id);
    if (!readSet.has(sid)) {
      readSet.add(sid);
      await ctx.store.put('read:' + sid, true);
    }
  }

  async function toggleSaved(story) {
    const sid = String(story.id);
    if (savedMap[sid]) {
      delete savedMap[sid];
      await ctx.store.delete('saved:' + sid);
    } else {
      savedMap[sid] = story;
      await ctx.store.put('saved:' + sid, story);
    }
    renderList();
  }

  // ── Helpers ───────────────────────────────────────────────────
  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    return Math.floor(s / 86400) + 'd ago';
  }

  function domain(url) {
    if (!url) return '';
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  function decodeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/')
      .replace(/&nbsp;/g, ' ');
  }

  function storyFromPost(post) {
    const lines = (post.text || '').split('\n');
    const title = lines[0] || '(no title)';
    const externalUrl = lines[1] || null;
    const hnUrl = post.url; // always the discussion URL
    return {
      id: post.id,
      title,
      url: externalUrl,
      hnUrl,
      author: post.author,
      points: post.metrics?.likes ?? 0,
      comments: post.metrics?.replies ?? 0,
      time: post.createdAt,
      domain: domain(externalUrl),
    };
  }

  // ── CSS ───────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { margin: 0; }
    #hn-root {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 13px;
      background: ${colors.background};
      color: ${colors.text};
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #hn-header {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px 0;
      flex-shrink: 0;
    }
    .tab {
      padding: 5px 11px;
      border-radius: 6px 6px 0 0;
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      border: none;
      background: transparent;
      color: ${colors.text}99;
      transition: background 0.15s, color 0.15s;
      white-space: nowrap;
    }
    .tab:hover { background: ${colors.grid}44; color: ${colors.text}; }
    .tab.active { background: ${colors.grid}33; color: ${colors.accent}; }
    #search-bar {
      display: flex; gap: 6px; align-items: center;
      padding: 6px 10px 6px;
      flex-shrink: 0;
    }
    #search-input {
      flex: 1;
      padding: 5px 10px;
      border-radius: 6px;
      border: 1px solid ${colors.grid};
      background: ${colors.grid}22;
      color: ${colors.text};
      font-size: 13px;
      outline: none;
    }
    #search-input:focus { border-color: ${colors.accent}; }
    #search-btn {
      padding: 5px 11px;
      border-radius: 6px;
      border: none;
      background: ${colors.accent};
      color: #fff;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    #divider {
      height: 1px;
      background: ${colors.grid}44;
      flex-shrink: 0;
    }
    #story-list {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0 8px;
    }
    .story-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 10px;
      cursor: pointer;
      border-left: 3px solid transparent;
      transition: background 0.1s;
    }
    .story-row:hover { background: ${colors.grid}22; }
    .story-row.focused { border-left-color: ${colors.accent}; background: ${colors.grid}22; }
    .rank {
      min-width: 22px;
      text-align: right;
      color: ${colors.text}44;
      font-size: 12px;
      padding-top: 2px;
      flex-shrink: 0;
    }
    .story-body { flex: 1; min-width: 0; }
    .story-title {
      font-size: 13px;
      font-weight: 500;
      line-height: 1.35;
      color: ${colors.text};
      text-decoration: none;
      display: block;
    }
    .story-title:hover { color: ${colors.accent}; }
    .story-title.read { color: ${colors.text}66; }
    .story-domain {
      font-size: 11px;
      color: ${colors.text}55;
      margin-left: 5px;
    }
    .story-meta {
      margin-top: 3px;
      font-size: 11px;
      color: ${colors.text}66;
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      align-items: center;
    }
    .meta-pts { color: ${colors.up}; font-weight: 600; }
    .meta-link { color: ${colors.text}77; text-decoration: none; }
    .meta-link:hover { color: ${colors.accent}; text-decoration: underline; }
    .save-btn {
      background: none; border: none; cursor: pointer;
      font-size: 14px; padding: 0 2px; flex-shrink: 0; margin-top: 2px;
      opacity: 0.5; transition: opacity 0.15s;
      line-height: 1;
    }
    .save-btn:hover { opacity: 1; }
    .save-btn.saved { opacity: 1; }
    /* Refresh / back */
    #toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px 0;
      flex-shrink: 0;
    }
    #refresh-btn {
      background: none; border: none; cursor: pointer;
      font-size: 15px; color: ${colors.text}88;
      padding: 2px 6px; border-radius: 5px;
      transition: background 0.15s;
    }
    #refresh-btn:hover { background: ${colors.grid}44; color: ${colors.accent}; }
    #status-label { font-size: 11px; color: ${colors.text}55; flex: 1; }
    /* Empty / error states */
    #state-msg {
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      color: ${colors.text}66;
      gap: 8px;
      padding: 20px;
      text-align: center;
    }
    #state-msg .icon { font-size: 28px; }
    #state-msg .msg { font-size: 13px; line-height: 1.5; }
    #state-msg .sub { font-size: 11px; color: ${colors.text}44; }
    /* Story / comments view */
    #comment-view {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #comment-header {
      padding: 8px 10px 6px;
      border-bottom: 1px solid ${colors.grid}44;
      flex-shrink: 0;
    }
    #back-btn {
      background: none; border: none; cursor: pointer;
      color: ${colors.accent}; font-size: 12px; font-weight: 600;
      padding: 0; margin-bottom: 4px; display: flex; align-items: center; gap: 4px;
    }
    #back-btn:hover { text-decoration: underline; }
    #story-headline {
      font-size: 14px;
      font-weight: 600;
      line-height: 1.3;
      margin-bottom: 3px;
      color: ${colors.text};
    }
    #story-headline a { color: inherit; text-decoration: none; }
    #story-headline a:hover { color: ${colors.accent}; }
    #story-submeta {
      font-size: 11px;
      color: ${colors.text}66;
      display: flex; gap: 8px; flex-wrap: wrap;
    }
    #comment-list {
      flex: 1;
      overflow-y: auto;
      padding: 6px 0 8px;
    }
    .comment-block {
      padding: 6px 10px 6px;
      border-left: 2px solid transparent;
    }
    .comment-block:hover { background: ${colors.grid}11; }
    .comment-top {
      display: flex; align-items: center; gap: 6px;
      cursor: pointer;
      user-select: none;
    }
    .comment-author { font-weight: 600; font-size: 11px; color: ${colors.accent}; }
    .comment-time { font-size: 10px; color: ${colors.text}55; }
    .comment-toggle { font-size: 10px; color: ${colors.text}44; margin-left: auto; }
    .comment-body {
      font-size: 12px;
      line-height: 1.5;
      color: ${colors.text}cc;
      margin-top: 4px;
      word-break: break-word;
    }
    .comment-body p { margin-bottom: 4px; }
    .comment-body a { color: ${colors.accent}; }
    .replies-container { margin-left: 14px; border-left: 2px solid ${colors.grid}33; }
    .reply-block {
      padding: 5px 8px;
    }
    .reply-block:hover { background: ${colors.grid}11; }
    .reply-top {
      display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none;
    }
    .reply-author { font-weight: 600; font-size: 11px; color: ${colors.accent}cc; }
    .reply-time { font-size: 10px; color: ${colors.text}44; }
    .reply-toggle { font-size: 10px; color: ${colors.text}33; margin-left: auto; }
    .reply-body {
      font-size: 11px;
      line-height: 1.45;
      color: ${colors.text}aa;
      margin-top: 3px;
      word-break: break-word;
    }
    .reply-body a { color: ${colors.accent}; }
    .loading-comments {
      text-align: center;
      padding: 20px;
      color: ${colors.text}55;
      font-size: 12px;
    }
    /* Scrollbar */
    #story-list::-webkit-scrollbar,
    #comment-list::-webkit-scrollbar { width: 4px; }
    #story-list::-webkit-scrollbar-thumb,
    #comment-list::-webkit-scrollbar-thumb { background: ${colors.grid}88; border-radius: 2px; }
    .saved-badge {
      font-size: 10px;
      background: ${colors.accent}22;
      color: ${colors.accent};
      padding: 1px 5px;
      border-radius: 4px;
      font-weight: 600;
    }
  `;
  document.head.appendChild(style);

  // ── DOM ───────────────────────────────────────────────────────
  ctx.mount.style.cssText = 'height:100%;overflow:hidden;';
  const root = document.createElement('div');
  root.id = 'hn-root';

  // Header tabs
  const header = document.createElement('div');
  header.id = 'hn-header';
  root.appendChild(header);

  const searchBar = document.createElement('div');
  searchBar.id = 'search-bar';
  searchBar.style.display = 'none';
  const searchInput = document.createElement('input');
  searchInput.id = 'search-input';
  searchInput.placeholder = 'Search stories…';
  searchInput.value = lastQuery;
  const searchBtn = document.createElement('button');
  searchBtn.id = 'search-btn';
  searchBtn.textContent = 'Search';
  searchBar.appendChild(searchInput);
  searchBar.appendChild(searchBtn);
  root.appendChild(searchBar);

  const divider = document.createElement('div');
  divider.id = 'divider';
  root.appendChild(divider);

  const toolbar = document.createElement('div');
  toolbar.id = 'toolbar';
  const statusLabel = document.createElement('span');
  statusLabel.id = 'status-label';
  const refreshBtn = document.createElement('button');
  refreshBtn.id = 'refresh-btn';
  refreshBtn.title = 'Refresh';
  refreshBtn.textContent = '↻';
  toolbar.appendChild(statusLabel);
  toolbar.appendChild(refreshBtn);
  root.appendChild(toolbar);

  // List view
  const listView = document.createElement('div');
  listView.id = 'story-list';
  root.appendChild(listView);

  // Comment view (hidden initially)
  const commentView = document.createElement('div');
  commentView.id = 'comment-view';
  commentView.style.display = 'none';

  const commentHeader = document.createElement('div');
  commentHeader.id = 'comment-header';
  const backBtn = document.createElement('button');
  backBtn.id = 'back-btn';
  backBtn.innerHTML = '← Back to stories';
  const storyHeadline = document.createElement('div');
  storyHeadline.id = 'story-headline';
  const storySubmeta = document.createElement('div');
  storySubmeta.id = 'story-submeta';
  commentHeader.appendChild(backBtn);
  commentHeader.appendChild(storyHeadline);
  commentHeader.appendChild(storySubmeta);

  const commentList = document.createElement('div');
  commentList.id = 'comment-list';

  commentView.appendChild(commentHeader);
  commentView.appendChild(commentList);
  root.appendChild(commentView);

  ctx.mount.appendChild(root);

  // ── Tab rendering ─────────────────────────────────────────────
  const tabs = [
    { id: 'front', label: '🔥 Front Page' },
    { id: 'newest', label: '🆕 Newest' },
    { id: 'saved', label: '🔖 Saved' },
    { id: 'search', label: '🔍 Search' },
  ];

  function renderTabs() {
    header.innerHTML = '';
    for (const t of tabs) {
      const btn = document.createElement('button');
      btn.className = 'tab' + (mode === t.id ? ' active' : '');
      btn.textContent = t.label;
      btn.addEventListener('click', () => switchMode(t.id));
      header.appendChild(btn);
    }
  }

  function switchMode(m) {
    mode = m;
    ctx.setState({ mode, query: lastQuery });
    selectedIdx = 0;
    searchBar.style.display = m === 'search' ? 'flex' : 'none';
    renderTabs();
    if (m === 'saved') {
      stories = Object.values(savedMap);
      renderList();
    } else if (m === 'search') {
      searchInput.focus();
      if (lastQuery) fetchStories();
      else renderEmpty('Type a keyword and press Enter to search');
    } else {
      fetchStories();
    }
  }

  // ── Fetch stories ─────────────────────────────────────────────
  async function fetchStories() {
    loading = true;
    errorMsg = '';
    renderLoading();
    try {
      let posts;
      if (mode === 'search') {
        if (!lastQuery.trim()) { renderEmpty('Type a keyword and press Enter to search'); return; }
        posts = await ctx.data.feed({ provider: 'hackernews', query: lastQuery, limit: 30 });
      } else if (mode === 'newest') {
        const res = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30', cacheSeconds: 60 });
        if (res.status !== 200) throw new Error('API error ' + res.status);
        posts = (res.data.hits || []).map(h => ({
          id: h.objectID,
          text: h.title + (h.url ? '\n' + h.url : ''),
          author: h.author,
          createdAt: h.created_at_i,
          metrics: { likes: h.points || 0, replies: h.num_comments || 0 },
          url: 'https://news.ycombinator.com/item?id=' + h.objectID,
        }));
      } else {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }
      stories = posts.map(storyFromPost);
      if (selectedIdx >= stories.length) selectedIdx = 0;
      loading = false;
      renderList();
    } catch (e) {
      loading = false;
      errorMsg = e.message || 'Unknown error';
      renderError(errorMsg);
    }
  }

  // ── List rendering ────────────────────────────────────────────
  function renderLoading() {
    listView.innerHTML = '';
    const d = document.createElement('div');
    d.id = 'state-msg';
    d.innerHTML = `<div class="icon">⏳</div><div class="msg">Loading…</div>`;
    listView.appendChild(d);
    statusLabel.textContent = '';
  }

  function renderEmpty(msg) {
    listView.innerHTML = '';
    const d = document.createElement('div');
    d.id = 'state-msg';
    d.innerHTML = `<div class="icon">🔍</div><div class="msg">${msg}</div><div class="sub">Try a different keyword</div>`;
    listView.appendChild(d);
    statusLabel.textContent = '';
  }

  function renderError(msg) {
    listView.innerHTML = '';
    const d = document.createElement('div');
    d.id = 'state-msg';
    d.innerHTML = `<div class="icon">⚠️</div><div class="msg">Could not load stories</div><div class="sub">${msg}</div>`;
    listView.appendChild(d);
    statusLabel.textContent = '';
  }

  function renderList() {
    showListView();
    listView.innerHTML = '';

    if (mode === 'saved' && stories.length === 0) {
      const d = document.createElement('div');
      d.id = 'state-msg';
      d.innerHTML = `<div class="icon">🔖</div><div class="msg">No saved stories yet</div><div class="sub">Bookmark a story with the ★ button</div>`;
      listView.appendChild(d);
      statusLabel.textContent = '';
      return;
    }

    if (stories.length === 0 && mode === 'search') {
      renderEmpty('No results for "' + lastQuery + '"');
      return;
    }

    statusLabel.textContent = stories.length + ' stories · j/k to move · Enter to open';

    stories.forEach((s, i) => {
      const sid = String(s.id);
      const isRead = readSet.has(sid);
      const isSaved = !!savedMap[sid];
      const isFocused = i === selectedIdx;

      const row = document.createElement('div');
      row.className = 'story-row' + (isFocused ? ' focused' : '');
      row.dataset.idx = i;

      const rank = document.createElement('div');
      rank.className = 'rank';
      rank.textContent = i + 1;

      const body = document.createElement('div');
      body.className = 'story-body';

      const titleLine = document.createElement('span');
      const titleLink = document.createElement('a');
      titleLink.className = 'story-title' + (isRead ? ' read' : '');
      titleLink.textContent = s.title;
      titleLink.href = s.url || s.hnUrl;
      titleLink.target = '_blank';
      titleLink.addEventListener('click', e => {
        e.stopPropagation();
        markRead(s.id);
      });

      const domainSpan = document.createElement('span');
      domainSpan.className = 'story-domain';
      if (s.domain) domainSpan.textContent = '(' + s.domain + ')';

      titleLine.appendChild(titleLink);
      titleLine.appendChild(domainSpan);

      const meta = document.createElement('div');
      meta.className = 'story-meta';

      const pts = document.createElement('span');
      pts.className = 'meta-pts';
      pts.textContent = s.points + ' pts';

      const by = document.createElement('span');
      by.textContent = 'by ' + (s.author || '?');

      const ago = document.createElement('span');
      ago.textContent = timeAgo(s.time);

      const cmts = document.createElement('a');
      cmts.className = 'meta-link';
      cmts.textContent = s.comments + ' comments';
      cmts.href = s.hnUrl;
      cmts.target = '_blank';
      cmts.addEventListener('click', e => e.stopPropagation());

      if (isSaved) {
        const badge = document.createElement('span');
        badge.className = 'saved-badge';
        badge.textContent = 'saved';
        meta.appendChild(badge);
      }

      meta.appendChild(pts);
      meta.appendChild(by);
      meta.appendChild(ago);
      meta.appendChild(cmts);

      body.appendChild(titleLine);
      body.appendChild(meta);

      const saveBtn = document.createElement('button');
      saveBtn.className = 'save-btn' + (isSaved ? ' saved' : '');
      saveBtn.title = isSaved ? 'Remove from saved' : 'Save story';
      saveBtn.textContent = isSaved ? '★' : '☆';
      saveBtn.addEventListener('click', e => {
        e.stopPropagation();
        toggleSaved(s);
      });

      row.appendChild(rank);
      row.appendChild(body);
      row.appendChild(saveBtn);

      row.addEventListener('click', () => {
        selectedIdx = i;
        openStory(s);
      });

      listView.appendChild(row);
    });

    // Scroll focused item into view
    const focusedEl = listView.querySelector('.story-row.focused');
    if (focusedEl) focusedEl.scrollIntoView({ block: 'nearest' });
  }

  function updateFocus(oldIdx, newIdx) {
    const rows = listView.querySelectorAll('.story-row');
    if (rows[oldIdx]) rows[oldIdx].classList.remove('focused');
    if (rows[newIdx]) {
      rows[newIdx].classList.add('focused');
      rows[newIdx].scrollIntoView({ block: 'nearest' });
    }
    selectedIdx = newIdx;
  }

  // ── Story / comments view ─────────────────────────────────────
  function showListView() {
    listView.style.display = 'block';
    commentView.style.display = 'none';
    toolbar.style.display = 'flex';
    view = 'list';
  }

  function showCommentView() {
    listView.style.display = 'none';
    commentView.style.display = 'flex';
    toolbar.style.display = 'none';
    view = 'story';
  }

  async function openStory(story) {
    await markRead(story.id);
    renderList(); // update dimming
    showCommentView();
    currentStory = story;

    // Header
    storyHeadline.innerHTML = '';
    const titleA = document.createElement('a');
    titleA.href = story.url || story.hnUrl;
    titleA.target = '_blank';
    titleA.textContent = story.title;
    storyHeadline.appendChild(titleA);
    if (story.domain) {
      const dm = document.createElement('span');
      dm.style.cssText = `font-size:11px;color:${colors.text}55;margin-left:8px;font-weight:400;`;
      dm.textContent = '(' + story.domain + ')';
      storyHeadline.appendChild(dm);
    }

    storySubmeta.innerHTML = `
      <span style="color:${colors.up};font-weight:600;">${story.points} pts</span>
      <span>by ${story.author || '?'}</span>
      <span>${timeAgo(story.time)}</span>
      <a href="${story.hnUrl}" target="_blank" style="color:${colors.accent};text-decoration:none;">${story.comments} comments on HN ↗</a>
    `;

    // Load comments
    commentList.innerHTML = `<div class="loading-comments">Loading comments…</div>`;
    try {
      const res = await ctx.data.http({ url: `https://hn.algolia.com/api/v1/items/${story.id}` });
      if (res.status !== 200) throw new Error('API error ' + res.status);
      const data = res.data;
      const topComments = (data.children || []).filter(c => c.type === 'comment' || c.text);

      commentList.innerHTML = '';

      if (topComments.length === 0) {
        commentList.innerHTML = `<div class="loading-comments" style="color:${colors.text}55;">No comments yet — be the first!</div>`;
        return;
      }

      for (const c of topComments) {
        commentList.appendChild(buildComment(c, false));
      }
    } catch (e) {
      commentList.innerHTML = `<div class="loading-comments" style="color:${colors.down};">⚠️ Could not load comments: ${e.message}</div>`;
    }
  }

  function renderCommentText(html) {
    if (!html) return '';
    // Convert <p> tags to newlines, strip other tags
    return html
      .replace(/<p>/gi, '\n\n')
      .replace(/<\/p>/gi, '')
      .replace(/<a\s+href="([^"]*)"[^>]*>(.*?)<\/a>/gi, '<a href="$1" target="_blank">$2</a>')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/')
      .replace(/&nbsp;/g, ' ')
      .trim();
  }

  function buildComment(c, isReply) {
    const block = document.createElement('div');
    block.className = isReply ? 'reply-block' : 'comment-block';

    const top = document.createElement('div');
    top.className = isReply ? 'reply-top' : 'comment-top';

    const author = document.createElement('span');
    author.className = isReply ? 'reply-author' : 'comment-author';
    author.textContent = c.author || '[deleted]';

    const timeSpan = document.createElement('span');
    timeSpan.className = isReply ? 'reply-time' : 'comment-time';
    timeSpan.textContent = c.created_at_i ? timeAgo(c.created_at_i) : '';

    const toggle = document.createElement('span');
    toggle.className = isReply ? 'reply-toggle' : 'comment-toggle';
    const replyCount = (c.children || []).length;
    toggle.textContent = replyCount > 0 ? `▶ ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}` : '';

    top.appendChild(author);
    top.appendChild(timeSpan);
    if (replyCount > 0) top.appendChild(toggle);
    block.appendChild(top);

    // Body (starts collapsed for replies, open for top-level)
    const bodyDiv = document.createElement('div');
    bodyDiv.className = isReply ? 'reply-body' : 'comment-body';
    bodyDiv.innerHTML = renderCommentText(c.text || '') || '<em style="opacity:0.4">[deleted]</em>';
    bodyDiv.style.display = isReply ? 'none' : 'block';
    block.appendChild(bodyDiv);

    // Replies container (collapsed by default)
    let repliesRendered = false;
    let repliesContainer = null;
    let repliesOpen = false;

    if (replyCount > 0) {
      repliesContainer = document.createElement('div');
      repliesContainer.className = 'replies-container';
      repliesContainer.style.display = 'none';
      block.appendChild(repliesContainer);
    }

    top.addEventListener('click', () => {
      if (isReply) {
        const open = bodyDiv.style.display !== 'none';
        bodyDiv.style.display = open ? 'none' : 'block';
        toggle.textContent = replyCount > 0 ? (open ? `▶ ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}` : `▼ ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}`) : '';
      } else {
        if (replyCount === 0) return;
        repliesOpen = !repliesOpen;
        toggle.textContent = repliesOpen ? `▼ ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}` : `▶ ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}`;
        if (repliesOpen) {
          if (!repliesRendered) {
            for (const child of (c.children || [])) {
              repliesContainer.appendChild(buildComment(child, true));
            }
            repliesRendered = true;
          }
          repliesContainer.style.display = 'block';
        } else {
          repliesContainer.style.display = 'none';
        }
      }
    });

    return block;
  }

  // ── Keyboard navigation ───────────────────────────────────────
  function handleKey(e) {
    // Don't capture when typing in search input
    if (document.activeElement === searchInput) {
      if (e.key === 'Enter') {
        e.preventDefault();
        doSearch();
      }
      if (e.key === 'Escape') {
        searchInput.blur();
      }
      return;
    }

    if (view === 'list') {
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        if (selectedIdx < stories.length - 1) updateFocus(selectedIdx, selectedIdx + 1);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (selectedIdx > 0) updateFocus(selectedIdx, selectedIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (stories[selectedIdx]) openStory(stories[selectedIdx]);
      } else if (e.key === 'Escape') {
        if (mode === 'search') {
          switchMode('front');
        }
      } else if (e.key === 's') {
        e.preventDefault();
        if (stories[selectedIdx]) toggleSaved(stories[selectedIdx]);
      }
    } else if (view === 'story') {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        showListView();
        renderList();
      }
    }
  }

  document.addEventListener('keydown', handleKey);
  ctx.onCleanup(() => document.removeEventListener('keydown', handleKey));

  // ── Search ────────────────────────────────────────────────────
  function doSearch() {
    const q = searchInput.value.trim();
    if (!q) { renderEmpty('Type a keyword and press Enter to search'); return; }
    lastQuery = q;
    ctx.setState({ mode, query: lastQuery });
    fetchStories();
  }

  searchBtn.addEventListener('click', doSearch);

  // ── Refresh ───────────────────────────────────────────────────
  refreshBtn.addEventListener('click', () => {
    if (mode === 'saved') return;
    fetchStories();
  });

  // ── Back button ───────────────────────────────────────────────
  backBtn.addEventListener('click', () => {
    showListView();
    renderList();
  });

  // ── Init ──────────────────────────────────────────────────────
  renderTabs();
  showListView();
  renderLoading();

  await loadStore();

  if (mode === 'search') {
    searchBar.style.display = 'flex';
    if (lastQuery) {
      fetchStories();
    } else {
      renderEmpty('Type a keyword and press Enter to search');
    }
  } else if (mode === 'saved') {
    stories = Object.values(savedMap);
    renderList();
  } else {
    fetchStories();
  }
}
