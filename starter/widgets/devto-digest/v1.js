export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { margin: 0; }

    .root {
      display: flex;
      flex-direction: column;
      height: 100%;
      background: ${colors.background};
      color: ${colors.text};
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      overflow: hidden;
    }

    .header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 16px 10px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
      flex-shrink: 0;
    }

    .logo {
      width: 28px; height: 28px; border-radius: 6px;
      background: #3b49df;
      display: flex; align-items: center; justify-content: center;
      font-weight: 900; color: #fff; font-size: 13px; letter-spacing: -0.5px;
      flex-shrink: 0;
    }

    .header-title {
      font-weight: 700; font-size: 15px; flex: 1;
      color: ${colors.text};
    }

    .tag-bar {
      display: flex; gap: 6px; flex-wrap: nowrap; overflow-x: auto;
      padding: 8px 16px 0;
      flex-shrink: 0;
      scrollbar-width: none;
    }
    .tag-bar::-webkit-scrollbar { display: none; }

    .tag-btn {
      padding: 3px 10px; border-radius: 20px; border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      background: transparent; color: ${colors.text}; font-size: 12px; cursor: pointer;
      white-space: nowrap; flex-shrink: 0; transition: all 0.15s;
    }
    .tag-btn:hover { border-color: #3b49df; color: #3b49df; }
    .tag-btn.active { background: #3b49df; border-color: #3b49df; color: #fff; }

    .feed {
      flex: 1; overflow-y: auto; padding: 10px 12px 12px;
      display: flex; flex-direction: column; gap: 0;
    }
    .feed::-webkit-scrollbar { width: 4px; }
    .feed::-webkit-scrollbar-track { background: transparent; }
    .feed::-webkit-scrollbar-thumb { background: ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'}; border-radius: 2px; }

    .card {
      display: flex; gap: 12px; padding: 12px 4px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
      text-decoration: none; color: inherit;
      cursor: pointer; transition: background 0.1s;
      border-radius: 4px;
    }
    .card:last-child { border-bottom: none; }
    .card:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }

    .cover {
      width: 70px; height: 52px; border-radius: 6px;
      object-fit: cover; flex-shrink: 0;
      background: ${dark ? '#2a2a2a' : '#f0f0f0'};
    }

    .cover-placeholder {
      width: 70px; height: 52px; border-radius: 6px;
      flex-shrink: 0;
      background: linear-gradient(135deg, #3b49df22, #3b49df44);
      display: flex; align-items: center; justify-content: center;
      font-size: 20px;
    }

    .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }

    .title {
      font-size: 13.5px; font-weight: 600; line-height: 1.35;
      color: ${colors.text};
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .meta {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
      display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    }
    .meta-dot { opacity: 0.4; }

    .tags {
      display: flex; gap: 4px; flex-wrap: wrap; margin-top: 2px;
    }

    .tag {
      font-size: 10.5px; padding: 1px 6px; border-radius: 3px;
      background: ${dark ? 'rgba(59,73,223,0.18)' : 'rgba(59,73,223,0.1)'};
      color: #3b49df; font-weight: 500;
    }

    .stats {
      display: flex; gap: 10px; align-items: center; margin-top: 2px;
    }

    .stat {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.45)'};
      display: flex; align-items: center; gap: 3px;
    }

    .state-msg {
      flex: 1; display: flex; align-items: center; justify-content: center;
      font-size: 13px; color: ${dark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.4)'};
      padding: 20px;
      text-align: center;
    }

    .refresh-btn {
      background: none; border: none; cursor: pointer;
      color: ${dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)'};
      font-size: 16px; line-height: 1; padding: 2px 4px; border-radius: 4px;
      transition: color 0.15s;
    }
    .refresh-btn:hover { color: #3b49df; }

    .count-badge {
      font-size: 11px; background: ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)'};
      padding: 2px 7px; border-radius: 10px;
      color: ${dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.45)'};
    }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  const root = document.createElement('div');
  root.className = 'root';
  ctx.mount.appendChild(root);

  root.innerHTML = `
    <div class="header">
      <div class="logo">DEV</div>
      <span class="header-title">DEV Community Digest</span>
      <span class="count-badge" id="count"></span>
      <button class="refresh-btn" id="refresh" title="Refresh">↺</button>
    </div>
    <div class="tag-bar" id="tagBar"></div>
    <div class="feed" id="feed"></div>
  `;

  const feedEl = root.querySelector('#feed');
  const tagBarEl = root.querySelector('#tagBar');
  const countEl = root.querySelector('#count');
  const refreshBtn = root.querySelector('#refresh');

  const TAGS = [
    { label: 'Latest', query: null },
    { label: '#webdev', query: 'webdev' },
    { label: '#javascript', query: 'javascript' },
    { label: '#python', query: 'python' },
    { label: '#ai', query: 'ai' },
    { label: '#devops', query: 'devops' },
    { label: '#rust', query: 'rust' },
    { label: '#career', query: 'career' },
  ];

  let activeTag = ctx.state.activeTag ?? null;
  let posts = [];
  let loading = false;

  // Build tag bar
  TAGS.forEach(t => {
    const btn = document.createElement('button');
    btn.className = 'tag-btn' + (t.query === activeTag ? ' active' : '');
    btn.textContent = t.label;
    btn.dataset.query = t.query ?? '';
    btn.addEventListener('click', () => {
      if (loading) return;
      activeTag = t.query || null;
      ctx.setState({ activeTag });
      tagBarEl.querySelectorAll('.tag-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadFeed();
    });
    tagBarEl.appendChild(btn);
  });

  function showLoading() {
    feedEl.innerHTML = `<div class="state-msg">⏳ Loading articles…</div>`;
    countEl.textContent = '';
  }

  function showError(msg) {
    feedEl.innerHTML = `<div class="state-msg">⚠️ ${msg}</div>`;
    countEl.textContent = '';
  }

  function renderPosts() {
    if (!posts.length) {
      feedEl.innerHTML = `<div class="state-msg">No articles found.</div>`;
      countEl.textContent = '';
      return;
    }

    countEl.textContent = `${posts.length}`;
    feedEl.innerHTML = '';

    posts.forEach(p => {
      // Parse tags out of the text field: "#tag1 #tag2…"
      const tagLine = p.text?.split('\n').pop() ?? '';
      const tags = [...tagLine.matchAll(/#(\w+)/g)].map(m => m[1]).slice(0, 4);

      // Reading time: estimate from description length or use a heuristic
      const wordCount = (p.text || '').split(/\s+/).length;
      const readMins = Math.max(1, Math.round(wordCount / 200));

      const card = document.createElement('a');
      card.className = 'card';
      card.href = p.url || '#';
      card.target = '_blank';
      card.rel = 'noopener noreferrer';

      const coverHtml = p.media?.[0]
        ? `<img class="cover" src="${ctx.image(p.media[0])}" alt="" loading="lazy">`
        : `<div class="cover-placeholder">📄</div>`;

      const tagsHtml = tags.length
        ? `<div class="tags">${tags.map(t => `<span class="tag">#${t}</span>`).join('')}</div>`
        : '';

      const reactions = p.metrics?.likes ?? 0;
      const comments = p.metrics?.replies ?? 0;

      const timeAgo = formatTimeAgo(p.createdAt);

      card.innerHTML = `
        ${coverHtml}
        <div class="body">
          <div class="title">${escHtml(extractTitle(p.text))}</div>
          <div class="meta">
            <span>${escHtml(p.author || p.handle || 'Unknown')}</span>
            <span class="meta-dot">·</span>
            <span>${timeAgo}</span>
            <span class="meta-dot">·</span>
            <span>${readMins} min read</span>
          </div>
          ${tagsHtml}
          <div class="stats">
            <span class="stat">❤️ ${reactions.toLocaleString()}</span>
            <span class="stat">💬 ${comments.toLocaleString()}</span>
          </div>
        </div>
      `;

      feedEl.appendChild(card);
    });
  }

  async function loadFeed() {
    if (loading) return;
    loading = true;
    showLoading();
    refreshBtn.style.opacity = '0.4';

    try {
      const opts = { provider: 'devto', limit: 30 };
      if (activeTag) opts.query = activeTag;
      posts = await ctx.data.feed(opts);
      renderPosts();
    } catch (e) {
      showError(e?.message || 'Could not load articles.');
    } finally {
      loading = false;
      refreshBtn.style.opacity = '1';
    }
  }

  refreshBtn.addEventListener('click', loadFeed);

  // --- Helpers ---
  function extractTitle(text) {
    // text = "title\n\ndescription\n\n#tags"
    return text?.split('\n')[0] ?? 'Untitled';
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatTimeAgo(unixSec) {
    if (!unixSec) return '';
    const diff = Math.floor(Date.now() / 1000 - unixSec);
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
    const d = new Date(unixSec * 1000);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // Theme changes
  ctx.onThemeChange(() => {
    // Re-render is simplest for full theme switch
    renderPosts();
  });

  ctx.onCleanup(() => {
    style.remove();
  });

  // Initial load
  loadFeed();
}
