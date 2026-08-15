export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const BASE = 'https://lemmy.world/api/v3';

  // --- Persisted state ---
  const saved = ctx.state;
  let currentSort = saved.sort || 'Hot';
  let currentCommunity = saved.community || ''; // '' = all
  let currentCommunityLabel = saved.communityLabel || 'All Communities';

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: ${colors.background}; }
    #lw-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      overflow: hidden;
    }
    #lw-header {
      padding: 10px 12px 8px;
      border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0;
    }
    .lw-title-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;
    }
    .lw-logo {
      width: 22px; height: 22px; border-radius: 50%;
      background: linear-gradient(135deg, #00bc8c, #375a7f);
      display: flex; align-items: center; justify-content: center;
      font-size: 13px; flex-shrink: 0;
    }
    .lw-title {
      font-size: 15px; font-weight: 700; color: ${colors.text};
    }
    .lw-subtitle {
      font-size: 11px; color: ${colors.text}; opacity: 0.5; margin-left: auto;
    }
    .lw-controls {
      display: flex; gap: 6px; flex-wrap: wrap; align-items: center;
    }
    .sort-btn {
      padding: 4px 10px; border-radius: 14px; font-size: 11px; font-weight: 600;
      border: 1px solid ${colors.grid}; background: transparent;
      color: ${colors.text}; cursor: pointer; transition: all 0.15s;
      white-space: nowrap;
    }
    .sort-btn:hover { border-color: ${colors.accent}; color: ${colors.accent}; }
    .sort-btn.active {
      background: ${colors.accent}; border-color: ${colors.accent};
      color: #fff;
    }
    .community-wrap {
      position: relative; margin-left: auto;
    }
    .community-btn {
      padding: 4px 10px; border-radius: 14px; font-size: 11px; font-weight: 600;
      border: 1px solid ${colors.grid}; background: transparent;
      color: ${colors.accent}; cursor: pointer; white-space: nowrap;
      max-width: 160px; overflow: hidden; text-overflow: ellipsis;
      transition: border-color 0.15s;
    }
    .community-btn:hover { border-color: ${colors.accent}; }
    .community-dropdown {
      position: absolute; right: 0; top: calc(100% + 4px);
      background: ${dark ? '#1e2230' : '#fff'};
      border: 1px solid ${colors.grid}; border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.18);
      z-index: 999; width: 240px; overflow: hidden;
      display: none;
    }
    .community-dropdown.open { display: block; }
    .comm-search-wrap {
      padding: 8px;
      border-bottom: 1px solid ${colors.grid};
    }
    .comm-search {
      width: 100%; padding: 6px 10px; border-radius: 8px;
      border: 1px solid ${colors.grid};
      background: ${dark ? '#11141d' : '#f4f4f4'};
      color: ${colors.text}; font-size: 12px; outline: none;
    }
    .comm-search:focus { border-color: ${colors.accent}; }
    .comm-list {
      max-height: 220px; overflow-y: auto;
    }
    .comm-item {
      padding: 8px 12px; cursor: pointer; font-size: 12px;
      display: flex; align-items: center; gap: 8px;
      border-bottom: 1px solid ${colors.grid}20;
      transition: background 0.1s;
    }
    .comm-item:last-child { border-bottom: none; }
    .comm-item:hover { background: ${colors.accent}20; }
    .comm-item.selected { color: ${colors.accent}; font-weight: 600; }
    .comm-icon {
      width: 22px; height: 22px; border-radius: 50%;
      object-fit: cover; flex-shrink: 0;
      background: ${colors.grid};
    }
    .comm-name { font-weight: 600; }
    .comm-subs { font-size: 10px; opacity: 0.5; }
    .comm-loading {
      padding: 16px; text-align: center; font-size: 12px; opacity: 0.5;
    }
    #lw-list {
      flex: 1; overflow-y: auto; padding: 6px 0;
    }
    .post-item {
      display: flex; gap: 10px; padding: 9px 12px;
      border-bottom: 1px solid ${colors.grid}30;
      cursor: pointer; transition: background 0.12s;
      text-decoration: none; color: inherit;
    }
    .post-item:hover { background: ${colors.accent}10; }
    .post-rank {
      font-size: 11px; color: ${colors.text}; opacity: 0.3;
      min-width: 22px; text-align: right; padding-top: 2px;
      font-weight: 600; flex-shrink: 0;
    }
    .post-thumb {
      width: 44px; height: 44px; border-radius: 6px;
      object-fit: cover; flex-shrink: 0;
      background: ${colors.grid}40;
    }
    .post-body { flex: 1; min-width: 0; }
    .post-title {
      font-size: 13px; font-weight: 600; line-height: 1.35;
      color: ${colors.text}; margin-bottom: 4px;
      display: -webkit-box; -webkit-line-clamp: 2;
      -webkit-box-orient: vertical; overflow: hidden;
    }
    .post-meta {
      font-size: 10px; color: ${colors.text}; opacity: 0.5;
      display: flex; flex-wrap: wrap; gap: 6px;
    }
    .post-community { color: ${colors.accent}; opacity: 1; font-weight: 600; }
    .post-score { color: ${dark ? '#2ecc71' : '#27ae60'}; opacity: 1; font-weight: 600; }
    #lw-status {
      padding: 32px 16px; text-align: center;
      font-size: 13px; opacity: 0.55; display: none;
    }
    #lw-error {
      padding: 20px 16px; text-align: center;
      font-size: 12px; color: #e74c3c; display: none;
    }
    ::-webkit-scrollbar { width: 4px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: ${colors.grid}; border-radius: 2px; }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  const root = document.createElement('div');
  root.id = 'lw-root';

  const SORTS = [
    { id: 'Hot', label: '🔥 Hot' },
    { id: 'Active', label: '⚡ Active' },
    { id: 'New', label: '🆕 New' },
    { id: 'TopDay', label: '📅 Top Day' },
    { id: 'TopWeek', label: '📆 Top Week' },
  ];

  root.innerHTML = `
    <div id="lw-header">
      <div class="lw-title-row">
        <div class="lw-logo">🐝</div>
        <span class="lw-title">Lemmy Digest</span>
        <span class="lw-subtitle">lemmy.world</span>
      </div>
      <div class="lw-controls">
        ${SORTS.map(s => `<button class="sort-btn${s.id === currentSort ? ' active' : ''}" data-sort="${s.id}">${s.label}</button>`).join('')}
        <div class="community-wrap">
          <button class="community-btn" id="comm-toggle" title="Filter by community">${currentCommunityLabel}</button>
          <div class="community-dropdown" id="comm-dropdown">
            <div class="comm-search-wrap">
              <input class="comm-search" id="comm-search" placeholder="Search communities…" autocomplete="off" />
            </div>
            <div class="comm-list" id="comm-list">
              <div class="comm-loading">Loading…</div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div id="lw-status">Loading posts…</div>
    <div id="lw-error"></div>
    <div id="lw-list"></div>
  `;
  ctx.mount.appendChild(root);

  const listEl = root.querySelector('#lw-list');
  const statusEl = root.querySelector('#lw-status');
  const errorEl = root.querySelector('#lw-error');
  const commToggle = root.querySelector('#comm-toggle');
  const commDropdown = root.querySelector('#comm-dropdown');
  const commSearchInput = root.querySelector('#comm-search');
  const commList = root.querySelector('#comm-list');

  // --- Community dropdown toggle ---
  commToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = commDropdown.classList.toggle('open');
    if (isOpen) {
      commSearchInput.value = '';
      commSearchInput.focus();
      loadCommunities('');
    }
  });
  document.addEventListener('click', () => commDropdown.classList.remove('open'));
  commDropdown.addEventListener('click', e => e.stopPropagation());

  // --- Community search ---
  let commSearchTimer = null;
  commSearchInput.addEventListener('input', () => {
    clearTimeout(commSearchTimer);
    commSearchTimer = setTimeout(() => loadCommunities(commSearchInput.value.trim()), 350);
  });
  commSearchInput.addEventListener('keydown', e => e.stopPropagation());

  async function loadCommunities(q) {
    commList.innerHTML = '<div class="comm-loading">Loading…</div>';
    let url, data;
    try {
      if (q) {
        const r = await ctx.data.http({ url: `${BASE}/search?q=${encodeURIComponent(q)}&type_=Communities&limit=20&sort=TopAll`, cacheSeconds: 60 });
        data = r.data?.communities || [];
      } else {
        const r = await ctx.data.http({ url: `${BASE}/community/list?limit=30&sort=TopAll`, cacheSeconds: 60 });
        data = r.data?.communities || [];
      }
    } catch {
      commList.innerHTML = '<div class="comm-loading">Error loading communities.</div>';
      return;
    }

    const allItem = `<div class="comm-item${!currentCommunity ? ' selected' : ''}" data-name="" data-label="All Communities">
      <div class="comm-icon" style="display:flex;align-items:center;justify-content:center;font-size:14px;">🌐</div>
      <div><div class="comm-name">All Communities</div></div>
    </div>`;

    const items = data.map(cv => {
      const c = cv.community;
      const name = c.local ? c.name : `${c.name}@${c.actor_id.replace(/https?:\/\//, '').split('/')[0]}`;
      const label = c.title || c.name;
      const subs = (cv.counts?.subscribers || 0).toLocaleString();
      const iconHtml = c.icon
        ? `<img class="comm-icon" src="${ctx.image(c.icon)}" onerror="this.style.display='none'" />`
        : `<div class="comm-icon" style="display:flex;align-items:center;justify-content:center;font-size:12px;">🏠</div>`;
      return `<div class="comm-item${currentCommunity === name ? ' selected' : ''}" data-name="${name}" data-label="${label}">
        ${iconHtml}
        <div>
          <div class="comm-name">${label}</div>
          <div class="comm-subs">${subs} members</div>
        </div>
      </div>`;
    }).join('');

    commList.innerHTML = allItem + items;

    commList.querySelectorAll('.comm-item').forEach(el => {
      el.addEventListener('click', () => {
        const name = el.dataset.name;
        const label = el.dataset.label;
        currentCommunity = name;
        currentCommunityLabel = label;
        commToggle.textContent = label;
        commDropdown.classList.remove('open');
        ctx.setState({ sort: currentSort, community: currentCommunity, communityLabel: currentCommunityLabel });
        loadPosts();
      });
    });
  }

  // --- Sort buttons ---
  root.querySelectorAll('.sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      root.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentSort = btn.dataset.sort;
      ctx.setState({ sort: currentSort, community: currentCommunity, communityLabel: currentCommunityLabel });
      loadPosts();
    });
  });

  // --- Load posts ---
  async function loadPosts() {
    listEl.innerHTML = '';
    listEl.style.display = 'none';
    errorEl.style.display = 'none';
    statusEl.style.display = 'block';
    statusEl.textContent = 'Loading posts…';

    let url = `${BASE}/post/list?limit=50&sort=${currentSort}`;
    if (currentCommunity) url += `&community_name=${encodeURIComponent(currentCommunity)}`;

    let resp;
    try {
      resp = await ctx.data.http({ url, cacheSeconds: 90 });
    } catch (e) {
      statusEl.style.display = 'none';
      errorEl.style.display = 'block';
      errorEl.textContent = 'Failed to load posts: ' + (e?.message || e);
      return;
    }

    if (resp.status !== 200) {
      statusEl.style.display = 'none';
      errorEl.style.display = 'block';
      errorEl.textContent = `Error ${resp.status}: ${resp.text?.slice(0, 120) || 'Unknown error'}`;
      return;
    }

    const posts = resp.data?.posts || [];
    if (!posts.length) {
      statusEl.textContent = 'No posts found.';
      return;
    }

    statusEl.style.display = 'none';
    listEl.style.display = 'block';

    listEl.innerHTML = posts.map((pv, i) => {
      const p = pv.post;
      const creator = pv.creator;
      const community = pv.community;
      const counts = pv.counts;

      const title = p.name || '(no title)';
      const author = creator.display_name || creator.name;
      const commName = community.title || community.name;
      const score = counts.score ?? counts.upvotes ?? 0;
      const comments = counts.comments ?? 0;
      const link = p.ap_id || '#';
      const thumb = p.thumbnail_url;

      const thumbHtml = thumb
        ? `<img class="post-thumb" src="${ctx.image(thumb)}" loading="lazy" />`
        : `<div class="post-thumb" style="display:flex;align-items:center;justify-content:center;font-size:20px;opacity:0.2;">📄</div>`;

      return `<a class="post-item" href="${link}" target="_blank" rel="noopener">
        <span class="post-rank">${i + 1}</span>
        ${thumbHtml}
        <div class="post-body">
          <div class="post-title">${escHtml(title)}</div>
          <div class="post-meta">
            <span class="post-community">c/${escHtml(commName)}</span>
            <span>by ${escHtml(author)}</span>
            <span class="post-score">▲ ${score.toLocaleString()}</span>
            <span>💬 ${comments.toLocaleString()}</span>
          </div>
        </div>
      </a>`;
    }).join('');
  }

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  ctx.onCleanup(() => style.remove());
  loadPosts();
}
