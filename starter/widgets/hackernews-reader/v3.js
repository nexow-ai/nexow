export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── styles ── */
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
    #hn-root { display: flex; flex-direction: column; height: 100%; background: ${colors.background}; color: ${colors.text}; font-size: 13px; overflow: hidden; }
    #hn-header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: ${dark ? '#1a1a1a' : '#ff6600'}; flex-shrink: 0; }
    #hn-logo { font-weight: 800; font-size: 15px; color: #fff; letter-spacing: -0.5px; white-space: nowrap; }
    .hn-tabs { display: flex; gap: 4px; }
    .hn-tab { padding: 4px 10px; border-radius: 4px; border: none; cursor: pointer; font-size: 12px; font-weight: 600; background: transparent; color: rgba(255,255,255,0.75); transition: background 0.15s, color 0.15s; }
    .hn-tab.active { background: rgba(255,255,255,0.25); color: #fff; }
    .hn-tab:hover:not(.active) { background: rgba(255,255,255,0.12); color: #fff; }
    #hn-search-wrap { flex: 1; min-width: 80px; }
    #hn-search { width: 100%; padding: 4px 8px; border-radius: 4px; border: none; font-size: 12px; background: rgba(255,255,255,0.2); color: #fff; outline: none; }
    #hn-search::placeholder { color: rgba(255,255,255,0.6); }
    #hn-refresh { background: transparent; border: none; cursor: pointer; color: rgba(255,255,255,0.8); font-size: 16px; line-height: 1; padding: 2px 4px; }
    #hn-refresh:hover { color: #fff; }
    #hn-body { flex: 1; overflow-y: auto; }

    /* story list */
    .hn-story { display: flex; gap: 8px; padding: 9px 10px; border-bottom: 1px solid ${dark ? '#2a2a2a' : '#f0ece4'}; cursor: pointer; transition: background 0.1s; }
    .hn-story:hover { background: ${dark ? '#1e1e1e' : '#fffaf5'}; }
    .hn-rank { color: ${dark ? '#555' : '#bbb'}; font-size: 12px; width: 22px; flex-shrink: 0; text-align: right; padding-top: 1px; }
    .hn-story-body { flex: 1; min-width: 0; }
    .hn-title { font-size: 13px; font-weight: 500; color: ${colors.text}; line-height: 1.35; word-break: break-word; }
    .hn-domain { font-size: 11px; color: ${dark ? '#777' : '#999'}; margin-left: 5px; font-weight: 400; }
    .hn-meta { margin-top: 3px; font-size: 11px; color: ${dark ? '#666' : '#888'}; display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .hn-pts { color: ${colors.accent || '#ff6600'}; font-weight: 600; }
    .hn-sep { color: ${dark ? '#444' : '#ccc'}; }
    .hn-comments-btn { color: ${dark ? '#888' : '#666'}; cursor: pointer; }

    /* thread view */
    #hn-thread { display: flex; flex-direction: column; height: 100%; }
    #hn-back-bar { display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: ${dark ? '#1e1e1e' : '#fff9f2'}; border-bottom: 1px solid ${dark ? '#2a2a2a' : '#f0ece4'}; flex-shrink: 0; }
    #hn-back-btn { background: transparent; border: none; cursor: pointer; color: ${colors.accent || '#ff6600'}; font-size: 13px; font-weight: 600; padding: 0; }
    #hn-back-btn:hover { text-decoration: underline; }
    #hn-story-detail { padding: 10px 12px 8px; border-bottom: 1px solid ${dark ? '#2a2a2a' : '#f0ece4'}; flex-shrink: 0; background: ${dark ? '#171717' : '#fffaf5'}; }
    #hn-story-detail h2 { font-size: 14px; font-weight: 600; line-height: 1.35; margin-bottom: 4px; }
    #hn-story-detail h2 a { color: ${colors.text}; text-decoration: none; }
    #hn-story-detail h2 a:hover { text-decoration: underline; }
    #hn-story-detail .hn-meta { font-size: 11px; color: ${dark ? '#666' : '#888'}; display: flex; flex-wrap: wrap; gap: 4px; }
    #hn-comments-area { flex: 1; overflow-y: auto; padding: 6px 0; }
    #hn-comments-area .loading { padding: 20px; text-align: center; color: ${dark ? '#555' : '#aaa'}; }

    /* comments */
    .hn-comment { border-left: 2px solid ${dark ? '#2e2e2e' : '#e8e0d8'}; margin: 4px 0; padding: 0 0 0 10px; }
    .hn-comment.depth-0 { border-left-color: ${dark ? '#3a3a3a' : '#ddd'}; margin: 6px 10px; padding-left: 0; border-left: none; }
    .hn-comment-head { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
    .hn-comment-author { font-weight: 600; font-size: 11px; color: ${colors.accent || '#ff6600'}; }
    .hn-comment-time { font-size: 10px; color: ${dark ? '#555' : '#aaa'}; }
    .hn-comment-body { font-size: 12px; line-height: 1.55; color: ${dark ? '#ccc' : '#333'}; word-break: break-word; }
    .hn-comment-body a { color: ${colors.accent || '#ff6600'}; }
    .hn-comment-body pre { background: ${dark ? '#222' : '#f5f5f5'}; padding: 6px 8px; border-radius: 4px; overflow-x: auto; font-size: 11px; margin: 4px 0; }
    .hn-comment-body p { margin-bottom: 4px; }
    .hn-toggle { background: transparent; border: none; cursor: pointer; font-size: 10px; color: ${dark ? '#555' : '#bbb'}; padding: 0; margin-left: auto; white-space: nowrap; }
    .hn-toggle:hover { color: ${dark ? '#aaa' : '#666'}; }
    .hn-replies { margin-top: 4px; }
    .hn-replies.hidden { display: none; }
    .hn-reply-count { font-size: 10px; color: ${dark ? '#555' : '#aaa'}; margin-top: 2px; padding: 2px 0; }
    .hn-dead { opacity: 0.4; font-style: italic; }
    .hn-divider { border: none; border-top: 1px solid ${dark ? '#222' : '#eee'}; margin: 2px 10px; }

    /* util */
    a { text-decoration: none; }
    a:hover { text-decoration: underline; }
    ::-webkit-scrollbar { width: 5px; } ::-webkit-scrollbar-track { background: transparent; } ::-webkit-scrollbar-thumb { background: ${dark ? '#333' : '#ddd'}; border-radius: 3px; }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'hn-root';
  ctx.mount.appendChild(root);

  /* ── state ── */
  let mode = ctx.state.mode || 'top';   // 'top' | 'new' | 'search'
  let query = ctx.state.query || '';
  let stories = [];
  let debounceTimer = null;
  let currentStory = null;  // when viewing a thread

  /* ── header ── */
  const header = document.createElement('div');
  header.id = 'hn-header';
  header.innerHTML = `<div id="hn-logo">Y HN</div>`;

  const tabs = document.createElement('div');
  tabs.className = 'hn-tabs';
  ['Top', 'New', 'Search'].forEach(label => {
    const btn = document.createElement('button');
    btn.className = 'hn-tab' + (mode === label.toLowerCase() ? ' active' : '');
    btn.textContent = label;
    btn.dataset.mode = label.toLowerCase();
    btn.addEventListener('click', () => {
      if (btn.dataset.mode === 'search') {
        searchInput.focus();
      }
      setMode(btn.dataset.mode);
    });
    tabs.appendChild(btn);
  });

  const searchWrap = document.createElement('div');
  searchWrap.id = 'hn-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.id = 'hn-search';
  searchInput.type = 'text';
  searchInput.placeholder = 'Search stories…';
  searchInput.value = query;
  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim();
    clearTimeout(debounceTimer);
    if (query) {
      setMode('search', false);
      debounceTimer = setTimeout(loadStories, 350);
    } else {
      setMode('top', false);
    }
  });
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      clearTimeout(debounceTimer);
      query = searchInput.value.trim();
      if (query) { setMode('search', false); loadStories(); }
    }
  });
  searchWrap.appendChild(searchInput);

  const refreshBtn = document.createElement('button');
  refreshBtn.id = 'hn-refresh';
  refreshBtn.textContent = '⟳';
  refreshBtn.title = 'Refresh';
  refreshBtn.addEventListener('click', () => loadStories());

  header.appendChild(tabs);
  header.appendChild(searchWrap);
  header.appendChild(refreshBtn);
  root.appendChild(header);

  /* ── body ── */
  const body = document.createElement('div');
  body.id = 'hn-body';
  root.appendChild(body);

  /* ── helpers ── */
  function setMode(m, doLoad = true) {
    mode = m;
    ctx.setState({ mode, query });
    tabs.querySelectorAll('.hn-tab').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === m);
    });
    if (doLoad) loadStories();
  }

  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s/60)}m ago`;
    if (s < 86400) return `${Math.floor(s/3600)}h ago`;
    return `${Math.floor(s/86400)}d ago`;
  }

  function domain(url) {
    if (!url) return '';
    try {
      const h = new URL(url).hostname;
      return h.replace(/^www\./, '');
    } catch { return ''; }
  }

  function esc(str) {
    return (str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  /* ── story list ── */
  function showLoading(msg = 'Loading…') {
    body.innerHTML = `<div style="padding:30px;text-align:center;color:${dark?'#555':'#aaa'}">${msg}</div>`;
  }

  async function loadStories() {
    currentStory = null;
    showLoading();
    ctx.setState({ mode, query });
    try {
      let posts;
      if (mode === 'search' && query) {
        posts = await ctx.data.feed({ provider: 'hackernews', query, limit: 30 });
      } else if (mode === 'new') {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30, channel: '__new__' });
        // fallback: new stories via direct API
        if (!posts || posts.length === 0) {
          const r = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30' });
          posts = parseAlgoliaHits(r.data?.hits || []);
        }
      } else {
        posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      }
      stories = posts || [];
      renderList();
    } catch(e) {
      // For 'new' mode, try direct Algolia
      if (mode === 'new') {
        try {
          const r = await ctx.data.http({ url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=30', cacheSeconds: 60 });
          if (r.status === 200 && r.data?.hits) {
            stories = parseAlgoliaHits(r.data.hits);
            renderList(); return;
          }
        } catch {}
      }
      body.innerHTML = `<div style="padding:20px;text-align:center;color:${dark?'#e55':'#c33'}">Error: ${esc(e.message)}</div>`;
    }
  }

  function parseAlgoliaHits(hits) {
    return hits.map(h => ({
      id: h.objectID,
      text: h.title || '',
      url: h.url || '',
      author: h.author || '',
      createdAt: h.created_at_i || 0,
      metrics: { likes: h.points || 0, replies: h.num_comments || 0 }
    }));
  }

  function renderList() {
    if (!stories.length) {
      body.innerHTML = `<div style="padding:30px;text-align:center;color:${dark?'#555':'#aaa'}">No stories found.</div>`;
      return;
    }
    body.innerHTML = '';
    stories.forEach((post, i) => {
      const title = (post.text || '').split('\n')[0];
      const link = (post.text || '').split('\n')[1] || '';
      const extUrl = link.startsWith('http') ? link : (post.url && !post.url.includes('news.ycombinator') ? post.url : '');
      const discussUrl = `https://news.ycombinator.com/item?id=${post.id}`;
      const dom = domain(extUrl);

      const row = document.createElement('div');
      row.className = 'hn-story';
      row.innerHTML = `
        <div class="hn-rank">${i+1}</div>
        <div class="hn-story-body">
          <div class="hn-title">
            ${extUrl
              ? `<a href="${extUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(title)}</a>`
              : esc(title)
            }
            ${dom ? `<span class="hn-domain">(${esc(dom)})</span>` : ''}
          </div>
          <div class="hn-meta">
            <span class="hn-pts">▲ ${post.metrics?.likes ?? 0}</span>
            <span class="hn-sep">·</span>
            <span>by <a href="https://news.ycombinator.com/user?id=${esc(post.author)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(post.author)}</a></span>
            <span class="hn-sep">·</span>
            <span>${timeAgo(post.createdAt)}</span>
            <span class="hn-sep">·</span>
            <span class="hn-comments-btn">💬 ${post.metrics?.replies ?? 0}</span>
          </div>
        </div>
      `;
      row.addEventListener('click', () => openThread(post, title, extUrl, dom));
      body.appendChild(row);
    });
  }

  /* ── thread / comment view ── */
  async function openThread(post, title, extUrl, dom) {
    currentStory = post;
    body.innerHTML = '';

    const thread = document.createElement('div');
    thread.id = 'hn-thread';

    // back bar
    const backBar = document.createElement('div');
    backBar.id = 'hn-back-bar';
    backBar.innerHTML = `<button id="hn-back-btn">← Back</button><span style="font-size:11px;color:${dark?'#555':'#aaa'}">${post.metrics?.replies ?? 0} comments</span>`;
    backBar.querySelector('#hn-back-btn').addEventListener('click', () => {
      currentStory = null;
      renderList();
    });

    // story detail header
    const detail = document.createElement('div');
    detail.id = 'hn-story-detail';
    const discussUrl = `https://news.ycombinator.com/item?id=${post.id}`;
    detail.innerHTML = `
      <h2>${extUrl
        ? `<a href="${extUrl}" target="_blank" rel="noopener">${esc(title)}</a>`
        : esc(title)}
        ${dom ? `<span class="hn-domain" style="font-weight:400;font-size:12px">(${esc(dom)})</span>` : ''}
      </h2>
      <div class="hn-meta" style="margin-top:4px">
        <span class="hn-pts">▲ ${post.metrics?.likes ?? 0}</span>
        <span class="hn-sep">·</span>
        <span>by <a href="https://news.ycombinator.com/user?id=${esc(post.author)}" target="_blank" rel="noopener">${esc(post.author)}</a></span>
        <span class="hn-sep">·</span>
        <span>${timeAgo(post.createdAt)}</span>
        <span class="hn-sep">·</span>
        <a href="${discussUrl}" target="_blank" rel="noopener" style="color:${dark?'#888':'#666'}">open on HN ↗</a>
      </div>
    `;

    const commentsArea = document.createElement('div');
    commentsArea.id = 'hn-comments-area';
    commentsArea.innerHTML = `<div class="loading">Loading comments…</div>`;

    thread.appendChild(backBar);
    thread.appendChild(detail);
    thread.appendChild(commentsArea);
    body.appendChild(thread);

    // fetch story item for kids
    try {
      const storyRes = await ctx.data.http({
        url: `https://hacker-news.firebaseio.com/v0/item/${post.id}.json`,
        cacheSeconds: 60
      });
      if (storyRes.status !== 200 || !storyRes.data) {
        commentsArea.innerHTML = `<div class="loading">Could not load comments.</div>`;
        return;
      }
      const kids = storyRes.data.kids || [];
      if (!kids.length) {
        commentsArea.innerHTML = `<div class="loading" style="color:${dark?'#555':'#aaa'}">No comments yet.</div>`;
        return;
      }
      commentsArea.innerHTML = '';
      // fetch top-level comments in parallel (up to 30)
      const topIds = kids.slice(0, 30);
      const topComments = await fetchItems(topIds);
      renderComments(commentsArea, topComments, 0);
    } catch(e) {
      commentsArea.innerHTML = `<div class="loading" style="color:${dark?'#e55':'#c33'}">Error: ${esc(e.message)}</div>`;
    }
  }

  async function fetchItems(ids) {
    const results = await Promise.all(
      ids.map(id =>
        ctx.data.http({ url: `https://hacker-news.firebaseio.com/v0/item/${id}.json`, cacheSeconds: 120 })
          .then(r => r.status === 200 ? r.data : null)
          .catch(() => null)
      )
    );
    return results.filter(Boolean);
  }

  function renderComments(container, comments, depth) {
    comments.forEach(c => {
      if (!c || c.type === 'story') return;
      const el = buildComment(c, depth);
      container.appendChild(el);
    });
  }

  function buildComment(c, depth) {
    const wrap = document.createElement('div');
    wrap.className = `hn-comment depth-${Math.min(depth, 5)}`;
    if (depth > 0) {
      wrap.style.marginLeft = `${Math.min(depth, 6) * 10}px`;
    }

    const isDead = c.dead || c.deleted;
    const bodyHtml = isDead
      ? `<span class="hn-dead">[${c.deleted ? 'deleted' : 'dead'}]</span>`
      : sanitizeComment(c.text || '');

    const kidsCount = (c.kids || []).length;
    const headEl = document.createElement('div');
    headEl.className = 'hn-comment-head';
    headEl.innerHTML = `
      <span class="hn-comment-author">${isDead ? '' : esc(c.by || '?')}</span>
      <span class="hn-comment-time">${c.time ? timeAgo(c.time) : ''}</span>
      ${kidsCount > 0 ? `<button class="hn-toggle" data-expanded="false">▶ ${kidsCount} repl${kidsCount===1?'y':'ies'}</button>` : ''}
    `;

    const bodyEl = document.createElement('div');
    bodyEl.className = 'hn-comment-body';
    bodyEl.innerHTML = bodyHtml;

    const repliesEl = document.createElement('div');
    repliesEl.className = 'hn-replies hidden';

    wrap.appendChild(headEl);
    wrap.appendChild(bodyEl);
    wrap.appendChild(repliesEl);

    // expand/collapse replies
    const toggleBtn = headEl.querySelector('.hn-toggle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const expanded = toggleBtn.dataset.expanded === 'true';
        if (expanded) {
          toggleBtn.dataset.expanded = 'false';
          toggleBtn.textContent = `▶ ${kidsCount} repl${kidsCount===1?'y':'ies'}`;
          repliesEl.classList.add('hidden');
        } else {
          toggleBtn.dataset.expanded = 'true';
          toggleBtn.textContent = `▼ ${kidsCount} repl${kidsCount===1?'y':'ies'}`;
          repliesEl.classList.remove('hidden');
          if (!repliesEl.dataset.loaded) {
            repliesEl.dataset.loaded = '1';
            repliesEl.innerHTML = `<div style="padding:6px 0;font-size:11px;color:${dark?'#555':'#aaa'}">Loading…</div>`;
            try {
              const children = await fetchItems((c.kids || []).slice(0, 20));
              repliesEl.innerHTML = '';
              renderComments(repliesEl, children, depth + 1);
            } catch {
              repliesEl.innerHTML = `<div style="font-size:11px;color:${dark?'#e55':'#c33'}">Failed to load replies.</div>`;
            }
          }
        }
      });
    }

    // divider between top-level
    if (depth === 0) {
      const hr = document.createElement('hr');
      hr.className = 'hn-divider';
      const outer = document.createElement('div');
      outer.appendChild(wrap);
      outer.appendChild(hr);
      return outer;
    }
    return wrap;
  }

  function sanitizeComment(html) {
    // HN comment text is HTML with <p>, <i>, <a>, <code>, <pre> tags
    // Convert to safe display
    return html
      .replace(/<p>/gi, '<p>')
      .replace(/<\/p>/gi, '</p>')
      .replace(/<a href="([^"]*)"[^>]*>/gi, (_, href) => `<a href="${esc(href)}" target="_blank" rel="noopener">`)
      .replace(/<(?!\/?(p|a|i|b|em|strong|code|pre|br)\b)[^>]+>/gi, '');
  }

  /* ── initial load ── */
  loadStories();

  ctx.onCleanup(() => {
    clearTimeout(debounceTimer);
    style.remove();
  });
}
