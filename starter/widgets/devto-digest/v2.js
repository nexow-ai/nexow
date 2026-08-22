export async function render(ctx) {
  const c = ctx.theme.colors;
  const dark = ctx.theme.dark;

  // ── Restore persisted state ──────────────────────────────────────────────
  const saved = ctx.state;
  let activeTag   = saved.tag   || '';
  let activeMode  = saved.mode  || 'latest'; // 'latest' | 'top'

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${c.background}; color:${c.text}; font-family:system-ui,sans-serif;
    box-sizing:border-box;
  `;

  // ── Header ───────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `
    padding:12px 14px 10px; border-bottom:1px solid ${dark?'#2a2a2a':'#e5e7eb'};
    flex-shrink:0;
  `;

  // Row 1: title + refresh
  const titleRow = document.createElement('div');
  titleRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:10px;';

  const logo = document.createElement('span');
  logo.textContent = '⬛ DEV';
  logo.style.cssText = `font-weight:800;font-size:15px;letter-spacing:-.3px;color:${c.text};`;

  const titleLabel = document.createElement('span');
  titleLabel.textContent = 'Community Digest';
  titleLabel.style.cssText = `font-size:14px;color:${dark?'#888':'#666'};font-weight:500;`;

  const spacer = document.createElement('span');
  spacer.style.flex = '1';

  const refreshBtn = document.createElement('button');
  refreshBtn.textContent = '↺';
  refreshBtn.title = 'Refresh';
  refreshBtn.style.cssText = `
    background:none;border:none;cursor:pointer;font-size:16px;
    color:${dark?'#888':'#666'};padding:2px 6px;border-radius:6px;
    transition:color .15s;
  `;
  refreshBtn.onmouseenter = () => refreshBtn.style.color = c.accent;
  refreshBtn.onmouseleave = () => refreshBtn.style.color = dark?'#888':'#666';

  titleRow.append(logo, titleLabel, spacer, refreshBtn);

  // Row 2: mode toggle + tag input
  const controlRow = document.createElement('div');
  controlRow.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';

  // Mode toggle
  const modeWrap = document.createElement('div');
  modeWrap.style.cssText = `
    display:flex;border-radius:8px;overflow:hidden;
    border:1px solid ${dark?'#333':'#d1d5db'};flex-shrink:0;
  `;

  function makeMode(label, value) {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.dataset.mode = value;
    btn.style.cssText = `
      border:none;cursor:pointer;font-size:12px;font-weight:600;
      padding:5px 12px;transition:background .15s,color .15s;
    `;
    return btn;
  }
  const latestBtn = makeMode('Latest', 'latest');
  const topBtn    = makeMode('Top of Week', 'top');
  modeWrap.append(latestBtn, topBtn);

  // Tag input
  const tagWrap = document.createElement('div');
  tagWrap.style.cssText = `
    display:flex;align-items:center;flex:1;min-width:140px;max-width:280px;
    border:1px solid ${dark?'#333':'#d1d5db'};border-radius:8px;overflow:hidden;
    background:${dark?'#111':'#f9fafb'};
  `;
  const tagIcon = document.createElement('span');
  tagIcon.textContent = '#';
  tagIcon.style.cssText = `padding:0 8px;color:${dark?'#666':'#9ca3af'};font-weight:700;font-size:13px;`;

  const tagInput = document.createElement('input');
  tagInput.type = 'text';
  tagInput.placeholder = 'tag (javascript, rust…)';
  tagInput.value = activeTag;
  tagInput.style.cssText = `
    border:none;outline:none;background:transparent;flex:1;
    font-size:13px;padding:5px 8px 5px 0;color:${c.text};
    min-width:0;
  `;

  const clearBtn = document.createElement('button');
  clearBtn.textContent = '×';
  clearBtn.style.cssText = `
    border:none;background:none;cursor:pointer;font-size:16px;
    color:${dark?'#555':'#9ca3af'};padding:0 8px;line-height:1;
    display:${activeTag?'block':'none'};
  `;

  tagWrap.append(tagIcon, tagInput, clearBtn);
  controlRow.append(modeWrap, tagWrap);
  header.append(titleRow, controlRow);

  // ── Scroll body ──────────────────────────────────────────────────────────
  const body = document.createElement('div');
  body.style.cssText = `flex:1;overflow-y:auto;padding:10px 14px 14px;`;

  ctx.mount.append(header, body);

  // ── Style helpers ────────────────────────────────────────────────────────
  function applyModeStyles() {
    [latestBtn, topBtn].forEach(b => {
      const active = b.dataset.mode === activeMode;
      b.style.background = active ? c.accent : 'transparent';
      b.style.color = active ? '#fff' : (dark?'#aaa':'#555');
    });
  }
  applyModeStyles();

  // ── Render articles ──────────────────────────────────────────────────────
  function timeAgo(isoStr) {
    const secs = Math.floor((Date.now() - new Date(isoStr)) / 1000);
    if (secs < 60)   return 'just now';
    if (secs < 3600) return Math.floor(secs/60) + 'm ago';
    if (secs < 86400) return Math.floor(secs/3600) + 'h ago';
    return Math.floor(secs/86400) + 'd ago';
  }

  function renderArticles(articles) {
    body.innerHTML = '';
    if (!articles.length) {
      const msg = document.createElement('div');
      msg.style.cssText = `text-align:center;padding:40px 20px;color:${dark?'#555':'#9ca3af'};font-size:14px;`;
      msg.textContent = activeTag
        ? `No articles found for tag "${activeTag}".`
        : 'No articles found.';
      body.appendChild(msg);
      return;
    }

    articles.forEach(a => {
      const card = document.createElement('a');
      card.href = a.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.style.cssText = `
        display:block;text-decoration:none;color:inherit;
        border-radius:10px;border:1px solid ${dark?'#1f1f1f':'#e5e7eb'};
        background:${dark?'#0f0f0f':'#fff'};
        margin-bottom:10px;overflow:hidden;
        transition:border-color .15s,box-shadow .15s;
        cursor:pointer;
      `;
      card.onmouseenter = () => {
        card.style.borderColor = c.accent;
        card.style.boxShadow = `0 2px 12px ${c.accent}22`;
      };
      card.onmouseleave = () => {
        card.style.borderColor = dark?'#1f1f1f':'#e5e7eb';
        card.style.boxShadow = 'none';
      };

      // Cover image
      const coverImg = a.media && a.media[0];
      if (coverImg) {
        const img = document.createElement('img');
        img.src = ctx.image(coverImg);
        img.style.cssText = 'width:100%;height:120px;object-fit:cover;display:block;';
        img.onerror = () => img.remove();
        card.appendChild(img);
      }

      const inner = document.createElement('div');
      inner.style.cssText = 'padding:12px 14px;';

      // Author row
      const authorRow = document.createElement('div');
      authorRow.style.cssText = `display:flex;align-items:center;gap:6px;margin-bottom:6px;`;

      // Avatar from text.split - we'll use a letter avatar
      const avatarEl = document.createElement('div');
      const initials = (a.author || '?')[0].toUpperCase();
      avatarEl.textContent = initials;
      avatarEl.style.cssText = `
        width:22px;height:22px;border-radius:50%;background:${c.accent};
        color:#fff;font-size:11px;font-weight:700;
        display:flex;align-items:center;justify-content:center;flex-shrink:0;
      `;

      const authorName = document.createElement('span');
      authorName.textContent = a.author || a.handle || 'unknown';
      authorName.style.cssText = `font-size:12px;font-weight:600;color:${dark?'#ccc':'#374151'};`;

      const dot = document.createElement('span');
      dot.textContent = '·';
      dot.style.cssText = `color:${dark?'#444':'#d1d5db'};font-size:12px;`;

      const timeEl = document.createElement('span');
      timeEl.textContent = timeAgo(a.createdAt ? new Date(a.createdAt * 1000).toISOString() : '');
      timeEl.style.cssText = `font-size:12px;color:${dark?'#555':'#9ca3af'};`;

      authorRow.append(avatarEl, authorName, dot, timeEl);

      // Title
      // Extract title from text (text = title\n\ndescription\n\n#tags)
      const parts = (a.text || '').split('\n\n');
      const title = parts[0] || a.author || 'Untitled';

      const titleEl = document.createElement('div');
      titleEl.textContent = title;
      titleEl.style.cssText = `
        font-size:14px;font-weight:700;line-height:1.4;
        margin-bottom:8px;color:${c.text};
      `;

      // Tags
      const tagsLine = parts.find(p => p.startsWith('#')) || '';
      const tags = tagsLine.split(' ').filter(t => t.startsWith('#')).slice(0,5);

      const tagsRow = document.createElement('div');
      tagsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;';
      tags.forEach(t => {
        const chip = document.createElement('span');
        chip.textContent = t;
        chip.style.cssText = `
          font-size:11px;padding:2px 7px;border-radius:4px;
          background:${dark?'#1a1a2e':'#eff6ff'};
          color:${dark?'#818cf8':'#3b82f6'};font-weight:500;cursor:pointer;
        `;
        chip.onclick = (e) => {
          e.preventDefault(); e.stopPropagation();
          const tagName = t.replace('#','');
          tagInput.value = tagName;
          activeTag = tagName;
          clearBtn.style.display = 'block';
          ctx.setState({ tag: activeTag, mode: activeMode });
          loadArticles();
        };
        tagsRow.appendChild(chip);
      });

      // Stats row
      const statsRow = document.createElement('div');
      statsRow.style.cssText = `display:flex;align-items:center;gap:12px;`;

      // Reading time from metrics or parsed
      const readTime = a.stats && a.stats.reading_time_minutes
        ? a.stats.reading_time_minutes
        : null;

      if (readTime) {
        const rt = document.createElement('span');
        rt.textContent = `⏱ ${readTime} min read`;
        rt.style.cssText = `font-size:12px;color:${dark?'#555':'#9ca3af'};`;
        statsRow.appendChild(rt);
      }

      const reactions = document.createElement('span');
      reactions.textContent = `❤️ ${(a.metrics && a.metrics.likes) || 0}`;
      reactions.style.cssText = `font-size:12px;color:${dark?'#777':'#6b7280'};`;

      const comments = document.createElement('span');
      comments.textContent = `💬 ${(a.metrics && a.metrics.replies) || 0}`;
      comments.style.cssText = `font-size:12px;color:${dark?'#777':'#6b7280'};`;

      statsRow.append(reactions, comments);

      inner.append(authorRow, titleEl, tagsRow, statsRow);
      card.appendChild(inner);
      body.appendChild(card);
    });
  }

  function showLoading() {
    body.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;';
    for (let i = 0; i < 6; i++) {
      const sk = document.createElement('div');
      sk.style.cssText = `
        border-radius:10px;height:90px;
        background:${dark?'#1a1a1a':'#f3f4f6'};
        animation:pulse 1.4s ease-in-out infinite;
      `;
      wrap.appendChild(sk);
    }
    if (!document.getElementById('devto-pulse')) {
      const style = document.createElement('style');
      style.id = 'devto-pulse';
      style.textContent = `@keyframes pulse{0%,100%{opacity:1}50%{opacity:.4}}`;
      document.head.appendChild(style);
    }
    body.appendChild(wrap);
  }

  function showError(msg) {
    body.innerHTML = '';
    const el = document.createElement('div');
    el.style.cssText = `text-align:center;padding:40px 20px;color:${dark?'#ef4444':'#dc2626'};font-size:13px;`;
    el.textContent = `⚠️ ${msg}`;
    body.appendChild(el);
  }

  // ── Fetch using ctx.data.http directly for top-of-week support ───────────
  async function loadArticles() {
    showLoading();
    try {
      let url;
      const limit = 30;
      const tag = activeTag.trim().toLowerCase().replace(/^#/, '');

      if (activeMode === 'top') {
        url = `https://dev.to/api/articles?per_page=${limit}&top=7${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`;
      } else {
        url = `https://dev.to/api/articles?per_page=${limit}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`;
      }

      const resp = await ctx.data.http({ url, cacheSeconds: 120 });
      if (resp.status !== 200) {
        showError(`API error ${resp.status}`);
        return;
      }

      const raw = resp.data;
      if (!Array.isArray(raw)) { showError('Unexpected response'); return; }

      // Map raw API articles to a normalised shape
      const articles = raw.map(a => ({
        url: a.url,
        author: a.user?.name || a.user?.username || 'unknown',
        handle: a.user?.username,
        createdAt: a.published_at,
        text: [
          a.title || '',
          a.description || '',
          (a.tag_list || []).map(t => '#' + t).join(' ')
        ].join('\n\n'),
        media: a.cover_image ? [a.cover_image] : (a.social_image ? [a.social_image] : []),
        metrics: {
          likes:   a.public_reactions_count || 0,
          replies: a.comments_count || 0,
        },
        stats: {
          reading_time_minutes: a.reading_time_minutes || null,
        }
      }));

      renderArticles(articles);
    } catch (e) {
      showError(e.message || 'Failed to load articles');
    }
  }

  // ── Event wiring ─────────────────────────────────────────────────────────
  latestBtn.onclick = () => {
    if (activeMode === 'latest') return;
    activeMode = 'latest';
    applyModeStyles();
    ctx.setState({ tag: activeTag, mode: activeMode });
    loadArticles();
  };
  topBtn.onclick = () => {
    if (activeMode === 'top') return;
    activeMode = 'top';
    applyModeStyles();
    ctx.setState({ tag: activeTag, mode: activeMode });
    loadArticles();
  };

  refreshBtn.onclick = () => loadArticles();

  // Tag input — search on Enter
  tagInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      activeTag = tagInput.value.trim().replace(/^#/, '');
      clearBtn.style.display = activeTag ? 'block' : 'none';
      ctx.setState({ tag: activeTag, mode: activeMode });
      loadArticles();
    }
  });
  tagInput.addEventListener('input', () => {
    clearBtn.style.display = tagInput.value ? 'block' : 'none';
  });
  clearBtn.onclick = () => {
    tagInput.value = '';
    activeTag = '';
    clearBtn.style.display = 'none';
    ctx.setState({ tag: activeTag, mode: activeMode });
    loadArticles();
  };

  // ── Initial load ─────────────────────────────────────────────────────────
  loadArticles();
}
