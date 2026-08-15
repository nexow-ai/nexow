export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── Fonts ── */
  const font = document.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap';
  document.head.appendChild(font);

  /* ── State ── */
  let mode = ctx.state.mode || 'top';   // 'top' | 'new' | 'search' | 'saved'
  let query = ctx.state.query || '';
  let stories = [];
  let cursor = -1;                       // keyboard-selected index
  let openStory = null;                  // { id, title, url, points, author, time, comments }
  let comments = [];
  let readSet = new Set();
  let savedMap = new Map();              // id -> story object
  let loading = false;
  let errorMsg = '';
  let commentLoading = false;
  let commentError = '';
  let debounceTimer = null;
  let expandedComments = new Set();

  /* ── Load persisted read/saved from ctx.store ── */
  const storeItems = await ctx.store.list();
  for (const item of storeItems) {
    if (item.key.startsWith('read:')) readSet.add(item.key.slice(5));
    if (item.key.startsWith('saved:')) savedMap.set(item.key.slice(6), item.value);
  }

  /* ── Root layout ── */
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text};
    font-family:'Inter',sans-serif; font-size:13px;
  `;

  /* ── Header ── */
  const header = document.createElement('div');
  header.style.cssText = `
    display:flex; align-items:center; gap:8px; padding:8px 12px;
    border-bottom:1px solid ${dark ? '#2a2a2a' : '#e5e5e5'};
    flex-shrink:0; flex-wrap:wrap;
  `;

  const logo = document.createElement('span');
  logo.innerHTML = `<span style="background:#ff6600;color:#fff;font-weight:700;padding:2px 6px;border-radius:3px;font-size:12px;letter-spacing:.3px">YC</span>`;
  header.appendChild(logo);

  const tabs = ['top','new','search','saved'];
  const tabLabels = { top:'Top', new:'New', search:'Search', saved:'🔖 Saved' };
  const tabEls = {};
  const tabBar = document.createElement('div');
  tabBar.style.cssText = 'display:flex;gap:4px;';
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.textContent = tabLabels[t];
    btn.style.cssText = `
      background:none; border:none; cursor:pointer; padding:4px 10px;
      border-radius:4px; font-size:12px; font-weight:500;
      font-family:'Inter',sans-serif;
      color:${colors.text}; opacity:.55; transition:opacity .15s,background .15s;
    `;
    btn.addEventListener('mouseenter', () => { if (mode !== t) btn.style.opacity='.85'; });
    btn.addEventListener('mouseleave', () => { if (mode !== t) btn.style.opacity='.55'; });
    btn.addEventListener('click', () => switchMode(t));
    tabEls[t] = btn;
    tabBar.appendChild(btn);
  }
  header.appendChild(tabBar);

  /* Search input */
  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = 'flex:1; min-width:120px; max-width:260px; position:relative;';
  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search stories…';
  searchInput.value = query;
  searchInput.style.cssText = `
    width:100%; box-sizing:border-box; padding:5px 10px;
    border-radius:6px; border:1px solid ${dark ? '#333' : '#ddd'};
    background:${dark ? '#1a1a1a' : '#f5f5f5'}; color:${colors.text};
    font-size:12px; font-family:'Inter',sans-serif; outline:none;
  `;
  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim();
    clearTimeout(debounceTimer);
    if (query) {
      debounceTimer = setTimeout(() => switchMode('search'), 350);
    }
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(debounceTimer); if (query) switchMode('search'); }
    if (e.key === 'Escape') { e.stopPropagation(); searchInput.blur(); }
  });
  searchWrap.appendChild(searchInput);
  header.appendChild(searchWrap);

  /* Refresh */
  const refreshBtn = document.createElement('button');
  refreshBtn.title = 'Refresh (r)';
  refreshBtn.textContent = '⟳';
  refreshBtn.style.cssText = `
    background:none; border:none; cursor:pointer; font-size:16px;
    color:${colors.text}; opacity:.5; padding:2px 4px; margin-left:auto;
  `;
  refreshBtn.addEventListener('click', () => loadStories());
  header.appendChild(refreshBtn);

  ctx.mount.appendChild(header);

  /* ── Body (list / detail) ── */
  const body = document.createElement('div');
  body.style.cssText = 'flex:1; overflow-y:auto; position:relative;';
  ctx.mount.appendChild(body);

  /* ── Story list pane ── */
  const listPane = document.createElement('div');
  listPane.style.cssText = 'padding:4px 0;';
  body.appendChild(listPane);

  /* ── Detail pane ── */
  const detailPane = document.createElement('div');
  detailPane.style.cssText = 'display:none; padding:0;';
  body.appendChild(detailPane);

  /* ── Helpers ── */
  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  }
  function domain(url) {
    if (!url) return '';
    try { return new URL(url).hostname.replace(/^www\./,''); } catch { return ''; }
  }
  function esc(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }
  function pl(n, w) { return `${n} ${w}${n===1?'':'s'}`; }

  function updateTabStyles() {
    for (const t of tabs) {
      const btn = tabEls[t];
      if (t === mode) {
        btn.style.background = dark ? '#2a2a2a' : '#eee';
        btn.style.opacity = '1';
        btn.style.color = colors.accent || '#ff6600';
      } else {
        btn.style.background = 'none';
        btn.style.opacity = '.55';
        btn.style.color = colors.text;
      }
    }
  }

  function setCursor(idx) {
    const items = listPane.querySelectorAll('[data-idx]');
    items.forEach(el => {
      const i = parseInt(el.dataset.idx);
      el.style.background = i === idx
        ? (dark ? '#1e1e1e' : '#f0f0f0')
        : 'transparent';
    });
    cursor = idx;
    if (idx >= 0 && idx < items.length) {
      items[idx].scrollIntoView({ block: 'nearest' });
    }
  }

  function renderList() {
    listPane.style.display = '';
    detailPane.style.display = 'none';
    listPane.innerHTML = '';
    cursor = -1;

    if (loading) {
      listPane.innerHTML = `<div style="padding:40px;text-align:center;opacity:.5">
        <div style="font-size:22px;margin-bottom:8px">⟳</div>Loading…</div>`;
      return;
    }
    if (errorMsg) {
      listPane.innerHTML = `<div style="padding:40px;text-align:center;">
        <div style="font-size:28px;margin-bottom:12px">⚠️</div>
        <div style="font-weight:600;margin-bottom:6px;color:#e55">API Error</div>
        <div style="opacity:.65;font-size:12px;max-width:280px;margin:0 auto">${esc(errorMsg)}</div>
        <button id="retryBtn" style="margin-top:16px;padding:6px 18px;border-radius:6px;
          border:1px solid ${dark?'#444':'#ccc'};background:none;color:${colors.text};
          cursor:pointer;font-family:'Inter',sans-serif;font-size:12px">Retry</button>
      </div>`;
      listPane.querySelector('#retryBtn')?.addEventListener('click', loadStories);
      return;
    }
    if (!stories.length) {
      const empty = mode === 'saved'
        ? { icon:'🔖', title:'No saved stories', sub:'Hit + save on any story to add it here.' }
        : mode === 'search'
        ? { icon:'🔍', title:'No results', sub:`Nothing found for "${esc(query)}". Try different keywords.` }
        : { icon:'📭', title:'Nothing here', sub:'Check your connection and try refreshing.' };
      listPane.innerHTML = `<div style="padding:40px;text-align:center;">
        <div style="font-size:32px;margin-bottom:12px">${empty.icon}</div>
        <div style="font-weight:600;margin-bottom:6px">${empty.title}</div>
        <div style="opacity:.55;font-size:12px">${empty.sub}</div>
      </div>`;
      return;
    }

    stories.forEach((s, idx) => {
      const isRead = readSet.has(String(s.id));
      const isSaved = savedMap.has(String(s.id));
      const dm = domain(s.externalUrl);
      const row = document.createElement('div');
      row.dataset.idx = idx;
      row.style.cssText = `
        padding:10px 14px; border-bottom:1px solid ${dark?'#1e1e1e':'#f0f0f0'};
        cursor:pointer; transition:background .1s;
        opacity:${isRead ? '.45' : '1'};
      `;
      row.innerHTML = `
        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">
          <span style="font-size:11px;opacity:.3;min-width:18px;text-align:right">${idx+1}</span>
          <span class="title" style="font-weight:500;font-size:13px;flex:1;line-height:1.4;
            color:${colors.text}">${esc(s.title)}</span>
          ${dm ? `<span style="font-size:10px;opacity:.4;white-space:nowrap;border:1px solid ${dark?'#333':'#ddd'};
            padding:1px 5px;border-radius:3px">${esc(dm)}</span>` : ''}
        </div>
        <div style="display:flex;align-items:center;gap:12px;margin-top:5px;padding-left:26px;flex-wrap:wrap;">
          <span style="color:#ff6600;font-size:11px;font-weight:600">▲ ${s.points}</span>
          <span style="opacity:.45;font-size:11px">by <span style="opacity:1">${esc(s.author)}</span></span>
          <span style="opacity:.35;font-size:11px">${timeAgo(s.time)}</span>
          <span style="opacity:.45;font-size:11px">💬 ${s.comments}</span>
          <button class="saveBtn" data-id="${s.id}" style="margin-left:auto;background:none;border:none;
            cursor:pointer;font-size:11px;padding:2px 6px;border-radius:4px;
            color:${isSaved ? '#ff6600' : colors.text};opacity:${isSaved?'1':'.4'};
            font-family:'Inter',sans-serif;transition:opacity .15s">
            ${isSaved ? '🔖' : '+ save'}
          </button>
          ${s.externalUrl ? `<a class="extLink" href="${s.externalUrl}" target="_blank"
            style="font-size:11px;opacity:.3;text-decoration:none;color:${colors.text}" title="Open article">↗</a>` : ''}
        </div>
      `;

      row.addEventListener('click', e => {
        if (e.target.classList.contains('saveBtn') || e.target.classList.contains('extLink')) return;
        setCursor(idx);
        openDetail(s);
      });
      row.querySelector('.saveBtn').addEventListener('click', e => {
        e.stopPropagation();
        toggleSave(s, row);
      });
      row.querySelector('.extLink')?.addEventListener('click', e => e.stopPropagation());

      listPane.appendChild(row);
    });
  }

  async function toggleSave(s, row) {
    const key = 'saved:' + s.id;
    if (savedMap.has(String(s.id))) {
      savedMap.delete(String(s.id));
      await ctx.store.delete(key);
    } else {
      savedMap.set(String(s.id), s);
      await ctx.store.put(key, s);
    }
    const isSaved = savedMap.has(String(s.id));
    const btn = row?.querySelector('.saveBtn');
    if (btn) {
      btn.textContent = isSaved ? '🔖' : '+ save';
      btn.style.color = isSaved ? '#ff6600' : colors.text;
      btn.style.opacity = isSaved ? '1' : '.4';
    }
    if (mode === 'saved') { stories = [...savedMap.values()]; renderList(); }
  }

  /* ── Comment rendering ── */
  function renderComment(c, depth) {
    if (!c || !c.id) return '';
    const hasKids = c.children && c.children.length > 0;
    const expanded = expandedComments.has(c.id);
    const indent = depth * 14;
    const borderColor = ['#ff6600','#4b9eff','#7ec87e','#c87ec8','#e0a040'][depth % 5];
    const txt = (c.text || '').replace(/<p>/gi,'\n').replace(/<[^>]+>/g,' ').trim();
    if (!txt && !c.by) return '';
    return `
      <div class="comment" data-id="${c.id}" style="margin-left:${indent}px;
        border-left:2px solid ${borderColor}22;padding:8px 0 8px 10px;
        margin-top:${depth===0?'12px':'4px'}">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
          <span style="font-weight:600;font-size:11px;color:${borderColor}">${esc(c.by||'[deleted]')}</span>
          <span style="opacity:.35;font-size:11px">${c.time ? timeAgo(c.time) : ''}</span>
          ${hasKids ? `<button class="toggleBtn" data-cid="${c.id}" style="background:none;border:none;
            cursor:pointer;font-size:10px;padding:1px 5px;border-radius:3px;
            border:1px solid ${dark?'#333':'#ddd'};color:${colors.text};opacity:.55;
            font-family:'Inter',sans-serif">
            ${expanded ? '▾' : '▸'} ${pl(c.children.length,'reply')}
          </button>` : ''}
        </div>
        <div style="font-size:12.5px;line-height:1.55;opacity:${c.text?'.85':'.35'};
          word-break:break-word">${txt || '[deleted]'}</div>
        ${hasKids && expanded
          ? `<div class="replies">${c.children.map(k => renderComment(k, depth+1)).join('')}</div>`
          : ''}
      </div>`;
  }

  async function openDetail(s) {
    openStory = s;
    commentLoading = true;
    commentError = '';
    expandedComments.clear();

    /* Mark read */
    if (!readSet.has(String(s.id))) {
      readSet.add(String(s.id));
      await ctx.store.put('read:' + s.id, true);
      /* dim the row */
      const row = listPane.querySelector(`[data-idx]`);
      listPane.querySelectorAll('[data-idx]').forEach(el => {
        const si = stories[parseInt(el.dataset.idx)];
        if (si && String(si.id) === String(s.id)) el.style.opacity = '.45';
      });
    }

    listPane.style.display = 'none';
    detailPane.style.display = 'block';
    renderDetail();

    try {
      const res = await ctx.data.http({ url: `https://hn.algolia.com/api/v1/items/${s.id}`, cacheSeconds: 60 });
      if (res.status !== 200) throw new Error(`API returned ${res.status}`);
      const data = res.data;
      comments = (data.children || []);
      commentLoading = false;
    } catch (err) {
      commentLoading = false;
      commentError = err.message || 'Failed to load comments';
    }
    renderDetail();
  }

  function renderDetail() {
    const dm = domain(openStory.externalUrl);
    const isSaved = savedMap.has(String(openStory.id));
    detailPane.innerHTML = `
      <div style="padding:12px 14px 8px;border-bottom:1px solid ${dark?'#222':'#eee'};
        position:sticky;top:0;background:${colors.background};z-index:10">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
          <button id="backBtn" style="background:none;border:none;cursor:pointer;
            font-size:18px;padding:0 6px 0 0;color:${colors.text};opacity:.6;line-height:1">←</button>
          <div style="flex:1">
            <div style="font-weight:600;font-size:13px;line-height:1.4">${esc(openStory.title)}</div>
            ${dm ? `<div style="font-size:10px;opacity:.4;margin-top:2px">${esc(dm)}</div>` : ''}
          </div>
          <button id="saveDetailBtn" style="background:none;border:none;cursor:pointer;font-size:12px;
            padding:3px 8px;border-radius:5px;border:1px solid ${dark?'#333':'#ddd'};
            color:${isSaved?'#ff6600':colors.text};font-family:'Inter',sans-serif;white-space:nowrap">
            ${isSaved ? '🔖 Saved' : '+ save'}
          </button>
        </div>
        <div style="display:flex;gap:12px;font-size:11px;flex-wrap:wrap;padding-left:28px">
          <span style="color:#ff6600;font-weight:600">▲ ${openStory.points}</span>
          <span style="opacity:.5">by ${esc(openStory.author)}</span>
          <span style="opacity:.35">${timeAgo(openStory.time)}</span>
          <span style="opacity:.5">💬 ${openStory.comments}</span>
          ${openStory.externalUrl
            ? `<a href="${openStory.externalUrl}" target="_blank"
                style="color:#4b9eff;text-decoration:none;opacity:.8">↗ open article</a>`
            : ''}
          <a href="https://news.ycombinator.com/item?id=${openStory.id}" target="_blank"
            style="color:#ff6600;text-decoration:none;opacity:.7">↗ HN thread</a>
        </div>
      </div>
      <div id="commentArea" style="padding:0 14px 16px">
        ${commentLoading
          ? `<div style="padding:40px;text-align:center;opacity:.45">
               <div style="font-size:20px;margin-bottom:8px">⟳</div>Loading comments…</div>`
          : commentError
          ? `<div style="padding:40px;text-align:center;">
               <div style="font-size:28px;margin-bottom:10px">⚠️</div>
               <div style="font-weight:600;color:#e55;margin-bottom:6px">Failed to load comments</div>
               <div style="opacity:.55;font-size:12px">${esc(commentError)}</div>
               <button id="retryCommentBtn" style="margin-top:14px;padding:5px 16px;border-radius:6px;
                 border:1px solid ${dark?'#444':'#ccc'};background:none;color:${colors.text};
                 cursor:pointer;font-size:12px;font-family:'Inter',sans-serif">Retry</button>
             </div>`
          : !comments.length
          ? `<div style="padding:40px;text-align:center;opacity:.45">
               <div style="font-size:28px;margin-bottom:10px">💬</div>
               <div>No comments yet</div></div>`
          : comments.map(c => renderComment(c, 0)).join('')
        }
      </div>
    `;

    detailPane.querySelector('#backBtn').addEventListener('click', goBack);
    detailPane.querySelector('#saveDetailBtn').addEventListener('click', () => {
      toggleSave(openStory, null).then(() => renderDetail());
    });
    detailPane.querySelector('#retryCommentBtn')?.addEventListener('click', () => {
      commentLoading = true; commentError = '';
      renderDetail();
      openDetail(openStory);
    });

    /* Toggle comment replies */
    detailPane.querySelectorAll('.toggleBtn').forEach(btn => {
      btn.addEventListener('click', () => {
        const cid = parseInt(btn.dataset.cid);
        if (expandedComments.has(cid)) expandedComments.delete(cid);
        else expandedComments.add(cid);
        renderDetail();
        /* restore scroll */
      });
    });
  }

  function goBack() {
    openStory = null;
    detailPane.style.display = 'none';
    listPane.style.display = '';
    body.scrollTop = 0;
  }

  /* ── Load stories ── */
  async function loadStories() {
    loading = true; errorMsg = '';
    renderList();
    try {
      if (mode === 'saved') {
        stories = [...savedMap.values()];
        loading = false;
        renderList();
        return;
      }
      let posts;
      if (mode === 'search' && query) {
        posts = await ctx.data.feed({ provider: 'hackernews', query, limit: 30 });
      } else if (mode === 'new') {
        const res = await ctx.data.http({
          url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30',
          cacheSeconds: 60
        });
        if (res.status !== 200) throw new Error(`API returned ${res.status}`);
        posts = (res.data.hits || []).map(h => ({
          id: h.objectID,
          title: h.title,
          author: h.author,
          time: h.created_at_i,
          points: h.points || 0,
          comments: h.num_comments || 0,
          externalUrl: h.url || null
        }));
        stories = posts;
        loading = false;
        renderList();
        return;
      } else {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }
      stories = posts.map(p => {
        const lines = (p.text || '').split('\n');
        let externalUrl = null;
        for (const l of lines) {
          const t = l.trim();
          if (t.startsWith('http')) { externalUrl = t; break; }
        }
        return {
          id: p.id,
          title: lines[0] || '(no title)',
          author: p.author || p.handle || '',
          time: p.createdAt,
          points: p.metrics?.likes ?? 0,
          comments: p.metrics?.replies ?? 0,
          externalUrl
        };
      });
      loading = false;
      renderList();
    } catch (err) {
      loading = false;
      errorMsg = err.message || 'Network error — check your connection.';
      renderList();
    }
  }

  function switchMode(m) {
    mode = m;
    if (m === 'search' && searchInput.value.trim()) query = searchInput.value.trim();
    ctx.setState({ mode, query });
    updateTabStyles();
    if (openStory) goBack();
    loadStories();
  }

  /* ── Keyboard navigation ── */
  function handleKey(e) {
    /* Don't steal keys from search input (except Escape) */
    if (document.activeElement === searchInput && e.key !== 'Escape') return;

    if (openStory) {
      if (e.key === 'Escape' || e.key === 'Backspace') { e.preventDefault(); goBack(); }
      return;
    }

    if (e.key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.min(cursor + 1, stories.length - 1);
      setCursor(next);
    } else if (e.key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = Math.max(cursor - 1, 0);
      setCursor(prev);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (cursor >= 0 && cursor < stories.length) openDetail(stories[cursor]);
    } else if (e.key === 'Escape') {
      searchInput.blur();
      cursor = -1;
      setCursor(-1);
    } else if (e.key === 'r' && !e.metaKey && !e.ctrlKey) {
      loadStories();
    } else if (e.key === '/') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  }

  document.addEventListener('keydown', handleKey);
  ctx.onCleanup(() => document.removeEventListener('keydown', handleKey));

  /* ── Keyboard hint bar ── */
  const hint = document.createElement('div');
  hint.style.cssText = `
    padding:4px 14px; font-size:10px; opacity:.3; flex-shrink:0;
    border-top:1px solid ${dark?'#1e1e1e':'#eee'};
    display:flex; gap:14px; flex-wrap:wrap;
  `;
  hint.innerHTML = [
    '<kbd style="font-family:monospace">j/k</kbd> move',
    '<kbd style="font-family:monospace">Enter</kbd> open',
    '<kbd style="font-family:monospace">Esc</kbd> back',
    '<kbd style="font-family:monospace">/</kbd> search',
    '<kbd style="font-family:monospace">r</kbd> refresh',
  ].join('<span style="opacity:.4">·</span>');
  ctx.mount.appendChild(hint);

  /* ── Init ── */
  updateTabStyles();
  if (mode === 'search' && query) searchInput.value = query;
  await loadStories();
}
