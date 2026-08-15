export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ── */
  let { mode = 'front', query: savedQuery = '' } = ctx.state;
  let currentQuery = savedQuery;

  /* ── durable per-story flags (ctx.store) ── */
  async function getRead() {
    const items = await ctx.store.list();
    const set = new Set();
    items.forEach(i => { if (i.key.startsWith('read:')) set.add(i.key.slice(5)); });
    return set;
  }
  async function getSaved() {
    const items = await ctx.store.list();
    const map = new Map();
    items.forEach(i => { if (i.key.startsWith('saved:')) map.set(i.key.slice(6), i.value); });
    return map;
  }
  async function markRead(id) { await ctx.store.put('read:' + id, true); }
  async function toggleSave(id, story) {
    const key = 'saved:' + id;
    const existing = await ctx.store.get(key);
    if (existing) { await ctx.store.delete(key); return false; }
    else { await ctx.store.put(key, story); return true; }
  }

  /* ── root styles ── */
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;`;

  /* ── header ── */
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 14px 6px;flex-shrink:0;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;`;

  const logo = document.createElement('span');
  logo.innerHTML = `<span style="background:#f60;color:#fff;font-weight:700;font-size:13px;padding:1px 5px;border-radius:3px;">Y</span>`;

  const title = document.createElement('span');
  title.style.cssText = `font-weight:700;font-size:15px;color:${colors.text};margin-right:4px;`;
  title.textContent = 'Hacker News';

  /* tabs */
  const tabBar = document.createElement('div');
  tabBar.style.cssText = `display:flex;gap:4px;margin-left:auto;`;
  const tabs = ['front','newest','saved','search'].map(id => {
    const label = id === 'front' ? 'Front Page' : id === 'newest' ? 'Newest' : id === 'saved' ? '★ Saved' : '🔍 Search';
    const btn = document.createElement('button');
    btn.dataset.tab = id;
    btn.textContent = label;
    btn.style.cssText = `border:none;border-radius:14px;padding:4px 11px;font-size:12px;cursor:pointer;font-weight:600;transition:background .15s;`;
    btn.onclick = () => { mode = id; ctx.setState({ mode, query: currentQuery }); renderList(); };
    tabBar.appendChild(btn);
    return btn;
  });

  /* search bar */
  const searchBar = document.createElement('div');
  searchBar.style.cssText = `display:flex;gap:6px;width:100%;margin-top:4px;`;
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search stories…';
  searchInput.value = savedQuery;
  searchInput.style.cssText = `flex:1;padding:5px 10px;border-radius:8px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:13px;outline:none;`;
  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `padding:5px 12px;border-radius:8px;border:none;background:${colors.accent};color:#fff;font-size:13px;cursor:pointer;font-weight:600;`;
  const doSearch = () => {
    currentQuery = searchInput.value.trim();
    ctx.setState({ mode: 'search', query: currentQuery });
    mode = 'search';
    renderList();
  };
  searchBtn.onclick = doSearch;
  searchInput.onkeydown = e => { if (e.key === 'Enter') doSearch(); };
  searchBar.append(searchInput, searchBtn);

  const refreshBtn = document.createElement('button');
  refreshBtn.title = 'Refresh';
  refreshBtn.textContent = '↻';
  refreshBtn.style.cssText = `border:none;background:none;color:${colors.text};font-size:18px;cursor:pointer;padding:0 2px;margin-left:2px;opacity:.7;`;
  refreshBtn.onclick = () => renderList();

  header.append(logo, title, tabBar, refreshBtn);
  ctx.mount.appendChild(header);

  /* search row (shown only in search mode) */
  const searchRow = document.createElement('div');
  searchRow.style.cssText = `padding:6px 14px 2px;flex-shrink:0;`;
  ctx.mount.appendChild(searchRow);

  /* ── content area ── */
  const content = document.createElement('div');
  content.style.cssText = `flex:1;overflow-y:auto;padding:0 14px 14px;`;
  ctx.mount.appendChild(content);

  function applyTabs() {
    tabs.forEach(btn => {
      const active = btn.dataset.tab === mode;
      btn.style.background = active ? colors.accent : (dark ? '#333' : '#eee');
      btn.style.color = active ? '#fff' : colors.text;
    });
    if (mode === 'search') { searchRow.appendChild(searchBar); }
    else if (searchBar.parentNode) searchBar.parentNode.removeChild(searchBar);
  }

  /* ── helpers ── */
  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000 - unix);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  }
  function domain(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  /* ── list view ── */
  async function renderList() {
    applyTabs();
    content.innerHTML = `<div style="padding:30px;text-align:center;opacity:.5;font-size:13px;">Loading…</div>`;

    try {
      let posts;
      if (mode === 'search') {
        if (!currentQuery) {
          content.innerHTML = `<div style="padding:30px;text-align:center;opacity:.5;font-size:13px;">Type a keyword and press Search.</div>`;
          return;
        }
        posts = await ctx.data.feed({ provider: 'hackernews', query: currentQuery, limit: 30 });
      } else if (mode === 'newest') {
        const r = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30' });
        posts = (r.data?.hits || []).map(h => ({
          id: h.objectID, _raw: h,
          text: h.title + (h.url ? '\n' + h.url : ''),
          author: h.author, createdAt: h.created_at_i,
          metrics: { likes: h.points || 0, replies: h.num_comments || 0 },
          url: `https://news.ycombinator.com/item?id=${h.objectID}`
        }));
      } else if (mode === 'saved') {
        const saved = await getSaved();
        if (saved.size === 0) {
          content.innerHTML = `<div style="padding:30px;text-align:center;opacity:.5;font-size:13px;">No saved stories yet. Bookmark a story with ★.</div>`;
          return;
        }
        const [readSet] = await Promise.all([getRead()]);
        renderStories([...saved.values()], readSet, saved);
        return;
      } else {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }

      if (!posts || posts.length === 0) {
        content.innerHTML = `<div style="padding:30px;text-align:center;opacity:.5;font-size:13px;">No stories found.</div>`;
        return;
      }

      // normalize to a common story shape
      const stories = posts.map((p, i) => {
        const lines = (p.text || '').split('\n');
        const storyTitle = lines[0] || '(no title)';
        const storyUrl = lines[1] || p.url || '';
        return {
          id: String(p.id),
          rank: i + 1,
          title: storyTitle,
          url: storyUrl,
          discussionUrl: p.url || `https://news.ycombinator.com/item?id=${p.id}`,
          author: p.author || p.handle || '',
          createdAt: p.createdAt,
          points: p.metrics?.likes ?? 0,
          comments: p.metrics?.replies ?? 0,
        };
      });

      const [readSet, savedMap] = await Promise.all([getRead(), getSaved()]);
      renderStories(stories, readSet, savedMap);
    } catch (e) {
      content.innerHTML = `<div style="padding:24px;color:#c00;font-size:13px;">Error: ${e.message}</div>`;
    }
  }

  function renderStories(stories, readSet, savedMap) {
    content.innerHTML = '';
    stories.forEach((story, i) => {
      const isRead = readSet.has(String(story.id));
      const isSaved = savedMap.has(String(story.id));
      const dm = domain(story.url);

      const row = document.createElement('div');
      row.style.cssText = `
        display:flex;align-items:flex-start;gap:10px;
        padding:10px 0;
        border-bottom:1px solid ${colors.grid};
        opacity:${isRead ? '0.45' : '1'};
        transition:opacity .2s;
      `;

      /* rank */
      const rank = document.createElement('div');
      rank.style.cssText = `min-width:24px;text-align:right;font-size:12px;color:${colors.text};opacity:.4;padding-top:2px;font-weight:600;`;
      rank.textContent = (story.rank || i + 1) + '.';

      /* body */
      const body = document.createElement('div');
      body.style.cssText = `flex:1;min-width:0;`;

      const titleLine = document.createElement('div');
      titleLine.style.cssText = `display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;`;

      const titleLink = document.createElement('a');
      titleLink.href = story.url || story.discussionUrl || '#';
      titleLink.target = '_blank';
      titleLink.rel = 'noopener';
      titleLink.textContent = story.title;
      titleLink.style.cssText = `font-size:14px;font-weight:600;color:${colors.text};text-decoration:none;line-height:1.35;`;
      titleLink.onmouseenter = () => { titleLink.style.textDecoration = 'underline'; };
      titleLink.onmouseleave = () => { titleLink.style.textDecoration = 'none'; };

      if (dm) {
        const domSpan = document.createElement('span');
        domSpan.style.cssText = `font-size:11px;color:${colors.accent};opacity:.75;white-space:nowrap;`;
        domSpan.textContent = dm;
        titleLine.append(titleLink, domSpan);
      } else {
        titleLine.append(titleLink);
      }

      const meta = document.createElement('div');
      meta.style.cssText = `font-size:11px;color:${colors.text};opacity:.55;margin-top:3px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;`;

      const pts = document.createElement('span');
      pts.textContent = `▲ ${story.points}`;
      const auth = document.createElement('span');
      auth.textContent = `by ${story.author}`;
      const ago = document.createElement('span');
      ago.textContent = timeAgo(story.createdAt);

      const cmtLink = document.createElement('a');
      cmtLink.href = '#';
      cmtLink.style.cssText = `color:${colors.accent};text-decoration:none;font-weight:600;`;
      cmtLink.textContent = `💬 ${story.comments}`;
      cmtLink.title = 'Open comment thread';
      cmtLink.onclick = e => { e.preventDefault(); openThread(story); };

      meta.append(pts, auth, ago, cmtLink);
      body.append(titleLine, meta);

      /* actions */
      const actions = document.createElement('div');
      actions.style.cssText = `display:flex;flex-direction:column;gap:4px;align-items:center;padding-top:2px;`;

      const saveBtn = document.createElement('button');
      saveBtn.title = isSaved ? 'Remove from saved' : 'Save story';
      saveBtn.textContent = isSaved ? '★' : '☆';
      saveBtn.style.cssText = `border:none;background:none;cursor:pointer;font-size:16px;color:${isSaved ? '#f5a623' : colors.text};opacity:${isSaved ? '1' : '0.4'};padding:0;line-height:1;transition:color .15s,opacity .15s;`;
      saveBtn.onmouseenter = () => { saveBtn.style.opacity = '1'; };
      saveBtn.onmouseleave = () => { if (!savedMap.has(String(story.id))) saveBtn.style.opacity = '0.4'; };
      saveBtn.onclick = async () => {
        const nowSaved = await toggleSave(String(story.id), story);
        saveBtn.textContent = nowSaved ? '★' : '☆';
        saveBtn.style.color = nowSaved ? '#f5a623' : colors.text;
        saveBtn.style.opacity = nowSaved ? '1' : '0.4';
        if (nowSaved) savedMap.set(String(story.id), story);
        else savedMap.delete(String(story.id));
      };

      actions.append(saveBtn);

      row.append(rank, body, actions);

      /* clicking title area opens thread + marks read */
      titleLink.addEventListener('click', async () => {
        await markRead(String(story.id));
        row.style.opacity = '0.45';
        readSet.add(String(story.id));
      });

      /* clicking comment count opens thread */
      cmtLink.addEventListener('click', async () => {
        await markRead(String(story.id));
        row.style.opacity = '0.45';
        readSet.add(String(story.id));
      });

      content.appendChild(row);
    });
  }

  /* ── thread / comment view ── */
  async function openThread(story) {
    content.innerHTML = `<div style="padding:30px;text-align:center;opacity:.5;font-size:13px;">Loading comments…</div>`;
    await markRead(String(story.id));

    try {
      const r = await ctx.data.http({ url: `https://hn.algolia.com/api/v1/items/${story.id}` });
      if (r.status !== 200 || !r.data) throw new Error(`HTTP ${r.status}`);
      const item = r.data;

      content.innerHTML = '';

      /* back bar */
      const backBar = document.createElement('div');
      backBar.style.cssText = `display:flex;align-items:center;gap:10px;padding:10px 0 8px;border-bottom:1px solid ${colors.grid};margin-bottom:8px;`;
      const backBtn = document.createElement('button');
      backBtn.textContent = '← Back';
      backBtn.style.cssText = `border:none;background:none;color:${colors.accent};font-size:13px;font-weight:700;cursor:pointer;padding:0;`;
      backBtn.onclick = () => renderList();

      /* save button in thread view */
      const savedMap = await getSaved();
      const isSaved = savedMap.has(String(story.id));
      const saveBtn2 = document.createElement('button');
      saveBtn2.textContent = isSaved ? '★ Saved' : '☆ Save';
      saveBtn2.style.cssText = `border:1px solid ${colors.grid};border-radius:8px;background:none;cursor:pointer;font-size:12px;font-weight:600;padding:3px 9px;color:${isSaved ? '#f5a623' : colors.text};margin-left:auto;`;
      saveBtn2.onclick = async () => {
        const nowSaved = await toggleSave(String(story.id), story);
        saveBtn2.textContent = nowSaved ? '★ Saved' : '☆ Save';
        saveBtn2.style.color = nowSaved ? '#f5a623' : colors.text;
      };

      backBar.append(backBtn, saveBtn2);
      content.appendChild(backBar);

      /* story header */
      const storyHead = document.createElement('div');
      storyHead.style.cssText = `margin-bottom:12px;`;
      const storyTitle = document.createElement('a');
      storyTitle.href = story.url || story.discussionUrl;
      storyTitle.target = '_blank';
      storyTitle.rel = 'noopener';
      storyTitle.textContent = story.title;
      storyTitle.style.cssText = `font-size:15px;font-weight:700;color:${colors.text};text-decoration:none;display:block;margin-bottom:4px;line-height:1.35;`;
      const storyMeta = document.createElement('div');
      storyMeta.style.cssText = `font-size:11px;opacity:.55;`;
      storyMeta.textContent = `▲ ${story.points}  ·  by ${story.author}  ·  ${timeAgo(story.createdAt)}  ·  ${story.comments} comments`;
      storyHead.append(storyTitle, storyMeta);
      content.appendChild(storyHead);

      /* comments */
      const topChildren = item.children || [];
      if (topChildren.length === 0) {
        const none = document.createElement('div');
        none.style.cssText = `padding:20px;text-align:center;opacity:.45;font-size:13px;`;
        none.textContent = 'No comments yet.';
        content.appendChild(none);
        return;
      }

      function renderComment(node, depth) {
        if (!node || node.type === 'pollopt') return null;
        const wrap = document.createElement('div');
        wrap.style.cssText = `margin-left:${depth * 14}px;border-left:2px solid ${depth === 0 ? colors.accent : colors.grid};padding-left:10px;margin-top:8px;`;

        const cmtHeader = document.createElement('div');
        cmtHeader.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:3px;`;

        const author = document.createElement('span');
        author.style.cssText = `font-size:11px;font-weight:700;color:${colors.accent};`;
        author.textContent = node.author || '[deleted]';

        const ago2 = document.createElement('span');
        ago2.style.cssText = `font-size:11px;opacity:.45;`;
        ago2.textContent = node.created_at_i ? timeAgo(node.created_at_i) : '';

        const kids = node.children || [];
        let repliesExpanded = false;

        let toggleBtn = null;
        if (kids.length > 0 && depth === 0) {
          toggleBtn = document.createElement('button');
          toggleBtn.style.cssText = `border:none;background:none;cursor:pointer;font-size:11px;color:${colors.text};opacity:.5;margin-left:auto;padding:0;font-weight:600;`;
          toggleBtn.textContent = `▶ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;
        }

        cmtHeader.append(author, ago2);
        if (toggleBtn) cmtHeader.append(toggleBtn);

        const bodyEl = document.createElement('div');
        bodyEl.style.cssText = `font-size:12px;line-height:1.5;color:${colors.text};opacity:.85;`;
        if (node.text) {
          bodyEl.innerHTML = node.text; // HN returns HTML
          // make links safe and openable
          bodyEl.querySelectorAll('a').forEach(a => { a.target = '_blank'; a.rel = 'noopener'; });
        } else {
          bodyEl.style.opacity = '.35';
          bodyEl.textContent = '[deleted]';
        }

        const repliesContainer = document.createElement('div');
        repliesContainer.style.display = 'none';

        wrap.append(cmtHeader, bodyEl, repliesContainer);

        if (toggleBtn) {
          toggleBtn.onclick = () => {
            repliesExpanded = !repliesExpanded;
            if (repliesExpanded) {
              if (repliesContainer.children.length === 0) {
                kids.forEach(kid => {
                  const child = renderComment(kid, 0);
                  if (child) repliesContainer.appendChild(child);
                });
              }
              repliesContainer.style.display = 'block';
              toggleBtn.textContent = `▼ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;
              toggleBtn.style.opacity = '1';
            } else {
              repliesContainer.style.display = 'none';
              toggleBtn.textContent = `▶ ${kids.length} repl${kids.length === 1 ? 'y' : 'ies'}`;
              toggleBtn.style.opacity = '0.5';
            }
          };
        }

        return wrap;
      }

      topChildren.forEach(child => {
        const el = renderComment(child, 0);
        if (el) content.appendChild(el);
      });

    } catch (e) {
      content.innerHTML = `<div style="padding:24px;color:#c00;font-size:13px;">Failed to load comments: ${e.message}</div>`;
    }
  }

  /* ── initial render ── */
  renderList();
}
