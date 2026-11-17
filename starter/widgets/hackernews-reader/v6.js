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
  const MODES = ['front', 'newest', 'ask', 'show', 'pulse', 'saved', 'search'];
  if (!MODES.includes(mode)) mode = 'front';
  let allStories = [];
  let sortBy = ['rank', 'points', 'comments', 'new'].includes(ctx.state.sortBy) ? ctx.state.sortBy : 'rank';
  let minPts = Number.isFinite(+ctx.state.minPts) ? Math.max(0, +ctx.state.minPts) : 0;
  let hideRead = !!ctx.state.hideRead;
  let lastFetchAt = 0, statusBase = '', staleErr = '';
  const prevPts = {}, delta = {}, seenMap = {};
  let pulseAt = 0;
  const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ── Durable sets ──────────────────────────────────────────────
  let readSet = new Set();
  let savedMap = {};  // id -> story object

  // Load persisted read/saved from ctx.store
  async function loadStore() {
    let items = [];
    try { items = await ctx.store.list(); } catch (e) { items = []; }
    for (const { key, value } of items) {
      if (key.startsWith('read:')) readSet.add(key.slice(5));
      if (key.startsWith('saved:')) savedMap[key.slice(6)] = value;
      if (key.startsWith('seen:')) seenMap[key.slice(5)] = value;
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
    if (mode === 'saved') { allStories = Object.values(savedMap); applyView(); }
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

  function hitsToPosts(hits) {
    return (hits || []).filter(h => h && h.title).map(h => ({
      id: h.objectID,
      text: h.title + (h.url ? '\n' + h.url : ''),
      author: h.author,
      createdAt: h.created_at_i,
      metrics: { likes: h.points || 0, replies: h.num_comments || 0 },
      url: 'https://news.ycombinator.com/item?id=' + h.objectID,
    }));
  }

  function applyView() {
    let a = [...allStories];
    if (mode !== 'saved') {
      if (minPts > 0) a = a.filter(x => x.points >= minPts);
      if (hideRead) a = a.filter(x => !readSet.has(String(x.id)));
    }
    if (sortBy === 'points') a.sort((x, y) => y.points - x.points);
    else if (sortBy === 'comments') a.sort((x, y) => y.comments - x.comments);
    else if (sortBy === 'new') a.sort((x, y) => y.time - x.time);
    stories = a;
    if (selectedIdx >= stories.length) selectedIdx = 0;
  }

  function ageText() {
    if (!lastFetchAt) return '';
    const m = Math.floor((Date.now() - lastFetchAt) / 60000);
    return m < 1 ? 'updated just now' : 'updated ' + m + 'm ago';
  }
  function updateStatus() {
    if (view !== 'list' || mode === 'pulse') return;
    statusLabel.textContent = (statusBase || '') + (statusBase && lastFetchAt ? ' · ' : '') + ageText() + (staleErr ? ' · ⚠ refresh failed: ' + staleErr : '');
    statusLabel.style.color = staleErr || (lastFetchAt && Date.now() - lastFetchAt > 10 * 60000) ? '#f59e0b' : '';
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
  style.textContent += `
    #hn-header { overflow-x: auto; scrollbar-width: none; }
    #hn-header::-webkit-scrollbar { display: none; }
    .tab { flex-shrink: 0; }
    #filter-bar { display:flex; align-items:center; gap:8px; padding:4px 10px; flex-shrink:0; flex-wrap:wrap; font-size:11px; color:${colors.text}99; }
    #filter-bar select, #filter-bar input[type=number] { background:${colors.grid}22; color:${colors.text}; border:1px solid ${colors.grid}; border-radius:5px; padding:2px 5px; font-size:11px; }
    #filter-bar label { display:flex; align-items:center; gap:4px; cursor:pointer; }
    .delta { color:${colors.up}; font-weight:600; font-size:10px; }
    .op-badge { font-size:9px; background:${colors.accent}; color:#fff; border-radius:3px; padding:0 4px; }
    .thread-info { margin-top:6px; display:flex; flex-direction:column; gap:5px; }
    .chip { font-size:10px; border:1px solid ${colors.grid}; border-radius:10px; padding:1px 7px; color:${colors.text}bb; background:transparent; cursor:pointer; }
    .pulse { padding: 8px 10px 14px; display:flex; flex-direction:column; gap:12px; }
    .pulse h4 { font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:${colors.text}88; margin-bottom:4px; }
    .tiles { display:flex; gap:14px; flex-wrap:wrap; }
    .tiles b { display:block; font-size:16px; }
    .tiles span { font-size:10px; color:${colors.text}88; }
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

  const filterBar = document.createElement('div');
  filterBar.id = 'filter-bar';
  const sortSel = document.createElement('select');
  [['rank', 'Rank'], ['points', 'Points'], ['comments', 'Comments'], ['new', 'Newest']].forEach(([v, l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = 'Sort: ' + l; if (v === sortBy) o.selected = true; sortSel.appendChild(o);
  });
  const ptsLabel = document.createElement('label');
  ptsLabel.append('Min points');
  const ptsInput = document.createElement('input');
  ptsInput.type = 'number'; ptsInput.min = 0; ptsInput.step = 10; ptsInput.value = minPts; ptsInput.style.width = '56px';
  ptsLabel.appendChild(ptsInput);
  const readLabel = document.createElement('label');
  const readBox = document.createElement('input');
  readBox.type = 'checkbox'; readBox.checked = hideRead;
  readLabel.append(readBox, 'Hide read');
  const copyBtn = document.createElement('button');
  copyBtn.className = 'chip'; copyBtn.textContent = 'Copy as Markdown'; copyBtn.style.display = 'none';
  filterBar.append(sortSel, ptsLabel, readLabel, copyBtn);
  root.appendChild(filterBar);
  function paintFilterBar() {
    filterBar.style.display = mode === 'pulse' ? 'none' : 'flex';
    ptsLabel.style.display = readLabel.style.display = mode === 'saved' ? 'none' : 'flex';
    copyBtn.style.display = mode === 'saved' ? 'inline-block' : 'none';
  }
  const relist = () => { applyView(); renderList(); };
  sortSel.addEventListener('change', () => { sortBy = sortSel.value; ctx.setState({ sortBy }); relist(); });
  ptsInput.addEventListener('change', () => { minPts = Math.max(0, +ptsInput.value || 0); ctx.setState({ minPts }); relist(); });
  readBox.addEventListener('change', () => { hideRead = readBox.checked; ctx.setState({ hideRead }); relist(); });
  copyBtn.addEventListener('click', async () => {
    const md = Object.values(savedMap).map(x => '- [' + x.title + '](' + (x.url || x.hnUrl) + ') — ' + x.points + ' pts, ' + x.comments + ' comments').join('\n');
    try { await navigator.clipboard.writeText(md); copyBtn.textContent = 'Copied ✓'; } catch (e) { copyBtn.textContent = 'Clipboard blocked'; }
    setTimeout(() => { copyBtn.textContent = 'Copy as Markdown'; }, 2000);
  });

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
  const threadInfo = document.createElement('div');
  threadInfo.className = 'thread-info';
  commentHeader.appendChild(threadInfo);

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
    { id: 'ask', label: 'Ask' },
    { id: 'show', label: 'Show' },
    { id: 'pulse', label: '📈 Pulse' },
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
    paintFilterBar();
    staleErr = '';
    if (m === 'pulse') {
      showListView();
      loadPulse();
    } else if (m === 'saved') {
      allStories = Object.values(savedMap); applyView();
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
  async function fetchStories(quiet) {
    loading = true;
    errorMsg = '';
    if (!quiet) renderLoading();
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
      } else if (mode === 'ask' || mode === 'show') {
        const since = Math.floor(Date.now() / 1000) - 3 * 86400;
        const url = 'https://hn.algolia.com/api/v1/search?tags=' + (mode === 'ask' ? 'ask_hn' : 'show_hn') + '&hitsPerPage=30&numericFilters=' + encodeURIComponent('created_at_i>' + since);
        const res = await ctx.data.http({ url, cacheSeconds: 120 });
        if (res.status !== 200) throw new Error('API error ' + res.status);
        posts = hitsToPosts(res.data && res.data.hits);
      } else {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }
      const fresh = posts.map(storyFromPost);
      fresh.forEach(st => {
        const k = String(st.id);
        delta[k] = prevPts[k] != null && st.points > prevPts[k] ? st.points - prevPts[k] : (quiet ? delta[k] : 0);
        prevPts[k] = st.points;
      });
      allStories = fresh;
      lastFetchAt = Date.now(); staleErr = '';
      applyView();
      loading = false;
      renderList();
    } catch (e) {
      loading = false;
      errorMsg = e.message || 'Unknown error';
      if (quiet && stories.length) { staleErr = errorMsg; updateStatus(); }
      else renderError(errorMsg);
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

    if (!stories.length && allStories.length) {
      const d = document.createElement('div');
      d.id = 'state-msg';
      d.innerHTML = '<div class="icon">🧹</div><div class="msg">All ' + allStories.length + ' stories are hidden by your filters</div>';
      const b = document.createElement('button');
      b.className = 'chip'; b.textContent = 'Reset filters';
      b.addEventListener('click', () => { minPts = 0; hideRead = false; ptsInput.value = 0; readBox.checked = false; ctx.setState({ minPts, hideRead }); relist(); });
      d.appendChild(b);
      listView.appendChild(d);
      statusBase = '';
      updateStatus();
      return;
    }
    statusBase = stories.length + (allStories.length !== stories.length ? ' of ' + allStories.length : '') + ' stories · j/k · Enter';
    updateStatus();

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
      if (delta[sid]) { const dl = document.createElement('span'); dl.className = 'delta'; dl.textContent = '▲' + delta[sid]; dl.title = 'Points gained since the last refresh'; pts.appendChild(dl); }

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
      dm.style.cssText = 'font-size:11px;color:' + colors.text + '55;margin-left:8px;font-weight:400;';
      dm.textContent = '(' + story.domain + ')';
      storyHeadline.appendChild(dm);
    }
    storySubmeta.innerHTML = '<span style="color:' + colors.up + ';font-weight:600;">' + esc(story.points) + ' pts</span><span>by ' + esc(story.author || '?') + '</span><span>' + timeAgo(story.time) + '</span><a href="' + esc(story.hnUrl) + '" target="_blank" style="color:' + colors.accent + ';text-decoration:none;">' + esc(story.comments) + ' comments on HN ↗</a>';
    threadInfo.innerHTML = '';
    ctx.emit('story', { id: String(story.id), title: story.title, url: story.url || story.hnUrl, domain: story.domain });

    commentList.innerHTML = '<div class="loading-comments">Loading comments…</div>';
    try {
      const res = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/items/' + story.id, cacheSeconds: 60 });
      if (res.status !== 200) throw new Error('API error ' + res.status);
      if (currentStory !== story) return;
      const data = res.data || {};
      const tops = (data.children || []).filter(c => c && (c.type === 'comment' || c.text));
      const flat = [];
      (function walk(n) { (n.children || []).forEach(c => { if (c && (c.text || c.author)) flat.push({ a: c.author || '[deleted]', t: c.created_at_i || 0 }); walk(c); }); })(data);
      if (!tops.length) { commentList.innerHTML = '<div class="loading-comments" style="color:' + colors.text + '55;">No comments yet — be the first!</div>'; return; }

      // what changed since the last visit
      const prevSeen = seenMap[String(story.id)];
      const total = flat.length;
      seenMap[String(story.id)] = total;
      try { await ctx.store.put('seen:' + story.id, total); } catch (e) {}

      // timeline of when the discussion happened
      const t0 = story.time || Math.min(...flat.map(f => f.t).filter(Boolean));
      const ts = flat.map(f => f.t).filter(t => t >= t0);
      const span = Math.max(3600, Math.max(...ts, t0) - t0);
      const NB = 24, bins = new Array(NB).fill(0);
      ts.forEach(t => { bins[Math.min(NB - 1, Math.floor((t - t0) / span * NB))]++; });
      const mx = Math.max(1, ...bins);
      const bars = bins.map((v, i) => '<rect x="' + (i * 10 + 1) + '" y="' + (28 - v / mx * 26) + '" width="8" height="' + (v / mx * 26) + '" rx="1" fill="' + colors.accent + '"><title>' + v + ' comments</title></rect>').join('');
      const peak = bins.indexOf(Math.max(...bins));
      const who = {};
      flat.forEach(f => { who[f.a] = (who[f.a] || 0) + 1; });
      const top5 = Object.entries(who).sort((x, y) => y[1] - x[1]).slice(0, 5);
      const hrs = span / 3600;
      threadInfo.innerHTML = '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><svg viewBox="0 0 240 30" style="width:150px;height:30px">' + bars + '</svg><span style="font-size:10px;color:' + colors.text + '88">' + total + ' comments over ' + (hrs < 48 ? Math.round(hrs) + 'h' : Math.round(hrs / 24) + 'd') + ' · busiest ' + Math.round(peak / NB * hrs) + 'h in' + (prevSeen != null && total > prevSeen ? ' · <b style="color:' + colors.up + '">+' + (total - prevSeen) + ' since your last visit</b>' : '') + '</span></div>' +
        '<div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">' + top5.map(([a, n]) => '<span class="chip" style="cursor:default">' + esc(a) + ' ' + n + (a === story.author ? ' <span class="op-badge">OP</span>' : '') + '</span>').join('') + '</div>';
      const ctl = document.createElement('div');
      ctl.style.cssText = 'display:flex;gap:6px;align-items:center;flex-wrap:wrap';
      const fi = document.createElement('input');
      fi.placeholder = 'Filter comments…';
      fi.style.cssText = 'flex:1;min-width:90px;padding:3px 7px;border-radius:5px;border:1px solid ' + colors.grid + ';background:' + colors.grid + '22;color:' + colors.text + ';font-size:11px;';
      const ex = document.createElement('button'); ex.className = 'chip'; ex.textContent = 'Expand all';
      const co = document.createElement('button'); co.className = 'chip'; co.textContent = 'Collapse all';
      ctl.append(fi, ex, co);
      threadInfo.appendChild(ctl);

      const text = (c) => (c.text || '') + ' ' + (c.author || '') + ' ' + (c.children || []).map(text).join(' ');
      function draw(open) {
        const q = fi.value.trim().toLowerCase();
        const list = q ? tops.filter(c => text(c).toLowerCase().includes(q)) : tops;
        commentList.innerHTML = '';
        if (!list.length) { commentList.innerHTML = '<div class="loading-comments">No comment matches “' + esc(q) + '”.</div>'; return; }
        list.forEach(c => commentList.appendChild(buildComment(c, 0, story, open)));
      }
      fi.addEventListener('input', () => draw(!!fi.value.trim()));
      ex.addEventListener('click', () => draw(true));
      co.addEventListener('click', () => draw(false));
      draw(false);
    } catch (e) {
      commentList.innerHTML = '<div class="loading-comments" style="color:' + colors.down + ';">⚠️ Could not load comments: ' + esc(e.message) + '</div>';
    }
  }

  function renderCommentText(html) {
    if (!html) return '';
    // keep paragraphs, drop every other tag, then escape what is left (links are rebuilt from plain URLs)
    const plain = html
      .replace(/<p>/gi, '\n\n').replace(/<\/p>/gi, '')
      .replace(/<a\s+href="([^"]*)"[^>]*>(.*?)<\/a>/gi, ' $1 ')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#x2F;/g, '/')
      .replace(/&nbsp;/g, ' ')
      .trim();
    return esc(plain).replace(/\n\n/g, '<br><br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  }

  const countAll = (c) => (c.children || []).reduce((n, k) => n + 1 + countAll(k), 0);

  // A comment at any depth: header toggles its replies (built lazily), bodies always readable.
  function buildComment(c, depth, story, open) {
    const block = document.createElement('div');
    block.className = depth ? 'reply-block' : 'comment-block';
    if (depth) block.style.marginLeft = '0';
    const top = document.createElement('div');
    top.className = depth ? 'reply-top' : 'comment-top';
    const author = document.createElement('span');
    author.className = depth ? 'reply-author' : 'comment-author';
    author.textContent = c.author || '[deleted]';
    top.appendChild(author);
    if (c.author && c.author === story.author) { const op = document.createElement('span'); op.className = 'op-badge'; op.textContent = 'OP'; top.appendChild(op); }
    const timeSpan = document.createElement('span');
    timeSpan.className = depth ? 'reply-time' : 'comment-time';
    timeSpan.textContent = c.created_at_i ? timeAgo(c.created_at_i) : '';
    top.appendChild(timeSpan);
    const n = countAll(c);
    const toggle = document.createElement('span');
    toggle.className = depth ? 'reply-toggle' : 'comment-toggle';
    if (n) top.appendChild(toggle);
    block.appendChild(top);

    const bodyDiv = document.createElement('div');
    bodyDiv.className = depth ? 'reply-body' : 'comment-body';
    bodyDiv.innerHTML = renderCommentText(c.text || '') || '<em style="opacity:0.4">[deleted]</em>';
    block.appendChild(bodyDiv);

    let box = null, isOpen = false;
    const label = () => { toggle.textContent = (isOpen ? '▼ ' : '▶ ') + n + (n === 1 ? ' reply' : ' replies'); };
    function setOpen(v) {
      isOpen = v; label();
      if (!n) return;
      if (v && !box) {
        box = document.createElement('div');
        box.className = 'replies-container';
        box.style.borderLeftColor = colors.accent + (depth % 2 ? '55' : '33');
        (c.children || []).filter(k => k && (k.text || k.author)).forEach(k => box.appendChild(buildComment(k, depth + 1, story, open)));
        block.appendChild(box);
      }
      if (box) box.style.display = v ? 'block' : 'none';
    }
    if (n) { top.addEventListener('click', () => setOpen(!isOpen)); }
    setOpen(!!open && n > 0);
    return block;
  }

  // ── Pulse: the front page as a picture ─────────────────────────────────
  async function loadPulse() {
    listView.innerHTML = '<div id="state-msg"><div class="icon">⏳</div><div class="msg">Reading the front page…</div></div>';
    statusLabel.textContent = '';
    try {
      const res = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=60', cacheSeconds: 120 });
      if (res.status !== 200) throw new Error('API error ' + res.status);
      const st = hitsToPosts(res.data && res.data.hits).map(storyFromPost);
      if (!st.length) throw new Error('the front page came back empty');
      pulseAt = Date.now();
      if (mode !== 'pulse') return;
      paintPulse(st);
    } catch (e) {
      if (mode !== 'pulse') return;
      listView.innerHTML = '<div id="state-msg"><div class="icon">⚠️</div><div class="msg">Could not read the front page</div><div class="sub">' + esc(e.message) + '</div></div>';
    }
  }

  function paintPulse(st) {
    const now = Math.floor(Date.now() / 1000);
    const age = (x) => Math.max(0.1, (now - x.time) / 3600);
    const med = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
    const totalPts = st.reduce((a, x) => a + x.points, 0), totalCm = st.reduce((a, x) => a + x.comments, 0);
    const W = 320, H = 170, pl = 34, pb = 20, pt = 6, pr = 8;
    const maxAge = Math.max(...st.map(age), 1), maxPts = Math.max(...st.map(x => x.points), 10), maxCm = Math.max(...st.map(x => x.comments), 1);
    const X = h => pl + h / maxAge * (W - pl - pr), Y = p => pt + (1 - p / maxPts) * (H - pt - pb);
    const dots = st.map((x, i) => {
      const ratio = x.points ? x.comments / x.points : 0;
      const col = ratio > 1.2 ? colors.down : ratio > 0.6 ? '#f59e0b' : colors.up;
      return '<circle data-i="' + i + '" cx="' + X(age(x)).toFixed(1) + '" cy="' + Y(x.points).toFixed(1) + '" r="' + (2.5 + 7 * Math.sqrt(x.comments / maxCm)).toFixed(1) + '" fill="' + col + '" fill-opacity="0.6" stroke="' + colors.text + '" stroke-opacity="0.3" style="cursor:pointer"><title>' + esc(x.title) + ' — ' + x.points + ' pts, ' + x.comments + ' comments, ' + timeAgo(x.time) + '</title></circle>';
    }).join('');
    const axes = '<line x1="' + pl + '" x2="' + (W - pr) + '" y1="' + (H - pb) + '" y2="' + (H - pb) + '" stroke="' + colors.grid + '"/><line x1="' + pl + '" x2="' + pl + '" y1="' + pt + '" y2="' + (H - pb) + '" stroke="' + colors.grid + '"/>' +
      '<text x="' + (W - pr) + '" y="' + (H - 5) + '" font-size="9" text-anchor="end" fill="' + colors.text + '88">age (hours) →</text><text x="4" y="' + (pt + 8) + '" font-size="9" fill="' + colors.text + '88">pts ' + maxPts + '</text>';
    const doms = {};
    st.forEach(x => { if (x.domain) { const d = doms[x.domain] || (doms[x.domain] = { n: 0, p: 0 }); d.n++; d.p += x.points; } });
    const domRows = Object.entries(doms).sort((a, b) => b[1].p - a[1].p).slice(0, 8);
    const mxP = Math.max(1, ...domRows.map(r => r[1].p));
    const domSvg = domRows.map(([d, v], i) => '<text x="0" y="' + (i * 16 + 11) + '" font-size="10" fill="' + colors.text + '">' + esc(d.slice(0, 22)) + '</text><rect x="130" y="' + (i * 16 + 3) + '" width="' + (v.p / mxP * 150).toFixed(1) + '" height="9" rx="2" fill="' + colors.accent + '"/><text x="' + (134 + v.p / mxP * 150) + '" y="' + (i * 16 + 11) + '" font-size="9" fill="' + colors.text + '99">' + v.p + ' pts · ' + v.n + '</text>').join('');
    const debated = st.filter(x => x.points >= 50).sort((a, b) => b.comments / b.points - a.comments / a.points).slice(0, 5);
    listView.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'pulse';
    wrap.innerHTML = '<div class="tiles"><div><b>' + st.length + '</b><span>stories</span></div><div><b>' + totalPts.toLocaleString() + '</b><span>points</span></div><div><b>' + totalCm.toLocaleString() + '</b><span>comments</span></div><div><b>' + med(st.map(age)).toFixed(1) + 'h</b><span>median age</span></div></div>' +
      '<div><h4>Points vs age · bubble = comments · red = more talk than votes</h4><svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;display:block">' + axes + dots + '</svg></div>' +
      '<div><h4>Domains by points</h4><svg viewBox="0 0 320 ' + (domRows.length * 16 + 2) + '" style="width:100%;display:block">' + domSvg + '</svg></div>' +
      '<div><h4>Most debated (comments per point)</h4><div id="debated"></div></div>';
    listView.appendChild(wrap);
    wrap.querySelectorAll('circle[data-i]').forEach(c => c.addEventListener('click', () => openStory(st[+c.dataset.i])));
    const dbox = wrap.querySelector('#debated');
    debated.forEach(x => {
      const a = document.createElement('div');
      a.style.cssText = 'padding:3px 0;cursor:pointer;font-size:12px;';
      a.innerHTML = '<span style="color:' + colors.accent + '">' + esc(x.title) + '</span> <span style="font-size:10px;color:' + colors.text + '88">' + x.comments + ' comments / ' + x.points + ' pts</span>';
      a.addEventListener('click', () => openStory(x));
      dbox.appendChild(a);
    });
    if (!debated.length) dbox.textContent = 'Nothing above 50 points yet.';
  }

  // quiet auto-refresh while the tab is in view; also keeps the "updated … ago" label honest
  const ticker = setInterval(() => {
    updateStatus();
    if (document.hidden || view !== 'list') return;
    if (mode === 'pulse') { if (pulseAt && Date.now() - pulseAt > 5 * 60000) loadPulse(); return; }
    if (['front', 'newest', 'ask', 'show'].includes(mode) && lastFetchAt && Date.now() - lastFetchAt > 5 * 60000) fetchStories(true);
  }, 30000);
  ctx.onCleanup(() => clearInterval(ticker));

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

    if (view === 'list' && mode === 'pulse') return;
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
    if (mode === 'pulse') { loadPulse(); return; }
    fetchStories();
  });

  // ── Back button ───────────────────────────────────────────────
  backBtn.addEventListener('click', () => {
    showListView();
    renderList();
  });

  // ── Init ──────────────────────────────────────────────────────
  renderTabs();
  paintFilterBar();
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
  } else if (mode === 'pulse') {
    loadPulse();
  } else if (mode === 'saved') {
    allStories = Object.values(savedMap); applyView();
    renderList();
  } else {
    fetchStories();
  }
}
