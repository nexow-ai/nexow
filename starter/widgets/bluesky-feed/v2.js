export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ──────────────────────────────────────────────
  let handle   = ctx.state.handle   || 'bsky.app';
  let activeTab = ctx.state.activeTab || 'posts'; // 'posts' | 'engagement'

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${colors.background}; color:${colors.text};
    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
    box-sizing:border-box;
  `;

  // ── Header ───────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `
    padding:10px 12px 8px; border-bottom:1px solid ${colors.grid};
    flex-shrink:0; display:flex; flex-direction:column; gap:8px;
  `;

  // Handle row
  const handleRow = document.createElement('div');
  handleRow.style.cssText = 'display:flex; gap:8px; align-items:center;';

  const logo = document.createElement('span');
  logo.textContent = '🦋';
  logo.style.cssText = 'font-size:18px; flex-shrink:0;';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = handle;
  input.placeholder = 'handle.bsky.social';
  input.style.cssText = `
    flex:1; padding:6px 10px; border-radius:8px; font-size:13px;
    border:1px solid ${colors.grid}; background:${dark ? '#1a1a2e' : '#f5f5f5'};
    color:${colors.text}; outline:none; min-width:0;
  `;

  const loadBtn = document.createElement('button');
  loadBtn.textContent = 'Load';
  loadBtn.style.cssText = `
    padding:6px 14px; border-radius:8px; border:none; cursor:pointer;
    background:${colors.accent}; color:#fff; font-size:13px; font-weight:600;
    flex-shrink:0;
  `;

  handleRow.append(logo, input, loadBtn);

  // Tab row
  const tabRow = document.createElement('div');
  tabRow.style.cssText = 'display:flex; gap:4px;';

  function makeTab(id, label) {
    const t = document.createElement('button');
    t.dataset.id = id;
    t.textContent = label;
    t.style.cssText = `
      padding:4px 12px; border-radius:20px; border:none; cursor:pointer;
      font-size:12px; font-weight:600; transition:all .15s;
      background:${activeTab === id ? colors.accent : (dark ? '#222' : '#eee')};
      color:${activeTab === id ? '#fff' : colors.text};
    `;
    return t;
  }

  const tabPosts      = makeTab('posts',      '📋 Posts');
  const tabEngagement = makeTab('engagement', '📈 Engagement');
  tabRow.append(tabPosts, tabEngagement);

  header.append(handleRow, tabRow);
  ctx.mount.appendChild(header);

  // ── Content area ─────────────────────────────────────────────────────────
  const content = document.createElement('div');
  content.style.cssText = 'flex:1; overflow:hidden; position:relative;';
  ctx.mount.appendChild(content);

  // ── Posts panel ──────────────────────────────────────────────────────────
  const postsPanel = document.createElement('div');
  postsPanel.style.cssText = `
    position:absolute; inset:0; overflow-y:auto; padding:8px 10px;
    display:${activeTab === 'posts' ? 'block' : 'none'};
  `;
  content.appendChild(postsPanel);

  // ── Engagement panel ─────────────────────────────────────────────────────
  const chartPanel = document.createElement('div');
  chartPanel.style.cssText = `
    position:absolute; inset:0;
    display:${activeTab === 'engagement' ? 'flex' : 'none'};
    flex-direction:column; padding:10px;
  `;
  content.appendChild(chartPanel);

  const chartTitle = document.createElement('div');
  chartTitle.style.cssText = `font-size:11px; color:${colors.text}88; margin-bottom:6px; flex-shrink:0;`;
  chartTitle.textContent = 'Likes over time — click a point to jump to that post';

  const canvasWrap = document.createElement('div');
  canvasWrap.style.cssText = 'flex:1; position:relative; min-height:0;';

  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute; inset:0; width:100%; height:100%;';
  canvasWrap.appendChild(canvas);

  chartPanel.append(chartTitle, canvasWrap);

  // ── State ─────────────────────────────────────────────────────────────────
  let posts = [];
  let postEls = [];   // { el, postId } for scroll-to
  let loading = false;

  // ── Render posts panel ────────────────────────────────────────────────────
  function timeAgo(ts) {
    const diff = Date.now() / 1000 - ts;
    if (diff < 60)    return `${Math.floor(diff)}s`;
    if (diff < 3600)  return `${Math.floor(diff/60)}m`;
    if (diff < 86400) return `${Math.floor(diff/3600)}h`;
    return `${Math.floor(diff/86400)}d`;
  }

  function renderPosts() {
    postsPanel.innerHTML = '';
    postEls = [];
    if (!posts.length) {
      const empty = document.createElement('div');
      empty.style.cssText = `text-align:center; padding:40px; color:${colors.text}88; font-size:14px;`;
      empty.textContent = 'No posts found.';
      postsPanel.appendChild(empty);
      return;
    }
    posts.forEach(p => {
      const card = document.createElement('div');
      card.style.cssText = `
        background:${dark ? '#111827' : '#fafafa'};
        border:1px solid ${colors.grid}; border-radius:12px;
        padding:12px; margin-bottom:8px; cursor:default;
        transition:box-shadow .15s;
      `;
      card.addEventListener('mouseenter', () => card.style.boxShadow = `0 2px 8px ${colors.accent}33`);
      card.addEventListener('mouseleave', () => card.style.boxShadow = '');

      // Author row
      const authorRow = document.createElement('div');
      authorRow.style.cssText = 'display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;';

      const authorInfo = document.createElement('div');
      const name = document.createElement('span');
      name.style.cssText = 'font-weight:700; font-size:13px;';
      name.textContent = p.author;
      const hdl = document.createElement('span');
      hdl.style.cssText = `font-size:11px; color:${colors.text}77; margin-left:6px;`;
      hdl.textContent = `@${p.handle}`;
      authorInfo.append(name, hdl);

      const meta = document.createElement('div');
      meta.style.cssText = `font-size:11px; color:${colors.text}66; display:flex; align-items:center; gap:8px;`;
      const timeEl = document.createElement('span');
      timeEl.textContent = timeAgo(p.createdAt);
      const link = document.createElement('a');
      link.href = p.url; link.target = '_blank'; link.rel = 'noopener';
      link.textContent = '↗';
      link.style.cssText = `color:${colors.accent}; text-decoration:none; font-size:13px;`;
      meta.append(timeEl, link);

      authorRow.append(authorInfo, meta);
      card.appendChild(authorRow);

      // Text
      if (p.text) {
        const txt = document.createElement('p');
        txt.style.cssText = 'margin:0 0 8px; font-size:13px; line-height:1.5; white-space:pre-wrap; word-break:break-word;';
        txt.textContent = p.text;
        card.appendChild(txt);
      }

      // Images
      if (p.media && p.media.length) {
        const grid = document.createElement('div');
        const cols = p.media.length === 1 ? 1 : 2;
        grid.style.cssText = `display:grid; grid-template-columns:repeat(${cols},1fr); gap:4px; margin-bottom:8px; border-radius:8px; overflow:hidden;`;
        p.media.forEach(src => {
          const img = document.createElement('img');
          img.src = ctx.image(src);
          img.style.cssText = 'width:100%; aspect-ratio:16/9; object-fit:cover; display:block;';
          img.loading = 'lazy';
          grid.appendChild(img);
        });
        card.appendChild(grid);
      }

      // Metrics
      const metrics = document.createElement('div');
      metrics.style.cssText = `display:flex; gap:16px; font-size:12px; color:${colors.text}88;`;
      const { likes=0, replies=0, reposts=0 } = p.metrics || {};
      [['💬', replies], ['🔁', reposts], ['♥', likes]].forEach(([icon, val]) => {
        const m = document.createElement('span');
        m.textContent = `${icon} ${val.toLocaleString()}`;
        metrics.appendChild(m);
      });
      card.appendChild(metrics);

      postsPanel.appendChild(card);
      postEls.push({ el: card, postId: p.id });
    });
  }

  // ── Engagement chart ──────────────────────────────────────────────────────
  let hoveredIdx = -1;
  let chartPoints = []; // { x, y, post }

  function drawChart() {
    const dpr = window.devicePixelRatio || 1;
    const W = canvasWrap.clientWidth;
    const H = canvasWrap.clientHeight;
    canvas.width  = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!posts.length) {
      g.fillStyle = colors.text + '88';
      g.font = '13px -apple-system,sans-serif';
      g.textAlign = 'center';
      g.fillText('Load a handle to see engagement', W/2, H/2);
      return;
    }

    // Sort posts by time ascending for chart
    const sorted = [...posts].sort((a,b) => a.createdAt - b.createdAt);
    const likes  = sorted.map(p => (p.metrics?.likes || 0));
    const times  = sorted.map(p => p.createdAt);

    const PAD = { top:20, right:20, bottom:44, left:52 };
    const cW = W - PAD.left - PAD.right;
    const cH = H - PAD.top  - PAD.bottom;

    const minT = Math.min(...times);
    const maxT = Math.max(...times);
    const maxL = Math.max(...likes, 1);

    const tx = t => PAD.left + ((t - minT) / (maxT - minT || 1)) * cW;
    const ty = l => PAD.top  + (1 - l / maxL) * cH;

    // Grid lines
    g.strokeStyle = colors.grid + '66';
    g.lineWidth = 1;
    for (let i=0; i<=4; i++) {
      const y = PAD.top + (i/4) * cH;
      g.beginPath(); g.moveTo(PAD.left, y); g.lineTo(PAD.left+cW, y); g.stroke();
      g.fillStyle = colors.text + '88';
      g.font = '10px -apple-system,sans-serif';
      g.textAlign = 'right';
      g.fillText(Math.round(maxL * (1 - i/4)), PAD.left - 6, y + 3);
    }

    // Y axis label
    g.save();
    g.translate(13, PAD.top + cH/2);
    g.rotate(-Math.PI/2);
    g.fillStyle = colors.text + '77';
    g.font = '10px -apple-system,sans-serif';
    g.textAlign = 'center';
    g.fillText('Likes', 0, 0);
    g.restore();

    // X axis time labels (up to 5)
    g.fillStyle = colors.text + '88';
    g.font = '10px -apple-system,sans-serif';
    g.textAlign = 'center';
    const ticks = Math.min(sorted.length, 5);
    for (let i=0; i<ticks; i++) {
      const idx = Math.round(i * (sorted.length-1) / (ticks-1));
      const x   = tx(times[idx]);
      const d   = new Date(times[idx]*1000);
      const label = `${d.getMonth()+1}/${d.getDate()}`;
      g.fillText(label, x, PAD.top + cH + 14);
    }

    // Trend line
    if (sorted.length > 1) {
      g.strokeStyle = colors.accent + '44';
      g.lineWidth = 1.5;
      g.setLineDash([4,4]);
      g.beginPath();
      sorted.forEach((p,i) => {
        const x=tx(times[i]), y=ty(likes[i]);
        i===0 ? g.moveTo(x,y) : g.lineTo(x,y);
      });
      g.stroke();
      g.setLineDash([]);
    }

    // Points
    chartPoints = [];
    sorted.forEach((p, i) => {
      const x = tx(times[i]);
      const y = ty(likes[i]);
      chartPoints.push({ x, y, post: p });

      const isHov = hoveredIdx === i;
      const r = isHov ? 7 : 5;

      g.beginPath();
      g.arc(x, y, r+2, 0, Math.PI*2);
      g.fillStyle = colors.accent + (isHov ? '33' : '18');
      g.fill();

      g.beginPath();
      g.arc(x, y, r, 0, Math.PI*2);
      g.fillStyle   = isHov ? colors.accent : (dark ? '#60a5fa' : '#3b82f6');
      g.strokeStyle = '#fff';
      g.lineWidth   = 1.5;
      g.fill(); g.stroke();

      // Tooltip
      if (isHov) {
        const label = `♥ ${likes[i].toLocaleString()}  |  ${p.text?.slice(0,40)}${p.text?.length>40?'…':''}`;
        const tW = Math.min(label.length*6.5 + 20, W - 20);
        const tH = 28;
        let tX = x - tW/2;
        let tY = y - tH - 10;
        tX = Math.max(PAD.left, Math.min(tX, W - tW - 4));
        tY = tY < 4 ? y + 14 : tY;

        g.fillStyle   = dark ? '#1e293b' : '#fff';
        g.strokeStyle = colors.accent;
        g.lineWidth   = 1;
        g.beginPath();
        g.roundRect(tX, tY, tW, tH, 6);
        g.fill(); g.stroke();

        g.fillStyle = colors.text;
        g.font = '11px -apple-system,sans-serif';
        g.textAlign = 'left';
        g.fillText(label, tX+8, tY+tH/2+4);
      }
    });
  }

  // Chart interactions
  function getHitIdx(mx, my) {
    let best = -1, bestD = 14;
    chartPoints.forEach(({x,y}, i) => {
      const d = Math.hypot(mx-x, my-y);
      if (d < bestD) { bestD=d; best=i; }
    });
    return best;
  }

  canvas.addEventListener('mousemove', e => {
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    const idx = getHitIdx(mx, my);
    if (idx !== hoveredIdx) {
      hoveredIdx = idx;
      canvas.style.cursor = idx >= 0 ? 'pointer' : 'default';
      drawChart();
    }
  });
  canvas.addEventListener('mouseleave', () => {
    if (hoveredIdx !== -1) { hoveredIdx=-1; drawChart(); }
  });
  canvas.addEventListener('click', e => {
    const r = canvas.getBoundingClientRect();
    const idx = getHitIdx(e.clientX-r.left, e.clientY-r.top);
    if (idx < 0) return;
    const sorted = [...posts].sort((a,b)=>a.createdAt-b.createdAt);
    const target = sorted[idx];
    // Switch to posts tab and scroll
    setTab('posts');
    setTimeout(() => {
      const found = postEls.find(pe => pe.postId === target.id);
      if (found) {
        found.el.scrollIntoView({ behavior:'smooth', block:'center' });
        found.el.style.boxShadow = `0 0 0 2px ${colors.accent}`;
        setTimeout(() => { found.el.style.boxShadow = ''; }, 1800);
      }
    }, 80);
  });

  // Resize → redraw chart
  const ro = new ResizeObserver(() => { if (activeTab==='engagement') drawChart(); });
  ro.observe(canvasWrap);
  ctx.onCleanup(() => ro.disconnect());

  // ── Tab switching ────────────────────────────────────────────────────────
  function setTab(tab) {
    activeTab = tab;
    ctx.setState({ activeTab });
    postsPanel.style.display  = tab==='posts'      ? 'block' : 'none';
    chartPanel.style.display  = tab==='engagement' ? 'flex'  : 'none';
    [tabPosts, tabEngagement].forEach(t => {
      const on = t.dataset.id === tab;
      t.style.background = on ? colors.accent : (dark ? '#222' : '#eee');
      t.style.color      = on ? '#fff' : colors.text;
    });
    if (tab==='engagement') requestAnimationFrame(drawChart);
  }

  tabPosts.addEventListener('click',      () => setTab('posts'));
  tabEngagement.addEventListener('click', () => setTab('engagement'));

  // ── Load posts ────────────────────────────────────────────────────────────
  function showLoading() {
    postsPanel.innerHTML = '';
    postEls = [];
    const sp = document.createElement('div');
    sp.style.cssText = `text-align:center; padding:40px; color:${colors.text}88; font-size:14px;`;
    sp.textContent = '⏳ Loading posts…';
    postsPanel.appendChild(sp);
    if (activeTab==='engagement') {
      posts=[];
      drawChart();
    }
  }

  function showError(msg) {
    postsPanel.innerHTML = '';
    const er = document.createElement('div');
    er.style.cssText = `text-align:center; padding:40px; color:#f87171; font-size:13px;`;
    er.textContent = `⚠️ ${msg}`;
    postsPanel.appendChild(er);
    posts=[]; drawChart();
  }

  async function loadHandle(h) {
    if (loading) return;
    loading = true;
    showLoading();
    try {
      const fetched = await ctx.data.feed({ provider:'bluesky', channel: h, limit:50 });
      posts = fetched || [];
      renderPosts();
      if (activeTab==='engagement') requestAnimationFrame(drawChart);
      else drawChart(); // pre-draw so tab switch is instant
    } catch(e) {
      showError(e.message || 'Failed to load posts.');
      posts=[];
    } finally {
      loading=false;
    }
  }

  function doLoad() {
    const h = input.value.trim().replace(/^@/, '');
    if (!h) return;
    handle = h;
    ctx.setState({ handle });
    loadHandle(handle);
  }

  loadBtn.addEventListener('click', doLoad);
  input.addEventListener('keydown', e => { if (e.key==='Enter') doLoad(); });

  // ── Initial load ───────────────────────────────────────────────────────────
  setTab(activeTab);
  loadHandle(handle);
}
