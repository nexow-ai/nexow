export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ──────────────────────────────────────────────
  const saved = ctx.state;
  let activeTag   = saved.activeTag  || '';
  let feedMode    = saved.feedMode   || 'latest';   // 'latest' | 'top'
  let density     = saved.density    || 'comfortable'; // 'compact' | 'comfortable'
  let activeTab   = saved.activeTab  || 'feed';      // 'feed' | 'reading-list'
  let inputValue  = activeTag;

  // ── Root styles ──────────────────────────────────────────────────────────
  const rootStyle = `
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    display: flex; flex-direction: column;
    height: 100%; overflow: hidden;
  `;

  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = rootStyle;

  // ── Header ───────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `
    padding: 10px 14px 0;
    border-bottom: 1px solid ${colors.grid};
    flex-shrink: 0;
  `;
  ctx.mount.appendChild(header);

  // Row 1: tabs + density + refresh
  const row1 = document.createElement('div');
  row1.style.cssText = 'display:flex; align-items:center; gap:8px; margin-bottom:8px;';

  const tabFeed = makeTab('📰 Feed', activeTab === 'feed');
  const tabRL   = makeTab('🔖 Reading List', activeTab === 'reading-list');

  const spacer = document.createElement('div'); spacer.style.flex = '1';

  const densityBtn = makeIconBtn(density === 'compact' ? '⊟ Comfortable' : '⊞ Compact', '#888');
  const refreshBtn = makeIconBtn('↺', '#888');

  row1.append(tabFeed, tabRL, spacer, densityBtn, refreshBtn);
  header.appendChild(row1);

  // Row 2: tag input + latest/top toggle (only in feed tab)
  const row2 = document.createElement('div');
  row2.style.cssText = 'display:flex; align-items:center; gap:8px; margin-bottom:8px;';

  const tagWrap = document.createElement('div');
  tagWrap.style.cssText = `
    display:flex; align-items:center; gap:6px;
    background:${dark ? '#1e2630' : '#f0f4f8'};
    border: 1px solid ${colors.grid}; border-radius:6px;
    padding: 4px 8px; flex:1;
  `;

  const tagIcon = document.createElement('span');
  tagIcon.textContent = '🏷';
  tagIcon.style.cssText = 'font-size:12px; opacity:0.7';

  const tagInput = document.createElement('input');
  tagInput.placeholder = 'Filter by tag (e.g. javascript)…';
  tagInput.value = inputValue;
  tagInput.style.cssText = `
    border:none; outline:none; background:transparent;
    color:${colors.text}; font-size:13px; flex:1; min-width:0;
  `;

  const clearBtn = document.createElement('button');
  clearBtn.textContent = '×';
  clearBtn.style.cssText = `
    border:none; background:none; cursor:pointer; color:#888;
    font-size:16px; padding:0; line-height:1;
    display:${activeTag ? 'block' : 'none'};
  `;

  tagWrap.append(tagIcon, tagInput, clearBtn);

  const modeToggle = document.createElement('div');
  modeToggle.style.cssText = `
    display:flex; border:1px solid ${colors.grid}; border-radius:6px; overflow:hidden; flex-shrink:0;
  `;
  const btnLatest = modeBtn('Latest', feedMode === 'latest');
  const btnTop    = modeBtn('Top', feedMode === 'top');
  modeToggle.append(btnLatest, btnTop);

  row2.append(tagWrap, modeToggle);
  header.appendChild(row2);

  // ── Chart + content area ─────────────────────────────────────────────────
  const body = document.createElement('div');
  body.style.cssText = 'flex:1; overflow:hidden; display:flex; flex-direction:column;';
  ctx.mount.appendChild(body);

  // Tag chart strip (feed tab only)
  const chartStrip = document.createElement('div');
  chartStrip.style.cssText = `
    padding: 6px 14px 0;
    flex-shrink: 0;
    display: none;
  `;
  body.appendChild(chartStrip);

  // Scrollable cards
  const scroller = document.createElement('div');
  scroller.style.cssText = `
    flex:1; overflow-y:auto; padding:10px 12px;
    scrollbar-width:thin;
  `;
  body.appendChild(scroller);

  // ── Helper: make tab button ───────────────────────────────────────────────
  function makeTab(label, active) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = `
      border:none; cursor:pointer; padding:5px 12px; border-radius:6px 6px 0 0;
      font-size:13px; font-weight:${active ? '600' : '400'};
      background:${active ? colors.accent : 'transparent'};
      color:${active ? '#fff' : colors.text}; transition:background 0.15s;
    `;
    return btn;
  }

  function makeIconBtn(label, color) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = `
      border:none; background:none; cursor:pointer; color:${color};
      font-size:12px; padding:4px 8px; border-radius:4px;
      border:1px solid ${colors.grid};
    `;
    return btn;
  }

  function modeBtn(label, active) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.dataset.mode = label.toLowerCase();
    btn.style.cssText = `
      border:none; cursor:pointer; padding:4px 12px; font-size:12px;
      background:${active ? colors.accent : 'transparent'};
      color:${active ? '#fff' : colors.text};
    `;
    return btn;
  }

  // ── Reading list helpers ──────────────────────────────────────────────────
  async function getReadingList() {
    const items = await ctx.store.list();
    return items.filter(i => i.key.startsWith('rl:')).map(i => ({ key: i.key, ...i.value }));
  }

  async function saveArticle(post) {
    const key = 'rl:' + post.id;
    const existing = await ctx.store.get(key);
    if (existing) return false;
    await ctx.store.put(key, {
      id: post.id, url: post.url,
      title: extractTitle(post.text),
      author: post.author, handle: post.handle,
      tags: extractTags(post.text),
      readingTime: post.stats?.reading_minutes || 0,
      reactions: post.metrics?.likes || 0,
      coverImage: post.media?.[0] || null,
      createdAt: post.createdAt,
      read: false,
    });
    return true;
  }

  async function toggleRead(key) {
    const item = await ctx.store.get(key);
    if (!item) return;
    await ctx.store.put(key, { ...item, read: !item.read });
    renderReadingList();
    updateBadge();
  }

  async function removeArticle(key) {
    await ctx.store.delete(key);
    renderReadingList();
    updateBadge();
  }

  async function updateBadge() {
    const list = await getReadingList();
    tabRL.textContent = `🔖 Reading List${list.length ? ` (${list.length})` : ''}`;
  }

  // ── Text parsers ─────────────────────────────────────────────────────────
  function extractTitle(text) {
    return text?.split('\n')[0] || 'Untitled';
  }

  function extractDescription(text) {
    const lines = text?.split('\n').filter(l => l.trim()) || [];
    return lines[1] || '';
  }

  function extractTags(text) {
    const matches = text?.match(/#[\w]+/g) || [];
    return matches.map(t => t.slice(1)).filter(t => t !== 'tag');
  }

  function timeAgo(ts) {
    const s = Math.floor(Date.now() / 1000 - ts);
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  // ── Tag chart renderer ───────────────────────────────────────────────────
  async function renderTagChart(posts) {
    chartStrip.innerHTML = '';
    if (!posts || !posts.length) { chartStrip.style.display = 'none'; return; }

    const freq = {};
    posts.forEach(p => {
      extractTags(p.text).forEach(t => { freq[t] = (freq[t] || 0) + 1; });
    });
    const sorted = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 12);
    if (!sorted.length) { chartStrip.style.display = 'none'; return; }

    chartStrip.style.display = 'block';

    const label = document.createElement('div');
    label.textContent = 'Topics in this feed';
    label.style.cssText = `font-size:11px; color:#888; margin-bottom:4px; font-weight:500;`;
    chartStrip.appendChild(label);

    const bars = document.createElement('div');
    bars.style.cssText = 'display:flex; flex-direction:column; gap:3px;';
    chartStrip.appendChild(bars);

    const maxCount = sorted[0][1];
    const palette = ['#6366f1','#f43f5e','#f59e0b','#10b981','#3b82f6','#ec4899',
                     '#8b5cf6','#14b8a6','#f97316','#06b6d4','#84cc16','#a855f7'];

    sorted.forEach(([tag, count], i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex; align-items:center; gap:6px; cursor:pointer;';
      row.title = `Filter by #${tag}`;

      const tagLbl = document.createElement('span');
      tagLbl.textContent = '#' + tag;
      tagLbl.style.cssText = `
        font-size:10px; color:${palette[i % palette.length]};
        width:90px; text-align:right; flex-shrink:0;
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
      `;

      const barTrack = document.createElement('div');
      barTrack.style.cssText = `flex:1; background:${dark ? '#1e2630' : '#e5e7eb'}; border-radius:3px; height:10px;`;

      const barFill = document.createElement('div');
      const pct = Math.max(4, Math.round((count / maxCount) * 100));
      barFill.style.cssText = `
        height:100%; width:${pct}%; background:${palette[i % palette.length]};
        border-radius:3px; transition:width 0.4s ease;
      `;

      const countLbl = document.createElement('span');
      countLbl.textContent = count;
      countLbl.style.cssText = `font-size:10px; color:#888; width:18px; flex-shrink:0;`;

      barTrack.appendChild(barFill);
      row.append(tagLbl, barTrack, countLbl);

      row.addEventListener('click', () => {
        activeTag = tag;
        inputValue = tag;
        tagInput.value = tag;
        clearBtn.style.display = 'block';
        ctx.setState({ activeTag });
        loadFeed();
      });

      bars.appendChild(row);
    });
  }

  // ── Card renderer ─────────────────────────────────────────────────────────
  async function renderFeed(posts) {
    scroller.innerHTML = '';
    await renderTagChart(posts);

    if (!posts.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'text-align:center; padding:40px 20px; color:#888;';
      empty.innerHTML = `<div style="font-size:32px">📭</div>
        <div style="margin-top:8px">No articles found${activeTag ? ` for <b>#${activeTag}</b>` : ''}.</div>
        <div style="font-size:12px; margin-top:4px; color:#aaa;">Try a different tag or switch to Latest.</div>`;
      scroller.appendChild(empty);
      return;
    }

    const isCompact = density === 'compact';
    const rlItems = await getReadingList();
    const savedIds = new Set(rlItems.map(i => i.id));

    posts.forEach(post => {
      const title       = extractTitle(post.text);
      const description = extractDescription(post.text);
      const tags        = extractTags(post.text);
      const coverImage  = post.media?.[0] || null;
      const reactions   = post.metrics?.likes || 0;
      const comments    = post.metrics?.replies || 0;
      const readMins    = post.stats?.reading_minutes;
      const isSaved     = savedIds.has(post.id);

      const card = document.createElement('div');
      card.style.cssText = `
        background:${dark ? '#151c25' : '#ffffff'};
        border:1px solid ${colors.grid};
        border-radius:10px; margin-bottom:${isCompact ? '6px' : '12px'};
        overflow:hidden; transition:box-shadow 0.15s;
        cursor:pointer;
      `;
      card.addEventListener('mouseenter', () => {
        card.style.boxShadow = `0 2px 12px ${dark ? '#0005' : '#0001'}`;
      });
      card.addEventListener('mouseleave', () => {
        card.style.boxShadow = 'none';
      });

      // Cover image (comfortable only + only if present)
      if (!isCompact && coverImage) {
        const imgWrap = document.createElement('div');
        imgWrap.style.cssText = 'width:100%; height:160px; overflow:hidden; background:#1e2630;';
        const img = document.createElement('img');
        img.src = ctx.image(coverImage);
        img.alt = title;
        img.style.cssText = 'width:100%; height:100%; object-fit:cover; display:block;';
        img.onerror = () => { imgWrap.style.display = 'none'; };
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
      }

      const inner = document.createElement('div');
      inner.style.cssText = `padding:${isCompact ? '8px 12px' : '12px 14px'};`;

      // Author row
      const authorRow = document.createElement('div');
      authorRow.style.cssText = `
        display:flex; align-items:center; gap:6px; margin-bottom:${isCompact ? '3px' : '6px'};
      `;
      const avatar = document.createElement('div');
      avatar.style.cssText = `
        width:${isCompact ? '20px' : '24px'}; height:${isCompact ? '20px' : '24px'};
        border-radius:50%; background:${colors.accent};
        display:flex; align-items:center; justify-content:center;
        font-size:${isCompact ? '10px' : '12px'}; color:#fff; flex-shrink:0; font-weight:600;
      `;
      avatar.textContent = (post.author || '?')[0].toUpperCase();

      const authorName = document.createElement('span');
      authorName.textContent = post.author || post.handle || 'Unknown';
      authorName.style.cssText = `font-size:${isCompact ? '11px' : '12px'}; color:#888; font-weight:500;`;

      const dot = document.createElement('span');
      dot.textContent = '·';
      dot.style.color = '#aaa';

      const timeEl = document.createElement('span');
      timeEl.textContent = timeAgo(post.createdAt);
      timeEl.style.cssText = `font-size:${isCompact ? '10px' : '11px'}; color:#aaa;`;

      authorRow.append(avatar, authorName, dot, timeEl);

      // Title
      const titleEl = document.createElement('a');
      titleEl.href = post.url;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener';
      titleEl.textContent = title;
      titleEl.style.cssText = `
        display:block; font-size:${isCompact ? '13px' : '15px'}; font-weight:600;
        color:${colors.text}; text-decoration:none; line-height:1.35;
        margin-bottom:${isCompact ? '4px' : '6px'};
      `;
      titleEl.addEventListener('mouseenter', () => { titleEl.style.color = colors.accent; });
      titleEl.addEventListener('mouseleave', () => { titleEl.style.color = colors.text; });

      // Description (comfortable only)
      if (!isCompact && description) {
        const desc = document.createElement('div');
        desc.textContent = description;
        desc.style.cssText = `
          font-size:13px; color:#888; margin-bottom:8px;
          line-height:1.45; display:-webkit-box;
          -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
        `;
        inner.append(authorRow, titleEl, desc);
      } else {
        inner.append(authorRow, titleEl);
      }

      // Bottom row: tags + meta + save
      const bottom = document.createElement('div');
      bottom.style.cssText = `
        display:flex; align-items:center; gap:8px; flex-wrap:wrap;
        margin-top:${isCompact ? '4px' : '8px'};
      `;

      // Tags
      const visibleTags = tags.slice(0, isCompact ? 2 : 4);
      visibleTags.forEach(t => {
        const chip = document.createElement('span');
        chip.textContent = '#' + t;
        chip.style.cssText = `
          font-size:${isCompact ? '10px' : '11px'}; padding:2px 7px; border-radius:4px;
          background:${dark ? '#1e2a3a' : '#e8f0fe'};
          color:${colors.accent}; cursor:pointer; font-weight:500;
        `;
        chip.addEventListener('click', (e) => {
          e.preventDefault();
          activeTag = t; inputValue = t; tagInput.value = t;
          clearBtn.style.display = 'block';
          ctx.setState({ activeTag });
          loadFeed();
        });
        bottom.appendChild(chip);
      });

      const metaSpacer = document.createElement('div'); metaSpacer.style.flex = '1';

      // Reading time
      const meta = document.createElement('span');
      meta.style.cssText = `font-size:${isCompact ? '10px' : '11px'}; color:#aaa; white-space:nowrap;`;
      const parts = [];
      if (readMins) parts.push(`⏱ ${readMins}m`);
      if (reactions) parts.push(`❤️ ${reactions}`);
      if (comments)  parts.push(`💬 ${comments}`);
      meta.textContent = parts.join('  ');

      // Save button
      const saveBtn = document.createElement('button');
      saveBtn.textContent = isSaved ? '✓ Saved' : '+ Save';
      saveBtn.style.cssText = `
        border:1px solid ${isSaved ? '#10b981' : colors.grid};
        background:${isSaved ? (dark ? '#0d2e23' : '#ecfdf5') : 'transparent'};
        color:${isSaved ? '#10b981' : '#888'};
        cursor:${isSaved ? 'default' : 'pointer'};
        font-size:11px; padding:2px 8px; border-radius:4px;
      `;

      if (!isSaved) {
        saveBtn.addEventListener('click', async (e) => {
          e.preventDefault();
          const ok = await saveArticle(post);
          if (ok) {
            saveBtn.textContent = '✓ Saved';
            saveBtn.style.borderColor = '#10b981';
            saveBtn.style.background = dark ? '#0d2e23' : '#ecfdf5';
            saveBtn.style.color = '#10b981';
            saveBtn.style.cursor = 'default';
            updateBadge();
          }
        });
      }

      bottom.append(metaSpacer, meta, saveBtn);
      inner.appendChild(bottom);
      card.appendChild(inner);
      scroller.appendChild(card);
    });
  }

  // ── Reading list renderer ────────────────────────────────────────────────
  async function renderReadingList() {
    scroller.innerHTML = '';
    chartStrip.style.display = 'none';
    const list = await getReadingList();

    if (!list.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'text-align:center; padding:40px 20px; color:#888;';
      empty.innerHTML = `<div style="font-size:32px">🔖</div>
        <div style="margin-top:8px">Your reading list is empty.</div>
        <div style="font-size:12px; margin-top:4px; color:#aaa;">Hit "+ Save" on any article in the feed to add it here.</div>`;
      scroller.appendChild(empty);
      return;
    }

    const isCompact = density === 'compact';

    // Unread first, then read
    const unread = list.filter(i => !i.read);
    const read   = list.filter(i =>  i.read);
    const ordered = [...unread, ...read];

    if (unread.length) {
      const sec = document.createElement('div');
      sec.textContent = `Unread — ${unread.length}`;
      sec.style.cssText = 'font-size:11px; font-weight:600; color:#888; margin-bottom:6px; padding:0 2px;';
      scroller.appendChild(sec);
    }

    ordered.forEach((item, idx) => {
      if (idx === unread.length && read.length && unread.length) {
        const sec = document.createElement('div');
        sec.textContent = `Read — ${read.length}`;
        sec.style.cssText = 'font-size:11px; font-weight:600; color:#888; margin:12px 0 6px; padding:0 2px;';
        scroller.appendChild(sec);
      }

      const card = document.createElement('div');
      card.style.cssText = `
        background:${dark ? '#151c25' : '#ffffff'};
        border:1px solid ${colors.grid};
        border-radius:10px; margin-bottom:${isCompact ? '6px' : '10px'};
        overflow:hidden; opacity:${item.read ? '0.6' : '1'};
        display:flex; align-items:stretch;
      `;

      // Color bar (read state indicator)
      const bar = document.createElement('div');
      bar.style.cssText = `
        width:4px; flex-shrink:0;
        background:${item.read ? colors.grid : colors.accent};
      `;

      // Cover image (comfortable + present)
      if (!isCompact && item.coverImage) {
        const imgWrap = document.createElement('div');
        imgWrap.style.cssText = 'width:90px; flex-shrink:0; background:#1e2630;';
        const img = document.createElement('img');
        img.src = ctx.image(item.coverImage);
        img.alt = item.title;
        img.style.cssText = 'width:100%; height:100%; object-fit:cover; display:block;';
        img.onerror = () => { imgWrap.style.display = 'none'; };
        imgWrap.appendChild(img);
        card.append(bar, imgWrap);
      } else {
        card.appendChild(bar);
      }

      const inner = document.createElement('div');
      inner.style.cssText = `
        flex:1; padding:${isCompact ? '8px 10px' : '10px 12px'};
        display:flex; flex-direction:column; gap:4px; min-width:0;
      `;

      const titleLink = document.createElement('a');
      titleLink.href = item.url;
      titleLink.target = '_blank';
      titleLink.rel = 'noopener';
      titleLink.textContent = item.title;
      titleLink.style.cssText = `
        font-size:${isCompact ? '13px' : '14px'}; font-weight:600;
        color:${item.read ? '#888' : colors.text};
        text-decoration:${item.read ? 'line-through' : 'none'};
        white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
      `;

      const meta = document.createElement('div');
      meta.style.cssText = 'display:flex; align-items:center; gap:6px; flex-wrap:wrap;';

      const author = document.createElement('span');
      author.textContent = item.author || item.handle;
      author.style.cssText = 'font-size:11px; color:#aaa;';

      const tagsWrap = document.createElement('span');
      tagsWrap.style.cssText = 'display:flex; gap:4px; flex-wrap:wrap;';
      (item.tags || []).slice(0, 3).forEach(t => {
        const chip = document.createElement('span');
        chip.textContent = '#' + t;
        chip.style.cssText = `
          font-size:10px; padding:1px 5px; border-radius:3px;
          background:${dark ? '#1e2a3a' : '#e8f0fe'};
          color:${colors.accent};
        `;
        tagsWrap.appendChild(chip);
      });

      const metaRight = document.createElement('span');
      const parts = [];
      if (item.readingTime) parts.push(`⏱ ${item.readingTime}m`);
      if (item.reactions) parts.push(`❤️ ${item.reactions}`);
      metaRight.textContent = parts.join('  ');
      metaRight.style.cssText = 'font-size:10px; color:#aaa; margin-left:auto;';

      meta.append(author, tagsWrap, metaRight);
      inner.append(titleLink, meta);

      // Actions
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex; gap:6px; margin-top:2px;';

      const readToggle = document.createElement('button');
      readToggle.textContent = item.read ? '↩ Unread' : '✓ Mark read';
      readToggle.style.cssText = `
        border:1px solid ${colors.grid}; background:transparent;
        color:${item.read ? colors.accent : '#10b981'};
        cursor:pointer; font-size:10px; padding:2px 7px; border-radius:4px;
      `;
      readToggle.addEventListener('click', () => toggleRead(item.key));

      const removeBtn = document.createElement('button');
      removeBtn.textContent = '× Remove';
      removeBtn.style.cssText = `
        border:1px solid ${colors.grid}; background:transparent; color:#888;
        cursor:pointer; font-size:10px; padding:2px 7px; border-radius:4px;
      `;
      removeBtn.addEventListener('click', () => removeArticle(item.key));

      actions.append(readToggle, removeBtn);
      inner.appendChild(actions);
      card.appendChild(inner);
      scroller.appendChild(card);
    });
  }

  // ── Feed loader ───────────────────────────────────────────────────────────
  let currentPosts = [];

  async function loadFeed() {
    scroller.innerHTML = `<div style="text-align:center;padding:40px;color:#888;">Loading articles…</div>`;
    chartStrip.style.display = 'none';

    try {
      const opts = { provider: 'devto', limit: 30 };

      // Top-of-week only on unfiltered feed
      if (activeTag) {
        opts.query = activeTag;
      } else if (feedMode === 'top') {
        // Use http to get top=7 since feed() doesn't support it
        const resp = await ctx.data.http({
          url: 'https://dev.to/api/articles?per_page=30&top=7',
          cacheSeconds: 120,
        });
        if (resp.status !== 200) {
          scroller.innerHTML = `<div style="text-align:center;padding:40px;color:#e74c3c;">
            ⚠️ DEV API error ${resp.status}: ${resp.text?.slice(0, 80) || 'Unknown error'}</div>`;
          chartStrip.style.display = 'none';
          return;
        }
        currentPosts = (resp.data || []).map(a => ({
          id: a.id, url: a.url, author: a.user?.name || a.user?.username || 'Unknown',
          handle: a.user?.username,
          text: [a.title, a.description, ...(a.tag_list || []).map(t => '#' + t)].join('\n\n'),
          createdAt: Math.floor(new Date(a.published_at).getTime() / 1000),
          metrics: { likes: a.positive_reactions_count || 0, replies: a.comments_count || 0 },
          stats: { reading_minutes: a.reading_time_minutes || 0 },
          media: a.cover_image ? [a.cover_image] : [],
        }));
        await renderFeed(currentPosts);
        return;
      }

      const posts = await ctx.data.feed(opts);
      currentPosts = posts;
      await renderFeed(posts);

    } catch (err) {
      scroller.innerHTML = `<div style="text-align:center;padding:40px;color:#e74c3c;">
        ⚠️ Failed to load articles: ${err?.message || String(err)}</div>`;
      chartStrip.style.display = 'none';
    }
  }

  // ── Tab switcher ──────────────────────────────────────────────────────────
  function switchToFeed() {
    activeTab = 'feed';
    ctx.setState({ activeTab });
    tabFeed.style.background = colors.accent; tabFeed.style.color = '#fff'; tabFeed.style.fontWeight = '600';
    tabRL.style.background = 'transparent'; tabRL.style.color = colors.text; tabRL.style.fontWeight = '400';
    row2.style.display = 'flex';
    loadFeed();
  }

  function switchToRL() {
    activeTab = 'reading-list';
    ctx.setState({ activeTab });
    tabRL.style.background = colors.accent; tabRL.style.color = '#fff'; tabRL.style.fontWeight = '600';
    tabFeed.style.background = 'transparent'; tabFeed.style.color = colors.text; tabFeed.style.fontWeight = '400';
    row2.style.display = 'none';
    renderReadingList();
  }

  // ── Event wiring ──────────────────────────────────────────────────────────
  tabFeed.addEventListener('click', switchToFeed);
  tabRL.addEventListener('click', switchToRL);

  tagInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const val = tagInput.value.trim().replace(/^#/, '').toLowerCase();
      activeTag = val; inputValue = val;
      clearBtn.style.display = val ? 'block' : 'none';
      ctx.setState({ activeTag });
      loadFeed();
    }
  });

  clearBtn.addEventListener('click', () => {
    activeTag = ''; inputValue = ''; tagInput.value = '';
    clearBtn.style.display = 'none';
    ctx.setState({ activeTag });
    loadFeed();
  });

  btnLatest.addEventListener('click', () => {
    if (feedMode === 'latest') return;
    feedMode = 'latest';
    ctx.setState({ feedMode });
    btnLatest.style.background = colors.accent; btnLatest.style.color = '#fff';
    btnTop.style.background = 'transparent'; btnTop.style.color = colors.text;
    loadFeed();
  });

  btnTop.addEventListener('click', () => {
    if (feedMode === 'top') return;
    feedMode = 'top';
    ctx.setState({ feedMode });
    btnTop.style.background = colors.accent; btnTop.style.color = '#fff';
    btnLatest.style.background = 'transparent'; btnLatest.style.color = colors.text;
    loadFeed();
  });

  densityBtn.addEventListener('click', () => {
    density = density === 'compact' ? 'comfortable' : 'compact';
    ctx.setState({ density });
    densityBtn.textContent = density === 'compact' ? '⊟ Comfortable' : '⊞ Compact';
    if (activeTab === 'feed') renderFeed(currentPosts);
    else renderReadingList();
  });

  refreshBtn.addEventListener('click', () => {
    if (activeTab === 'feed') loadFeed();
    else renderReadingList();
  });

  // ── Initial render ────────────────────────────────────────────────────────
  await updateBadge();
  if (activeTab === 'reading-list') {
    switchToRL();
  } else {
    switchToFeed();
  }
}
