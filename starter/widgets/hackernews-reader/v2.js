export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persist mode + search query across reloads ──
  const saved = ctx.state;
  let mode = saved.mode || 'top';       // 'top' | 'new' | 'search'
  let searchQuery = saved.searchQuery || '';

  // ── Styles ──
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :root { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
    #hn-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      overflow: hidden;
    }
    #hn-header {
      display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      padding: 10px 12px 8px;
      background: #ff6600;
      flex-shrink: 0;
    }
    #hn-logo {
      font-weight: 700; font-size: 15px; color: #fff;
      white-space: nowrap; letter-spacing: -0.3px;
    }
    #hn-logo span {
      display: inline-block; background: #fff; color: #ff6600;
      padding: 0 4px; margin-right: 4px; border-radius: 2px;
      font-size: 13px;
    }
    .hn-tab {
      background: none; border: none; cursor: pointer;
      color: rgba(255,255,255,0.75); font-size: 13px; font-weight: 500;
      padding: 4px 10px; border-radius: 12px; transition: all 0.15s;
    }
    .hn-tab:hover { color: #fff; background: rgba(255,255,255,0.15); }
    .hn-tab.active { color: #ff6600; background: #fff; font-weight: 600; }
    #hn-search-wrap {
      display: flex; align-items: center; gap: 6px;
      flex: 1; min-width: 160px;
      background: rgba(255,255,255,0.2); border-radius: 16px;
      padding: 4px 10px;
    }
    #hn-search-wrap svg { flex-shrink: 0; opacity: 0.85; }
    #hn-search {
      background: none; border: none; outline: none; flex: 1;
      color: #fff; font-size: 13px; min-width: 0;
    }
    #hn-search::placeholder { color: rgba(255,255,255,0.65); }
    #hn-refresh {
      background: none; border: none; cursor: pointer; color: #fff;
      font-size: 16px; padding: 2px 4px; opacity: 0.85; flex-shrink: 0;
      transition: opacity 0.15s; border-radius: 4px;
    }
    #hn-refresh:hover { opacity: 1; background: rgba(255,255,255,0.15); }
    #hn-list {
      flex: 1; overflow-y: auto; padding: 6px 0;
    }
    #hn-list::-webkit-scrollbar { width: 6px; }
    #hn-list::-webkit-scrollbar-track { background: transparent; }
    #hn-list::-webkit-scrollbar-thumb { background: ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'}; border-radius: 3px; }
    .hn-item {
      display: flex; align-items: baseline; gap: 10px;
      padding: 8px 12px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
      transition: background 0.1s;
    }
    .hn-item:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }
    .hn-rank {
      color: ${dark ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'};
      font-size: 12px; min-width: 22px; text-align: right; flex-shrink: 0;
      font-variant-numeric: tabular-nums;
    }
    .hn-body { flex: 1; min-width: 0; }
    .hn-title-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
    .hn-title {
      font-size: 14px; font-weight: 500; line-height: 1.35;
      color: ${colors.text}; text-decoration: none;
    }
    .hn-title:hover { color: #ff6600; }
    .hn-domain {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.38)'};
      background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
      padding: 1px 5px; border-radius: 3px; white-space: nowrap; flex-shrink: 0;
    }
    .hn-meta {
      margin-top: 3px; font-size: 11.5px;
      color: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
      display: flex; flex-wrap: wrap; align-items: center; gap: 4px;
    }
    .hn-points { color: #ff6600; font-weight: 600; }
    .hn-sep { opacity: 0.4; }
    .hn-author {
      color: ${dark ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.55)'};
      text-decoration: none; font-weight: 500;
    }
    .hn-author:hover { color: #ff6600; }
    .hn-comments {
      color: ${dark ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.55)'};
      text-decoration: none;
    }
    .hn-comments:hover { color: #ff6600; }
    #hn-status {
      padding: 40px 20px; text-align: center;
      color: ${dark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.35)'};
      font-size: 14px;
    }
    .spin { display: inline-block; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    #hn-footer {
      padding: 6px 12px; font-size: 11px; text-align: center; flex-shrink: 0;
      color: ${dark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)'};
      border-top: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
    }
  `;
  document.head.appendChild(style);

  // ── DOM ──
  const root = document.createElement('div');
  root.id = 'hn-root';
  ctx.mount.appendChild(root);

  root.innerHTML = `
    <div id="hn-header">
      <div id="hn-logo"><span>Y</span>Hacker News</div>
      <button class="hn-tab${mode === 'top' ? ' active' : ''}" data-mode="top">Top</button>
      <button class="hn-tab${mode === 'new' ? ' active' : ''}" data-mode="new">New</button>
      <div id="hn-search-wrap">
        <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="white" stroke-width="2.2">
          <circle cx="8.5" cy="8.5" r="5.5"/><line x1="13" y1="13" x2="18" y2="18"/>
        </svg>
        <input id="hn-search" type="text" placeholder="Search stories…" value="${searchQuery.replace(/"/g, '&quot;')}">
      </div>
      <button id="hn-refresh" title="Refresh">↻</button>
    </div>
    <div id="hn-list"><div id="hn-status"><span class="spin">↻</span> Loading…</div></div>
    <div id="hn-footer">Powered by Algolia HN Search API</div>
  `;

  const listEl = root.querySelector('#hn-list');
  const searchEl = root.querySelector('#hn-search');
  const refreshBtn = root.querySelector('#hn-refresh');
  const tabs = root.querySelectorAll('.hn-tab');

  // ── Helpers ──
  function getDomain(url) {
    if (!url) return null;
    try {
      let h = new URL(url).hostname;
      return h.replace(/^www\./, '');
    } catch { return null; }
  }

  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function extractLink(text) {
    // text field: first line = title, optional second line = submitted URL
    if (!text) return null;
    const lines = text.split('\n');
    if (lines.length > 1) {
      const candidate = lines[lines.length - 1].trim();
      if (candidate.startsWith('http')) return candidate;
    }
    return null;
  }

  function setTabs() {
    tabs.forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
  }

  // ── Render stories ──
  function renderStories(posts) {
    if (!posts.length) {
      listEl.innerHTML = `<div id="hn-status">No stories found.</div>`;
      return;
    }
    listEl.innerHTML = posts.map((p, i) => {
      // Extract the submitted external URL from text (second line) or fall back to discussion url
      const submittedUrl = extractLink(p.text);
      const titleLine = p.text ? p.text.split('\n')[0] : '(untitled)';
      const articleUrl = submittedUrl || p.url;
      const domain = submittedUrl ? getDomain(submittedUrl) : null;
      const discussUrl = p.url; // always the discussion page
      const points = p.metrics?.likes ?? 0;
      const comments = p.metrics?.replies ?? 0;
      const ago = p.createdAt ? timeAgo(p.createdAt) : '';
      const author = p.author || p.handle || '';

      return `
        <div class="hn-item">
          <div class="hn-rank">${i + 1}</div>
          <div class="hn-body">
            <div class="hn-title-row">
              <a class="hn-title" href="${articleUrl}" target="_blank" rel="noopener">${titleLine}</a>
              ${domain ? `<span class="hn-domain">${domain}</span>` : ''}
            </div>
            <div class="hn-meta">
              <span class="hn-points">▲ ${points}</span>
              <span class="hn-sep">·</span>
              <a class="hn-author" href="https://news.ycombinator.com/user?id=${encodeURIComponent(author)}" target="_blank" rel="noopener">${author}</a>
              <span class="hn-sep">·</span>
              <span>${ago}</span>
              <span class="hn-sep">·</span>
              <a class="hn-comments" href="${discussUrl}" target="_blank" rel="noopener">💬 ${comments}</a>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  // ── Fetch ──
  async function load() {
    listEl.innerHTML = `<div id="hn-status"><span class="spin">↻</span> Loading…</div>`;
    try {
      let posts;
      if (mode === 'search' && searchQuery.trim()) {
        posts = await ctx.data.feed({ provider: 'hackernews', query: searchQuery.trim(), limit: 30 });
      } else if (mode === 'new') {
        // Newest via direct API (search_by_date)
        const res = await ctx.data.http({
          url: `https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30`,
          cacheSeconds: 60
        });
        if (res.status !== 200) throw new Error(`API error ${res.status}`);
        posts = (res.data?.hits || []).map(h => ({
          text: h.title + (h.url ? '\n' + h.url : ''),
          url: `https://news.ycombinator.com/item?id=${h.objectID}`,
          author: h.author,
          createdAt: h.created_at_i,
          metrics: { likes: h.points ?? 0, replies: h.num_comments ?? 0 }
        }));
      } else {
        // Top / front page
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }
      renderStories(posts);
    } catch (err) {
      listEl.innerHTML = `<div id="hn-status">⚠ ${err.message || 'Failed to load'}</div>`;
    }
  }

  // ── Tab click ──
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      mode = tab.dataset.mode;
      setTabs();
      ctx.setState({ mode, searchQuery });
      load();
    });
  });

  // ── Search ──
  let searchTimer = null;
  searchEl.addEventListener('input', () => {
    searchQuery = searchEl.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (searchQuery.trim()) {
        mode = 'search';
        setTabs();
        ctx.setState({ mode, searchQuery });
        load();
      } else if (mode === 'search') {
        mode = 'top';
        setTabs();
        ctx.setState({ mode, searchQuery: '' });
        load();
      }
    }, 400);
  });

  searchEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      clearTimeout(searchTimer);
      searchQuery = searchEl.value;
      if (searchQuery.trim()) {
        mode = 'search';
      } else if (mode === 'search') {
        mode = 'top';
      }
      setTabs();
      ctx.setState({ mode, searchQuery });
      load();
    }
  });

  // ── Refresh ──
  refreshBtn.addEventListener('click', load);

  // ── Initial load ──
  load();

  ctx.onCleanup(() => {
    clearTimeout(searchTimer);
    style.remove();
  });
}
