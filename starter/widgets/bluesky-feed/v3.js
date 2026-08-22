export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ── */
  let handle   = ctx.state.handle   || 'bsky.app';
  let activeTab = ctx.state.tab     || 'posts';   // 'posts' | 'engagement'

  /* ── root layout ── */
  ctx.mount.style.cssText = `
    font-family: system-ui, sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
    box-sizing: border-box;
  `;

  /* ══════════════════════════════════════════════
     TOP BAR  (handle input + tabs)
  ══════════════════════════════════════════════ */
  const topBar = document.createElement('div');
  topBar.style.cssText = `
    padding: 10px 12px 0; flex-shrink: 0;
    border-bottom: 1px solid ${colors.grid};
  `;

  /* handle input row */
  const inputRow = document.createElement('div');
  inputRow.style.cssText = `display:flex; gap:6px; margin-bottom:10px;`;

  const input = document.createElement('input');
  input.value = handle;
  input.placeholder = 'e.g. bsky.app or someone.bsky.social';
  input.style.cssText = `
    flex:1; padding:7px 10px; border-radius:8px; font-size:14px;
    border:1px solid ${colors.grid};
    background:${dark ? '#1e2535' : '#f5f7fa'};
    color:${colors.text}; outline:none;
  `;

  const loadBtn = document.createElement('button');
  loadBtn.textContent = 'Load';
  loadBtn.style.cssText = `
    padding:7px 16px; border-radius:8px; border:none; cursor:pointer;
    background:${colors.accent}; color:#fff; font-size:14px; font-weight:600;
  `;

  inputRow.append(input, loadBtn);

  /* tabs */
  const tabRow = document.createElement('div');
  tabRow.style.cssText = `display:flex; gap:0;`;

  function makeTab(id, label) {
    const t = document.createElement('button');
    t.dataset.id = id;
    t.textContent = label;
    t.style.cssText = `
      padding:7px 18px; border:none; cursor:pointer; font-size:14px;
      background:transparent; border-bottom:2px solid transparent;
      transition:color .15s, border-color .15s;
    `;
    tabRow.appendChild(t);
    return t;
  }
  const tabPosts = makeTab('posts', '📝 Posts');
  const tabEngage = makeTab('engagement', '📈 Engagement');

  function styleTab(id) {
    [tabPosts, tabEngage].forEach(t => {
      const active = t.dataset.id === id;
      t.style.color        = active ? colors.accent : colors.text;
      t.style.borderBottom = active ? `2px solid ${colors.accent}` : '2px solid transparent';
      t.style.fontWeight   = active ? '600' : '400';
    });
  }
  styleTab(activeTab);

  topBar.append(inputRow, tabRow);
  ctx.mount.appendChild(topBar);

  /* ── panels ── */
  const panelWrap = document.createElement('div');
  panelWrap.style.cssText = `flex:1; overflow:hidden; position:relative;`;
  ctx.mount.appendChild(panelWrap);

  /* POSTS panel */
  const postsPanel = document.createElement('div');
  postsPanel.style.cssText = `
    position:absolute; inset:0; overflow-y:auto; padding:12px;
    box-sizing:border-box; display:flex; flex-direction:column; gap:12px;
  `;

  /* ENGAGEMENT panel */
  const engagePanel = document.createElement('div');
  engagePanel.style.cssText = `
    position:absolute; inset:0; overflow:hidden; padding:12px;
    box-sizing:border-box; display:flex; flex-direction:column; gap:8px;
  `;

  function showPanel(id) {
    postsPanel.style.display   = id === 'posts'      ? 'flex' : 'none';
    engagePanel.style.display  = id === 'engagement' ? 'flex' : 'none';
  }
  panelWrap.append(postsPanel, engagePanel);
  showPanel(activeTab);

  /* ══════════════════════════════════════════════
     HELPERS
  ══════════════════════════════════════════════ */
  function timeAgo(ts) {
    const s = Math.floor((Date.now() / 1000) - ts);
    if (s < 60)   return `${s}s`;
    if (s < 3600) return `${Math.floor(s/60)}m`;
    if (s < 86400) return `${Math.floor(s/3600)}h`;
    return `${Math.floor(s/86400)}d`;
  }

  function fmtDate(ts) {
    return new Date(ts * 1000).toLocaleDateString(undefined,
      { month:'short', day:'numeric', year:'numeric' });
  }

  function fmt(n) {
    if (!n) return '0';
    if (n >= 1000) return (n/1000).toFixed(1) + 'k';
    return String(n);
  }

  /* ══════════════════════════════════════════════
     POST CARD RENDERER
  ══════════════════════════════════════════════ */
  function buildCard(post, idx) {
    const card = document.createElement('div');
    card.id = `post-${idx}`;
    card.style.cssText = `
      background:${dark ? '#1a2032' : '#ffffff'};
      border:1px solid ${colors.grid};
      border-radius:12px; padding:14px;
      display:flex; flex-direction:column; gap:10px;
      transition:border-color .2s;
    `;

    /* header row */
    const header = document.createElement('div');
    header.style.cssText = `display:flex; justify-content:space-between; align-items:flex-start; gap:8px;`;

    const authorBlock = document.createElement('div');
    const authorName = document.createElement('div');
    authorName.textContent = post.author || post.handle;
    authorName.style.cssText = `font-weight:700; font-size:15px;`;
    const authorHandle = document.createElement('div');
    authorHandle.textContent = `@${post.handle}`;
    authorHandle.style.cssText = `font-size:12px; color:${dark ? '#8899bb' : '#666'};`;
    authorBlock.append(authorName, authorHandle);

    const rightBlock = document.createElement('div');
    rightBlock.style.cssText = `display:flex; flex-direction:column; align-items:flex-end; gap:4px; flex-shrink:0;`;

    const timeEl = document.createElement('span');
    timeEl.textContent = timeAgo(post.createdAt);
    timeEl.title = fmtDate(post.createdAt);
    timeEl.style.cssText = `font-size:12px; color:${dark ? '#8899bb' : '#888'};`;

    /* open on Bluesky */
    const extLink = document.createElement('a');
    extLink.href = post.url;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = 'Open ↗';
    extLink.style.cssText = `
      font-size:12px; color:${colors.accent}; text-decoration:none;
      padding:2px 8px; border:1px solid ${colors.accent}; border-radius:6px;
    `;
    extLink.addEventListener('mouseover', () => extLink.style.background = colors.accent + '22');
    extLink.addEventListener('mouseout',  () => extLink.style.background = 'transparent');

    rightBlock.append(timeEl, extLink);
    header.append(authorBlock, rightBlock);
    card.appendChild(header);

    /* text */
    if (post.text) {
      const textEl = document.createElement('div');
      textEl.textContent = post.text;
      textEl.style.cssText = `font-size:14px; line-height:1.55; white-space:pre-wrap; word-break:break-word;`;
      card.appendChild(textEl);
    }

    /* images — fixed-height placeholders prevent layout shift */
    if (post.media && post.media.length) {
      const imgGrid = document.createElement('div');
      const cols = post.media.length === 1 ? 1 : 2;
      imgGrid.style.cssText = `
        display:grid;
        grid-template-columns:repeat(${cols},1fr);
        gap:6px;
      `;

      post.media.forEach(rawUrl => {
        const wrap = document.createElement('div');
        wrap.style.cssText = `
          width:100%; aspect-ratio:16/9;
          border-radius:8px; overflow:hidden;
          background:${dark ? '#0e1420' : '#e8ecf2'};
          position:relative;
        `;

        const img = document.createElement('img');
        img.src = ctx.image(rawUrl);
        img.alt = '';
        img.loading = 'lazy';
        img.style.cssText = `
          width:100%; height:100%; object-fit:cover;
          opacity:0; transition:opacity .3s;
          position:absolute; inset:0;
        `;
        img.addEventListener('load',  () => { img.style.opacity = '1'; });
        img.addEventListener('error', () => { wrap.style.background = dark ? '#151c2c' : '#dde2eb'; });

        wrap.appendChild(img);
        imgGrid.appendChild(wrap);
      });

      card.appendChild(imgGrid);
    }

    /* metrics row */
    const metrics = document.createElement('div');
    metrics.style.cssText = `
      display:flex; gap:18px; font-size:13px;
      color:${dark ? '#8899bb' : '#666'};
      padding-top:4px; border-top:1px solid ${colors.grid};
    `;
    const m = post.metrics || {};
    [{icon:'💬', val:m.replies},{icon:'🔁', val:m.reposts},{icon:'♥', val:m.likes}].forEach(({icon,val}) => {
      const s = document.createElement('span');
      s.textContent = `${icon} ${fmt(val)}`;
      metrics.appendChild(s);
    });
    card.appendChild(metrics);

    return card;
  }

  /* ══════════════════════════════════════════════
     DATA LOADING
  ══════════════════════════════════════════════ */
  let posts = [];

  function setLoading(msg) {
    postsPanel.innerHTML = '';
    const d = document.createElement('div');
    d.style.cssText = `margin:40px auto; color:${dark ? '#8899bb' : '#888'}; font-size:15px;`;
    d.textContent = msg;
    postsPanel.appendChild(d);
  }

  async function loadPosts() {
    setLoading(`Loading posts for @${handle}…`);
    if (activeTab === 'engagement') drawEngagement([]);

    try {
      posts = await ctx.data.feed({ provider: 'bluesky', channel: handle, limit: 50 });
    } catch (e) {
      setLoading(`⚠️ ${e.message || 'Could not load posts'}`);
      return;
    }

    if (!posts.length) {
      setLoading('No posts found.');
      return;
    }

    postsPanel.innerHTML = '';
    posts.forEach((p, i) => {
      const card = buildCard(p, i);
      postsPanel.appendChild(card);
    });

    if (activeTab === 'engagement') drawEngagement(posts);
  }

  /* ══════════════════════════════════════════════
     ENGAGEMENT CHART  (Canvas scatter)
  ══════════════════════════════════════════════ */
  const engageTitle = document.createElement('div');
  engageTitle.style.cssText = `font-size:13px; color:${dark ? '#8899bb' : '#888'}; flex-shrink:0;`;
  engageTitle.textContent = 'Likes over time — click a dot to jump to that post';

  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = `flex:1; position:relative; min-height:0;`;

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `width:100%; height:100%; cursor:crosshair;`;
  canvasWrap.appendChild(canvas);

  const tooltip = document.createElement('div');
  tooltip.style.cssText = `
    position:absolute; pointer-events:none; display:none;
    background:${dark ? '#1a2032' : '#fff'};
    border:1px solid ${colors.grid}; border-radius:8px;
    padding:8px 10px; font-size:12px; max-width:200px;
    color:${colors.text}; line-height:1.4; z-index:10;
  `;
  canvasWrap.appendChild(tooltip);
  engagePanel.append(engageTitle, canvasWrap);

  let plotPoints = [];   // { x, y, post, idx }
  const PAD = { top: 20, right: 20, bottom: 40, left: 52 };

  function drawEngagement(data) {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    plotPoints = [];

    if (!data.length) {
      g.fillStyle = dark ? '#8899bb' : '#888';
      g.font = '14px system-ui';
      g.textAlign = 'center';
      g.fillText('Load a handle to see engagement', W / 2, H / 2);
      return;
    }

    const chartW = W - PAD.left - PAD.right;
    const chartH = H - PAD.top  - PAD.bottom;

    const times  = data.map(p => p.createdAt);
    const likes  = data.map(p => p.metrics?.likes || 0);
    const minT   = Math.min(...times), maxT = Math.max(...times);
    const maxL   = Math.max(...likes, 1);

    const xOf = t  => PAD.left + (maxT === minT ? chartW / 2 : (t - minT) / (maxT - minT) * chartW);
    const yOf = l  => PAD.top  + chartH - (l / maxL) * chartH;

    /* axes */
    g.strokeStyle = colors.grid;
    g.lineWidth   = 1;
    g.beginPath();
    g.moveTo(PAD.left, PAD.top);
    g.lineTo(PAD.left, PAD.top + chartH);
    g.lineTo(PAD.left + chartW, PAD.top + chartH);
    g.stroke();

    /* y-axis labels */
    g.fillStyle   = dark ? '#8899bb' : '#888';
    g.font        = '11px system-ui';
    g.textAlign   = 'right';
    [0, 0.25, 0.5, 0.75, 1].forEach(f => {
      const val = Math.round(f * maxL);
      const y   = yOf(val);
      g.fillText(fmt(val), PAD.left - 6, y + 4);
      g.strokeStyle = colors.grid + '55';
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left + chartW, y); g.stroke();
    });

    /* x-axis date labels */
    g.textAlign = 'center';
    const dateSet = new Set();
    data.forEach(p => {
      const d = new Date(p.createdAt * 1000);
      const label = d.toLocaleDateString(undefined, { month:'short', day:'numeric' });
      if (!dateSet.has(label)) {
        dateSet.add(label);
        g.fillText(label, xOf(p.createdAt), PAD.top + chartH + 18);
      }
    });

    /* dots */
    data.forEach((p, i) => {
      const x = xOf(p.createdAt);
      const y = yOf(p.metrics?.likes || 0);
      const r = 6;

      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fillStyle   = colors.accent + 'cc';
      g.fill();
      g.strokeStyle = colors.accent;
      g.lineWidth   = 1.5;
      g.stroke();

      plotPoints.push({ x, y, r, post: p, idx: i });
    });
  }

  /* ── canvas interaction ── */
  function hitTest(ex, ey) {
    const rect = canvas.getBoundingClientRect();
    const mx   = ex - rect.left;
    const my   = ey - rect.top;
    return plotPoints.find(p => Math.hypot(p.x - mx, p.y - my) <= p.r + 4) || null;
  }

  canvas.addEventListener('mousemove', e => {
    const hit = hitTest(e.clientX, e.clientY);
    if (hit) {
      canvas.style.cursor = 'pointer';
      tooltip.style.display = 'block';
      tooltip.innerHTML = `<strong>♥ ${fmt(hit.post.metrics?.likes || 0)}</strong><br>${(hit.post.text || '').slice(0, 80)}${(hit.post.text || '').length > 80 ? '…' : ''}`;
      const rect = canvasWrap.getBoundingClientRect();
      let lx = hit.x + 10, ly = hit.y - 10;
      if (lx + 200 > rect.width)  lx = hit.x - 210;
      if (ly < 0) ly = hit.y + 10;
      tooltip.style.left = lx + 'px';
      tooltip.style.top  = ly + 'px';
    } else {
      canvas.style.cursor = 'crosshair';
      tooltip.style.display = 'none';
    }
  });

  canvas.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

  canvas.addEventListener('click', e => {
    const hit = hitTest(e.clientX, e.clientY);
    if (!hit) return;
    /* switch to posts tab and scroll to that card */
    activeTab = 'posts';
    ctx.setState({ tab: 'posts', handle });
    styleTab('posts');
    showPanel('posts');

    const card = document.getElementById(`post-${hit.idx}`);
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.style.borderColor = colors.accent;
      setTimeout(() => { card.style.borderColor = colors.grid; }, 1400);
    }
  });

  /* redraw engagement on resize */
  const ro = new ResizeObserver(() => {
    if (activeTab === 'engagement' && posts.length) drawEngagement(posts);
  });
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  /* ══════════════════════════════════════════════
     WIRE-UPS
  ══════════════════════════════════════════════ */
  tabRow.addEventListener('click', e => {
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (!id || id === activeTab) return;
    activeTab = id;
    ctx.setState({ tab: id, handle });
    styleTab(id);
    showPanel(id);
    if (id === 'engagement' && posts.length) drawEngagement(posts);
  });

  function triggerLoad() {
    const v = input.value.trim().replace(/^@/, '');
    if (!v) return;
    handle = v;
    ctx.setState({ handle, tab: activeTab });
    loadPosts();
  }

  loadBtn.addEventListener('click', triggerLoad);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') triggerLoad(); });

  /* initial load */
  await loadPosts();
  if (activeTab === 'engagement') drawEngagement(posts);
}
