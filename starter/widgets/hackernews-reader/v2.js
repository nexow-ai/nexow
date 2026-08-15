export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Restore persisted mode ---
  let mode = ctx.state.mode || 'front';
  let searchQuery = ctx.state.searchQuery || '';

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    #hn-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      background: ${colors.background};
      color: ${colors.text};
      font-family: system-ui, -apple-system, sans-serif;
      font-size: 13px;
    }
    #hn-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px 8px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.09)'};
      flex-shrink: 0;
      flex-wrap: wrap;
    }
    .hn-logo {
      font-weight: 800;
      font-size: 15px;
      color: #ff6600;
      letter-spacing: -0.5px;
      flex-shrink: 0;
    }
    .hn-tabs {
      display: flex;
      gap: 4px;
      flex-shrink: 0;
    }
    .hn-tab {
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      background: transparent;
      color: ${colors.text};
      font-size: 12px;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
    }
    .hn-tab:hover {
      background: ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)'};
    }
    .hn-tab.active {
      background: #ff6600;
      border-color: #ff6600;
      color: #fff;
      font-weight: 600;
    }
    #hn-search-row {
      display: flex;
      gap: 6px;
      align-items: center;
      padding: 6px 12px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.09)'};
      flex-shrink: 0;
    }
    #hn-search-row.hidden { display: none; }
    #hn-search-input {
      flex: 1;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.18)'};
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)'};
      color: ${colors.text};
      font-size: 13px;
      outline: none;
    }
    #hn-search-input:focus {
      border-color: #ff6600;
    }
    #hn-search-btn {
      padding: 6px 12px;
      border-radius: 6px;
      border: none;
      background: #ff6600;
      color: #fff;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    #hn-search-btn:hover { background: #e55d00; }
    .hn-refresh-btn {
      margin-left: auto;
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      background: transparent;
      color: ${colors.text};
      cursor: pointer;
      font-size: 14px;
      flex-shrink: 0;
    }
    .hn-refresh-btn:hover { background: ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)'}; }
    #hn-list {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0;
    }
    .hn-item {
      display: grid;
      grid-template-columns: 32px 1fr;
      gap: 0 8px;
      padding: 8px 12px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)'};
      align-items: start;
      transition: background 0.1s;
    }
    .hn-item:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }
    .hn-rank {
      font-size: 13px;
      font-weight: 700;
      color: ${dark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.25)'};
      text-align: right;
      padding-top: 2px;
      user-select: none;
    }
    .hn-title-row {
      display: flex;
      align-items: baseline;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 3px;
    }
    .hn-title {
      font-size: 13px;
      font-weight: 600;
      color: ${colors.text};
      text-decoration: none;
      line-height: 1.35;
    }
    .hn-title:hover { color: #ff6600; }
    .hn-domain {
      font-size: 11px;
      color: ${dark ? 'rgba(255,255,255,0.38)' : 'rgba(0,0,0,0.38)'};
      flex-shrink: 0;
    }
    .hn-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 11px;
      color: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
    }
    .hn-pts {
      color: #ff6600;
      font-weight: 600;
    }
    .hn-cmts {
      color: ${dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.5)'};
      text-decoration: none;
    }
    .hn-cmts:hover { color: #ff6600; }
    #hn-status {
      padding: 32px 16px;
      text-align: center;
      color: ${dark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.4)'};
      font-size: 13px;
    }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'hn-root';
  ctx.mount.appendChild(root);

  // Header
  const header = document.createElement('div');
  header.id = 'hn-header';
  header.innerHTML = `<span class="hn-logo">HN</span>`;

  const tabs = document.createElement('div');
  tabs.className = 'hn-tabs';
  const tabDefs = [
    { id: 'front',  label: 'Front Page' },
    { id: 'new',    label: 'Newest' },
    { id: 'search', label: '🔍 Search' },
  ];
  tabDefs.forEach(({ id, label }) => {
    const btn = document.createElement('button');
    btn.className = 'hn-tab' + (mode === id ? ' active' : '');
    btn.textContent = label;
    btn.dataset.mode = id;
    tabs.appendChild(btn);
  });
  header.appendChild(tabs);

  const refreshBtn = document.createElement('button');
  refreshBtn.className = 'hn-refresh-btn';
  refreshBtn.title = 'Refresh';
  refreshBtn.textContent = '↻';
  header.appendChild(refreshBtn);
  root.appendChild(header);

  // Search row
  const searchRow = document.createElement('div');
  searchRow.id = 'hn-search-row';
  if (mode !== 'search') searchRow.classList.add('hidden');
  searchRow.innerHTML = `
    <input id="hn-search-input" type="text" placeholder="Search stories…" value="${searchQuery.replace(/"/g, '&quot;')}">
    <button id="hn-search-btn">Search</button>
  `;
  root.appendChild(searchRow);

  // List
  const list = document.createElement('div');
  list.id = 'hn-list';
  list.innerHTML = '<div id="hn-status">Loading…</div>';
  root.appendChild(list);

  // --- Helpers ---
  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return `${s}s ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.floor(h / 24)}d ago`;
  }

  function parseDomain(url) {
    if (!url) return null;
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch { return null; }
  }

  // Map a raw Algolia hit to a display row
  function hitToRow(h) {
    return {
      id: h.objectID,
      title: h.title || '(untitled)',
      url: h.url || null,
      discussionUrl: `https://news.ycombinator.com/item?id=${h.objectID}`,
      domain: parseDomain(h.url),
      points: h.points || 0,
      comments: h.num_comments || 0,
      author: h.author || '?',
      createdAt: h.created_at_i || 0,
    };
  }

  // Map a SocialPost to a display row (front page / keyword search)
  function postToRow(post, i) {
    const lines = (post.text || '').split('\n');
    const title = lines[0] || '(untitled)';
    const extUrl = lines.length > 1 && lines[1].startsWith('http') ? lines[1].trim() : null;
    return {
      id: post.id,
      title,
      url: extUrl,
      discussionUrl: post.url || `https://news.ycombinator.com/item?id=${post.id}`,
      domain: parseDomain(extUrl),
      points: post.metrics?.likes ?? 0,
      comments: post.metrics?.replies ?? 0,
      author: post.author || post.handle || '?',
      createdAt: post.createdAt || 0,
    };
  }

  function renderRows(rows) {
    if (!rows.length) {
      list.innerHTML = '<div id="hn-status">No stories found.</div>';
      return;
    }
    list.innerHTML = '';
    rows.forEach((row, i) => {
      const href = row.url || row.discussionUrl;
      const item = document.createElement('div');
      item.className = 'hn-item';
      item.innerHTML = `
        <div class="hn-rank">${i + 1}</div>
        <div class="hn-content">
          <div class="hn-title-row">
            <a class="hn-title" href="${href}" target="_blank" rel="noopener">${row.title}</a>
            ${row.domain ? `<span class="hn-domain">(${row.domain})</span>` : ''}
          </div>
          <div class="hn-meta">
            <span class="hn-pts">▲ ${row.points}</span>
            <span>by ${row.author}</span>
            <span>${timeAgo(row.createdAt)}</span>
            <a class="hn-cmts" href="${row.discussionUrl}" target="_blank" rel="noopener">💬 ${row.comments}</a>
          </div>
        </div>
      `;
      list.appendChild(item);
    });
  }

  async function load() {
    list.innerHTML = '<div id="hn-status">Loading…</div>';
    try {
      if (mode === 'front') {
        const posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
        renderRows((posts || []).map(postToRow));

      } else if (mode === 'new') {
        const res = await ctx.data.http({
          url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30',
          cacheSeconds: 60,
        });
        if (res.status !== 200) {
          list.innerHTML = `<div id="hn-status">Error ${res.status} fetching newest stories.</div>`;
          return;
        }
        renderRows((res.data?.hits || []).map(hitToRow));

      } else {
        // search mode
        const q = document.getElementById('hn-search-input')?.value.trim() || searchQuery;
        if (!q) {
          list.innerHTML = '<div id="hn-status">Enter a keyword and press Search.</div>';
          return;
        }
        const posts = await ctx.data.feed({ provider: 'hackernews', query: q, limit: 30 });
        renderRows((posts || []).map(postToRow));
      }
    } catch (e) {
      list.innerHTML = `<div id="hn-status">Error: ${e.message}</div>`;
    }
  }

  function setMode(m) {
    mode = m;
    ctx.setState({ mode, searchQuery });
    tabs.querySelectorAll('.hn-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === m);
    });
    searchRow.classList.toggle('hidden', m !== 'search');
    if (m !== 'search') {
      load();
    } else if (searchQuery) {
      load();
    } else {
      list.innerHTML = '<div id="hn-status">Enter a keyword and press Search.</div>';
    }
  }

  // --- Events ---
  tabs.addEventListener('click', e => {
    const btn = e.target.closest('.hn-tab');
    if (btn) setMode(btn.dataset.mode);
  });

  refreshBtn.addEventListener('click', () => load());

  const searchInput = document.getElementById('hn-search-input');
  const searchBtn   = document.getElementById('hn-search-btn');

  function doSearch() {
    const q = searchInput?.value.trim() || '';
    searchQuery = q;
    ctx.setState({ mode, searchQuery });
    load();
  }

  searchBtn?.addEventListener('click', doSearch);
  searchInput?.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  // --- Initial load ---
  if (mode === 'search' && !searchQuery) {
    list.innerHTML = '<div id="hn-status">Enter a keyword and press Search.</div>';
  } else {
    load();
  }

  ctx.onCleanup(() => style.remove());
}
