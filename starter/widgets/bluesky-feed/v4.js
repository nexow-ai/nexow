export async function render(ctx) {
  const { background, text, grid, accent, up, down } = ctx.theme.colors;
  const dark = ctx.theme.dark;

  const POST_LIMIT = 40;

  // ── Persisted state ────────────────────────────────────────────────────────
  let handle = ctx.state.handle || 'bsky.app';
  let activeTab = ctx.state.tab || 'posts';

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${background};
    color: ${text};
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  `;

  ctx.mount.innerHTML = `
    <style>
      .bs-input {
        background: ${dark ? '#1e2535' : '#f1f5f9'};
        color: ${text};
        border: 1px solid ${grid};
        border-radius: 8px;
        padding: 6px 10px;
        font-size: 13px;
        outline: none;
        flex: 1;
        min-width: 0;
      }
      .bs-input:focus { border-color: ${accent}; }
      .bs-btn {
        background: ${accent};
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 6px 14px;
        font-size: 13px;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .bs-btn:hover { opacity: 0.85; }
      .bs-tab {
        padding: 6px 14px;
        border: none;
        border-bottom: 2px solid transparent;
        background: transparent;
        color: ${text};
        font-size: 13px;
        cursor: pointer;
        opacity: 0.6;
        transition: opacity .15s;
      }
      .bs-tab.active { opacity: 1; border-bottom-color: ${accent}; font-weight: 600; }
      .bs-tab:hover { opacity: 0.85; }
      .post-card {
        background: ${dark ? '#1a2235' : '#fff'};
        border: 1px solid ${grid};
        border-radius: 12px;
        padding: 14px;
        margin-bottom: 10px;
        position: relative;
        scroll-margin-top: 8px;
        transition: box-shadow .15s;
      }
      .post-card.highlight {
        box-shadow: 0 0 0 2px ${accent};
      }
      .post-avatar {
        width: 36px; height: 36px;
        border-radius: 50%;
        background: ${grid};
        object-fit: cover;
        flex-shrink: 0;
      }
      .post-author { font-weight: 600; font-size: 13px; }
      .post-handle { font-size: 11px; opacity: 0.55; }
      .post-time   { font-size: 11px; opacity: 0.5; }
      .post-text   { font-size: 13px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; margin: 8px 0 0; }
      .post-images { display: grid; gap: 6px; margin-top: 10px; }
      .post-images.cols-1 { grid-template-columns: 1fr; }
      .post-images.cols-2 { grid-template-columns: 1fr 1fr; }
      .post-img-wrap { aspect-ratio: 16/9; overflow: hidden; border-radius: 8px; background: ${grid}; }
      .post-img-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .post-metrics { display: flex; gap: 14px; margin-top: 10px; font-size: 12px; opacity: 0.65; }
      .post-open {
        position: absolute; top: 12px; right: 12px;
        font-size: 11px; opacity: 0.45; color: ${accent};
        text-decoration: none; background: none; border: none;
        cursor: pointer; padding: 0;
      }
      .post-open:hover { opacity: 1; }
      .empty-msg {
        display: flex; flex-direction: column; align-items: center;
        justify-content: center; height: 100%; opacity: 0.5;
        font-size: 14px; gap: 8px; text-align: center; padding: 20px;
      }
      .error-msg {
        display: flex; flex-direction: column; align-items: center;
        justify-content: center; height: 100%;
        font-size: 14px; gap: 6px; text-align: center; padding: 20px;
      }
      .error-icon { font-size: 32px; }
      .error-title { font-weight: 600; font-size: 15px; }
      .error-sub { opacity: 0.6; font-size: 13px; max-width: 280px; }
      .dot {
        border-radius: 50%;
        cursor: pointer;
        transition: transform .1s;
      }
      .dot:hover { transform: scale(1.4); }
      ::-webkit-scrollbar { width: 4px; }
      ::-webkit-scrollbar-track { background: transparent; }
      ::-webkit-scrollbar-thumb { background: ${grid}; border-radius: 4px; }
    </style>

    <!-- Header -->
    <div style="padding: 10px 12px 6px; display: flex; gap: 8px; align-items: center; border-bottom: 1px solid ${grid}; flex-shrink: 0;">
      <span style="font-size: 18px;">🦋</span>
      <input class="bs-input" id="bs-handle-input" type="text" value="${handle}" placeholder="handle (e.g. bsky.app)" />
      <button class="bs-btn" id="bs-load-btn">Load</button>
    </div>

    <!-- Tabs -->
    <div style="display: flex; border-bottom: 1px solid ${grid}; flex-shrink: 0; padding: 0 8px;">
      <button class="bs-tab ${activeTab === 'posts' ? 'active' : ''}" data-tab="posts">Posts</button>
      <button class="bs-tab ${activeTab === 'engagement' ? 'active' : ''}" data-tab="engagement">Engagement</button>
    </div>

    <!-- Content -->
    <div id="bs-content" style="flex: 1; overflow: hidden; display: flex; flex-direction: column;">
      <div id="bs-loading" class="empty-msg">
        <span style="font-size:24px;">⏳</span><span>Loading…</span>
      </div>
    </div>
  `;

  const handleInput = ctx.mount.querySelector('#bs-handle-input');
  const loadBtn    = ctx.mount.querySelector('#bs-load-btn');
  const content    = ctx.mount.querySelector('#bs-content');
  const tabs       = ctx.mount.querySelectorAll('.bs-tab');

  let posts = [];

  // ── Tab switching ──────────────────────────────────────────────────────────
  function setTab(tab) {
    activeTab = tab;
    ctx.setState({ tab });
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    if (posts.length) renderCurrentTab();
  }

  tabs.forEach(t => t.addEventListener('click', () => setTab(t.dataset.tab)));

  // ── Load posts ─────────────────────────────────────────────────────────────
  async function loadPosts() {
    const raw = handleInput.value.trim().replace(/^@/, '') || 'bsky.app';
    handle = raw;
    handleInput.value = raw;
    ctx.setState({ handle });

    content.innerHTML = `<div class="empty-msg"><span style="font-size:24px;">⏳</span><span>Loading @${handle}…</span></div>`;

    let result;
    try {
      result = await ctx.data.http({
        url: `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=${POST_LIMIT}&filter=posts_no_replies`,
        cacheSeconds: 60
      });
    } catch (e) {
      showError('🔌', 'Network error', e.message || 'Could not reach Bluesky.');
      return;
    }

    // ── Error handling ───────────────────────────────────────────────────────
    if (result.status === 429) {
      showError('🚦', 'Rate limited', 'Bluesky is throttling requests right now. Wait a moment and try again.');
      return;
    }
    if (result.status === 400 || result.status === 404) {
      const msg = result.data?.message || '';
      const isNotFound = /not found/i.test(msg) || result.status === 404;
      if (isNotFound) {
        showError('🔍', `@${handle} not found`, 'Double-check the handle — it may be misspelled or the account may have been deleted.');
      } else {
        showError('⚠️', 'Bad request', msg || `HTTP ${result.status}`);
      }
      return;
    }
    if (result.status !== 200) {
      showError('⚠️', `Error ${result.status}`, result.data?.message || result.text?.slice(0, 120) || 'Unexpected error from Bluesky.');
      return;
    }

    const feed = result.data?.feed ?? [];
    if (!feed.length) {
      posts = [];
      showEmpty();
      return;
    }

    posts = feed.slice(0, POST_LIMIT).map(item => {
      const p  = item.post;
      const rec = p?.record ?? {};
      const author = p?.author ?? {};
      const ts = rec.createdAt || p?.indexedAt || '';
      const images = (p?.embed?.images ?? p?.embed?.media?.images ?? []).map(img => img.thumb || img.fullsize || '');
      return {
        uri:      p?.uri ?? '',
        cid:      p?.cid ?? '',
        author:   author.displayName || author.handle || '',
        handle:   author.handle || '',
        avatar:   author.avatar || '',
        text:     rec.text ?? '',
        time:     ts,
        likes:    p?.likeCount    ?? 0,
        reposts:  p?.repostCount  ?? 0,
        replies:  p?.replyCount   ?? 0,
        images,
        url: `https://bsky.app/profile/${author.handle}/post/${(p?.uri ?? '').split('/').pop()}`
      };
    });

    renderCurrentTab();
  }

  // ── Render helpers ─────────────────────────────────────────────────────────
  function showError(icon, title, sub) {
    content.innerHTML = `
      <div class="error-msg">
        <div class="error-icon">${icon}</div>
        <div class="error-title">${title}</div>
        <div class="error-sub">${sub}</div>
      </div>`;
  }

  function showEmpty() {
    content.innerHTML = `<div class="empty-msg"><span style="font-size:28px;">🕊️</span><span>No posts found for @${handle}.</span></div>`;
  }

  function renderCurrentTab() {
    if (activeTab === 'posts') renderPosts();
    else renderEngagement();
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return '';
    const now = Date.now();
    const diff = now - d.getTime();
    if (diff < 60000)  return 'just now';
    if (diff < 3600000) return `${Math.floor(diff/60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff/3600000)}h ago`;
    if (diff < 7*86400000) return `${Math.floor(diff/86400000)}d ago`;
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // ── Posts tab ──────────────────────────────────────────────────────────────
  function renderPosts() {
    const scroller = document.createElement('div');
    scroller.style.cssText = 'flex:1; overflow-y:auto; padding: 10px 12px;';

    posts.forEach((p, i) => {
      const card = document.createElement('div');
      card.className = 'post-card';
      card.id = `post-${i}`;

      // Images HTML
      let imagesHtml = '';
      if (p.images.length) {
        const cols = p.images.length === 1 ? 'cols-1' : 'cols-2';
        const imgs = p.images.map(src => `
          <div class="post-img-wrap">
            <img src="${ctx.image(src)}" alt="" loading="lazy" />
          </div>`).join('');
        imagesHtml = `<div class="post-images ${cols}">${imgs}</div>`;
      }

      card.innerHTML = `
        <a href="${p.url}" target="_blank" rel="noopener" class="post-open" title="Open on Bluesky">Open ↗</a>
        <div style="display:flex; gap:10px; align-items:flex-start;">
          <img class="post-avatar" src="${ctx.image(p.avatar || 'https://bsky.app/static/default-avatar.png')}" alt="" />
          <div style="min-width:0; flex:1;">
            <div style="display:flex; align-items:baseline; gap:6px; flex-wrap:wrap;">
              <span class="post-author">${escHtml(p.author)}</span>
              <span class="post-handle">@${escHtml(p.handle)}</span>
              <span class="post-time">${fmtTime(p.time)}</span>
            </div>
            <div class="post-text">${escHtml(p.text)}</div>
            ${imagesHtml}
            <div class="post-metrics">
              <span>💬 ${p.replies}</span>
              <span>🔁 ${p.reposts}</span>
              <span>♥ ${p.likes}</span>
            </div>
          </div>
        </div>
      `;
      scroller.appendChild(card);
    });

    content.innerHTML = '';
    content.appendChild(scroller);
  }

  // ── Engagement tab (scatter chart) ────────────────────────────────────────
  function renderEngagement() {
    if (!posts.length) { showEmpty(); return; }

    const wrap = document.createElement('div');
    wrap.style.cssText = 'flex:1; display:flex; flex-direction:column; overflow:hidden; padding:10px 12px 6px;';

    const title = document.createElement('div');
    title.style.cssText = `font-size:12px; opacity:0.5; margin-bottom:6px; text-align:center;`;
    title.textContent = `@${handle} · likes per post · click a point to jump`;
    wrap.appendChild(title);

    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'flex:1; cursor:crosshair; min-height:0;';
    wrap.appendChild(canvas);

    const tooltip = document.createElement('div');
    tooltip.style.cssText = `
      position:fixed; pointer-events:none; display:none;
      background:${dark ? '#1a2235' : '#fff'};
      border:1px solid ${grid};
      border-radius:8px; padding:8px 10px;
      font-size:12px; max-width:220px; line-height:1.4;
      z-index:999; box-shadow:0 4px 12px rgba(0,0,0,.15);
      color:${text};
    `;
    document.body.appendChild(tooltip);

    content.innerHTML = '';
    content.appendChild(wrap);

    // Compute chart data
    const validPosts = posts.filter(p => p.time);
    if (!validPosts.length) { showEmpty(); return; }

    const times = validPosts.map(p => new Date(p.time).getTime());
    const likes = validPosts.map(p => p.likes);
    const minT = Math.min(...times), maxT = Math.max(...times);
    const maxL = Math.max(...likes, 1);

    let hoveredIdx = -1;
    let dotRects = []; // { cx, cy, r, postIdx }

    function drawChart() {
      const dpr = window.devicePixelRatio || 1;
      const W = canvas.clientWidth, H = canvas.clientHeight;
      if (!W || !H) return;
      canvas.width = W * dpr; canvas.height = H * dpr;
      const g = canvas.getContext('2d');
      g.scale(dpr, dpr);

      const PAD = { top: 16, right: 16, bottom: 38, left: 48 };
      const cw = W - PAD.left - PAD.right;
      const ch = H - PAD.top - PAD.bottom;

      // Axes
      g.strokeStyle = grid;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(PAD.left, PAD.top);
      g.lineTo(PAD.left, PAD.top + ch);
      g.lineTo(PAD.left + cw, PAD.top + ch);
      g.stroke();

      // Y grid lines + labels
      g.fillStyle = text;
      g.font = `10px system-ui`;
      g.textAlign = 'right';
      const ySteps = 4;
      for (let i = 0; i <= ySteps; i++) {
        const val = Math.round((maxL / ySteps) * i);
        const y = PAD.top + ch - (val / maxL) * ch;
        g.fillText(val, PAD.left - 6, y + 3);
        if (i > 0) {
          g.strokeStyle = dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)';
          g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left + cw, y); g.stroke();
        }
      }

      // X axis labels (dates)
      g.textAlign = 'center';
      g.fillStyle = text;
      const tRange = maxT - minT || 1;
      const xSteps = Math.min(4, validPosts.length - 1);
      for (let i = 0; i <= xSteps; i++) {
        const t = minT + (tRange / xSteps) * i;
        const x = PAD.left + ((t - minT) / tRange) * cw;
        const d = new Date(t);
        const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        g.fillText(label, x, PAD.top + ch + 18);
      }

      // Dots
      dotRects = [];
      validPosts.forEach((p, i) => {
        const t = new Date(p.time).getTime();
        const cx = PAD.left + ((t - minT) / tRange) * cw;
        const cy = PAD.top + ch - (p.likes / maxL) * ch;
        const r  = hoveredIdx === i ? 8 : 6;
        dotRects.push({ cx, cy, r, postIdx: posts.indexOf(p) });

        g.beginPath();
        g.arc(cx, cy, r, 0, Math.PI * 2);
        g.fillStyle = hoveredIdx === i ? accent : (dark ? 'rgba(100,140,255,0.75)' : 'rgba(59,130,246,0.75)');
        g.fill();
        if (hoveredIdx === i) {
          g.strokeStyle = '#fff';
          g.lineWidth = 1.5;
          g.stroke();
        }
      });
    }

    function hitTest(mx, my) {
      const rect = canvas.getBoundingClientRect();
      const x = mx - rect.left, y = my - rect.top;
      for (let i = dotRects.length - 1; i >= 0; i--) {
        const d = dotRects[i];
        if (Math.hypot(x - d.cx, y - d.cy) <= d.r + 4) return i;
      }
      return -1;
    }

    canvas.addEventListener('mousemove', e => {
      const hit = hitTest(e.clientX, e.clientY);
      hoveredIdx = hit;
      drawChart();
      if (hit >= 0) {
        const p = validPosts[hit];
        tooltip.style.display = 'block';
        tooltip.style.left = (e.clientX + 14) + 'px';
        tooltip.style.top  = (e.clientY - 10) + 'px';
        tooltip.innerHTML = `<strong>♥ ${p.likes}</strong> &nbsp;🔁 ${p.reposts} &nbsp;💬 ${p.replies}<br><span style="opacity:.7">${escHtml(p.text.slice(0, 80))}${p.text.length > 80 ? '…' : ''}</span>`;
      } else {
        tooltip.style.display = 'none';
      }
    });

    canvas.addEventListener('mouseleave', () => {
      hoveredIdx = -1; drawChart(); tooltip.style.display = 'none';
    });

    canvas.addEventListener('click', e => {
      const hit = hitTest(e.clientX, e.clientY);
      if (hit < 0) return;
      const postIdx = dotRects[hit].postIdx;
      setTab('posts');
      // Ensure posts are rendered first, then scroll + highlight
      requestAnimationFrame(() => {
        const card = ctx.mount.querySelector(`#post-${postIdx}`);
        if (!card) return;
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        card.classList.add('highlight');
        setTimeout(() => card.classList.remove('highlight'), 1800);
      });
    });

    const ro = new ResizeObserver(() => drawChart());
    ro.observe(canvas);
    ctx.onCleanup(() => { ro.disconnect(); tooltip.remove(); });

    requestAnimationFrame(drawChart);
  }

  // ── Escape HTML ────────────────────────────────────────────────────────────
  function escHtml(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  // ── Wire up controls ───────────────────────────────────────────────────────
  loadBtn.addEventListener('click', loadPosts);
  handleInput.addEventListener('keydown', e => { if (e.key === 'Enter') loadPosts(); });

  // ── Initial load ───────────────────────────────────────────────────────────
  await loadPosts();
}
