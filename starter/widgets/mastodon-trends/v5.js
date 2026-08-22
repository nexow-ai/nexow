export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  /* ── persisted state ── */
  let instance = ctx.state.instance || 'mastodon.social';
  let activeTab = ctx.state.tab || 'posts';
  let tagDrill = null; // { name } when drilling into a tag

  /* ── HTML → plain text (safe, no DOM injection) ── */
  function htmlToText(html) {
    if (!html) return '';
    // Replace block-level tags with newlines
    let t = html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<p[^>]*>/gi, '')
      .replace(/<\/li>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<[^>]+>/g, '');   // strip remaining tags
    // Decode common HTML entities
    t = t
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&[a-z]+;/gi, ' ');
    // Collapse excessive whitespace / blank lines
    return t.replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ── relative time ── */
  function relTime(iso) {
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return `${Math.round(diff)}s`;
    if (diff < 3600) return `${Math.round(diff / 60)}m`;
    if (diff < 86400) return `${Math.round(diff / 3600)}h`;
    return `${Math.round(diff / 86400)}d`;
  }

  /* ── number formatting ── */
  function fmt(n) {
    if (n == null) return '0';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(n);
  }

  /* ── root mount ── */
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  /* ═══════════════════════ HEADER ═══════════════════════ */
  const header = document.createElement('div');
  header.style.cssText = `display:flex;align-items:center;gap:8px;padding:10px 12px 0;flex-shrink:0;flex-wrap:wrap;`;

  const title = document.createElement('span');
  title.textContent = '🐘 Trending';
  title.style.cssText = `font-weight:700;font-size:15px;flex:1;white-space:nowrap;`;

  /* instance badge / editor */
  const badgeWrap = document.createElement('div');
  badgeWrap.style.cssText = `display:flex;align-items:center;gap:4px;flex-shrink:0;`;

  const badge = document.createElement('button');
  badge.style.cssText = `background:${dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)'};border:none;border-radius:20px;padding:3px 10px;font-size:11px;color:${colors.text};cursor:pointer;font-family:inherit;`;
  badge.title = 'Click to change instance';

  const instanceEditor = document.createElement('div');
  instanceEditor.style.cssText = `display:none;align-items:center;gap:4px;`;
  const instanceInput = document.createElement('input');
  instanceInput.style.cssText = `background:${dark?'rgba(255,255,255,.1)':'rgba(0,0,0,.07)'};border:1px solid ${colors.grid};border-radius:6px;padding:3px 8px;font-size:12px;color:${colors.text};width:140px;font-family:inherit;outline:none;`;
  instanceInput.placeholder = 'e.g. fosstodon.org';
  const goBtn = document.createElement('button');
  goBtn.textContent = 'Go';
  goBtn.style.cssText = `background:${colors.accent};color:#fff;border:none;border-radius:6px;padding:3px 9px;font-size:12px;cursor:pointer;font-family:inherit;`;

  instanceEditor.append(instanceInput, goBtn);
  badgeWrap.append(badge, instanceEditor);
  header.append(title, badgeWrap);

  function setBadge() {
    badge.textContent = `@ ${instance}`;
    badge.style.display = '';
    instanceEditor.style.display = 'none';
  }
  setBadge();

  badge.addEventListener('click', () => {
    badge.style.display = 'none';
    instanceEditor.style.display = 'flex';
    instanceInput.value = instance;
    instanceInput.focus();
    instanceInput.select();
  });

  function applyInstance() {
    const v = instanceInput.value.trim().replace(/^https?:\/\//i, '').replace(/\/.*/, '');
    if (!v) return;
    instance = v;
    tagDrill = null;
    ctx.setState({ instance, tab: activeTab });
    setBadge();
    loadView();
  }

  goBtn.addEventListener('click', applyInstance);
  instanceInput.addEventListener('keydown', e => { if (e.key === 'Enter') applyInstance(); if (e.key === 'Escape') setBadge(); });

  /* ═══════════════════════ TABS ═══════════════════════ */
  const tabBar = document.createElement('div');
  tabBar.style.cssText = `display:flex;gap:4px;padding:8px 12px 4px;flex-shrink:0;border-bottom:1px solid ${colors.grid};`;

  const tabs = [
    { id: 'posts', label: '🔥 Posts' },
    { id: 'tags',  label: '# Tags' },
    { id: 'links', label: '🔗 Links' },
  ];

  const tabBtns = {};
  tabs.forEach(({ id, label }) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.dataset.id = id;
    btn.style.cssText = `border:none;border-radius:6px;padding:5px 12px;font-size:12px;cursor:pointer;font-family:inherit;font-weight:600;transition:background .15s;`;
    btn.addEventListener('click', () => {
      if (tagDrill && id === 'tags') { tagDrill = null; }
      setTab(id);
    });
    tabBar.appendChild(btn);
    tabBtns[id] = btn;
  });

  function setTab(id) {
    activeTab = id;
    ctx.setState({ instance, tab: id });
    Object.entries(tabBtns).forEach(([tid, b]) => {
      const active = tid === id;
      b.style.background = active ? colors.accent : (dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.05)');
      b.style.color = active ? '#fff' : colors.text;
    });
    loadView();
  }

  /* ═══════════════════════ CONTENT ═══════════════════════ */
  const content = document.createElement('div');
  content.style.cssText = `flex:1;overflow-y:auto;padding:10px 12px 12px;display:flex;flex-direction:column;gap:10px;`;

  ctx.mount.append(header, tabBar, content);

  /* ── loading / error helpers ── */
  function showLoading() {
    content.innerHTML = `<div style="color:${colors.text};opacity:.5;text-align:center;padding:32px 0;font-size:13px;">Loading from ${instance}…</div>`;
  }

  function showError(msg, isAuthError) {
    content.innerHTML = '';
    const box = document.createElement('div');
    box.style.cssText = `background:${dark?'rgba(255,80,80,.12)':'rgba(200,0,0,.07)'};border:1px solid ${dark?'rgba(255,80,80,.3)':'rgba(200,0,0,.18)'};border-radius:10px;padding:18px 16px;text-align:center;`;
    box.innerHTML = isAuthError
      ? `<div style="font-size:22px;margin-bottom:8px">🔒</div>
         <div style="font-weight:700;font-size:14px;margin-bottom:6px">Instance requires authentication</div>
         <div style="font-size:12px;opacity:.75;line-height:1.5"><b>${instance}</b> does not allow unauthenticated access to trends.<br>Try a different instance — <em>mastodon.social</em> always works.</div>`
      : `<div style="font-size:22px;margin-bottom:8px">⚠️</div>
         <div style="font-weight:700;font-size:14px;margin-bottom:6px">Could not load trends</div>
         <div style="font-size:12px;opacity:.75;">${msg}</div>`;
    content.appendChild(box);
  }

  /* ── HTTP helper ── */
  async function apiFetch(path) {
    const url = `https://${instance}${path}`;
    const res = await ctx.data.http({ url, cacheSeconds: 60 });
    if (res.status === 401 || res.status === 403 || res.status === 422) {
      throw { authError: true, status: res.status };
    }
    if (res.status !== 200) {
      throw { authError: false, status: res.status, msg: res.text?.slice(0, 200) || `HTTP ${res.status}` };
    }
    return res.data;
  }

  /* ═══════════════════════ POSTS VIEW ═══════════════════════ */
  function renderPosts(posts) {
    content.innerHTML = '';
    if (!posts || posts.length === 0) {
      content.innerHTML = `<div style="text-align:center;opacity:.5;padding:32px 0;font-size:13px;">No trending posts found on ${instance}</div>`;
      return;
    }
    posts.forEach(post => {
      const card = document.createElement('a');
      card.href = post.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.style.cssText = `display:block;text-decoration:none;color:inherit;background:${dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)'};border:1px solid ${colors.grid};border-radius:10px;padding:11px 13px;cursor:pointer;transition:background .15s;`;
      card.addEventListener('mouseenter', () => card.style.background = dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)');
      card.addEventListener('mouseleave', () => card.style.background = dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)');

      const acct = post.account || {};
      const avatarUrl = acct.avatar_static || acct.avatar || '';
      const displayName = acct.display_name || acct.username || 'Unknown';
      const handle = acct.acct ? `@${acct.acct}` : '';
      const rawContent = post.content || '';
      const plainText = htmlToText(rawContent);
      const LIMIT = 280;
      const isLong = plainText.length > LIMIT;
      const preview = isLong ? plainText.slice(0, LIMIT).trimEnd() + '…' : plainText;

      const topRow = document.createElement('div');
      topRow.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:8px;`;

      const av = document.createElement('img');
      av.src = ctx.image(avatarUrl);
      av.style.cssText = `width:34px;height:34px;border-radius:50%;object-fit:cover;flex-shrink:0;background:${colors.grid};`;
      av.onerror = () => { av.style.display='none'; };

      const meta = document.createElement('div');
      meta.style.cssText = `flex:1;min-width:0;`;
      meta.innerHTML = `<div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(displayName)}</div>
                        <div style="font-size:11px;opacity:.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(handle)}</div>`;

      const ts = document.createElement('div');
      ts.textContent = relTime(post.created_at);
      ts.style.cssText = `font-size:11px;opacity:.45;flex-shrink:0;`;

      topRow.append(av, meta, ts);

      const body = document.createElement('div');
      body.style.cssText = `font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word;margin-bottom:8px;`;
      body.textContent = preview;

      card.append(topRow, body);

      if (isLong) {
        const moreBtn = document.createElement('button');
        moreBtn.textContent = 'Show more';
        moreBtn.style.cssText = `background:none;border:none;color:${colors.accent};font-size:12px;cursor:pointer;padding:0;font-family:inherit;margin-bottom:6px;`;
        let expanded = false;
        moreBtn.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation();
          expanded = !expanded;
          body.textContent = expanded ? plainText : preview;
          moreBtn.textContent = expanded ? 'Show less' : 'Show more';
        });
        card.appendChild(moreBtn);
      }

      // Media
      const media = post.media_attachments || [];
      if (media.length > 0 && media[0].preview_url) {
        const img = document.createElement('img');
        img.src = ctx.image(media[0].preview_url);
        img.style.cssText = `width:100%;max-height:180px;object-fit:cover;border-radius:7px;margin-bottom:8px;display:block;`;
        img.onerror = () => { img.style.display='none'; };
        card.appendChild(img);
      }

      // Metrics
      const metrics = document.createElement('div');
      metrics.style.cssText = `display:flex;gap:14px;font-size:12px;opacity:.6;`;
      metrics.innerHTML = `
        <span>🔁 ${fmt(post.reblogs_count)}</span>
        <span>⭐ ${fmt(post.favourites_count)}</span>
        <span>💬 ${fmt(post.replies_count)}</span>`;
      card.appendChild(metrics);

      content.appendChild(card);
    });
  }

  /* ═══════════════════════ TAGS VIEW ═══════════════════════ */
  function renderTags(tags) {
    content.innerHTML = '';
    if (!tags || tags.length === 0) {
      content.innerHTML = `<div style="text-align:center;opacity:.5;padding:32px 0;font-size:13px;">No trending tags found on ${instance}</div>`;
      return;
    }

    // Global peak for bar scaling
    const allUses = tags.flatMap(t => (t.history||[]).map(h => Number(h.uses)));
    const peak = Math.max(1, ...allUses);

    tags.forEach((tag, idx) => {
      const history = (tag.history || []).slice().reverse(); // oldest → newest
      const todayUses = Number(history[history.length - 1]?.uses || 0);
      const todayAccounts = Number(history[history.length - 1]?.accounts || 0);

      const row = document.createElement('div');
      row.style.cssText = `display:flex;align-items:center;gap:10px;background:${dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)'};border:1px solid ${colors.grid};border-radius:10px;padding:10px 13px;cursor:pointer;transition:background .15s;`;
      row.addEventListener('mouseenter', () => row.style.background = dark?'rgba(255,255,255,.09)':'rgba(0,0,0,.07)');
      row.addEventListener('mouseleave', () => row.style.background = dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)');
      row.addEventListener('click', () => {
        tagDrill = { name: tag.name };
        loadTagDrill(tag.name);
      });

      const rank = document.createElement('div');
      rank.textContent = `#${idx + 1}`;
      rank.style.cssText = `font-size:11px;opacity:.4;width:22px;text-align:right;flex-shrink:0;font-weight:700;`;

      const info = document.createElement('div');
      info.style.cssText = `flex:1;min-width:0;`;
      info.innerHTML = `<div style="font-weight:700;font-size:14px;">#${escHtml(tag.name)}</div>
                        <div style="font-size:11px;opacity:.55;margin-top:2px;">${fmt(todayUses)} uses · ${fmt(todayAccounts)} accounts today</div>`;

      // Mini bar chart (7 days)
      const bars = document.createElement('div');
      bars.style.cssText = `display:flex;align-items:flex-end;gap:2px;height:28px;flex-shrink:0;`;
      history.forEach(h => {
        const val = Number(h.uses);
        const pct = Math.max(2, Math.round((val / peak) * 100));
        const bar = document.createElement('div');
        bar.style.cssText = `width:7px;height:${pct}%;background:${colors.accent};border-radius:2px 2px 0 0;opacity:.8;`;
        bars.appendChild(bar);
      });

      row.append(rank, info, bars);
      content.appendChild(row);
    });
  }

  /* ═══════════════════════ TAG DRILL VIEW ═══════════════════════ */
  async function loadTagDrill(tagName) {
    content.innerHTML = '';

    // Back button header
    const backRow = document.createElement('div');
    backRow.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:4px;`;
    const backBtn = document.createElement('button');
    backBtn.textContent = '‹ Back to Tags';
    backBtn.style.cssText = `background:none;border:none;color:${colors.accent};font-size:13px;cursor:pointer;font-family:inherit;font-weight:600;padding:0;`;
    backBtn.addEventListener('click', () => { tagDrill = null; loadView(); });
    const drillTitle = document.createElement('span');
    drillTitle.textContent = `#${tagName}  ·  ${instance}`;
    drillTitle.style.cssText = `font-size:12px;opacity:.55;`;
    backRow.append(backBtn, drillTitle);
    content.appendChild(backRow);

    const spinner = document.createElement('div');
    spinner.style.cssText = `text-align:center;opacity:.5;padding:24px 0;font-size:13px;`;
    spinner.textContent = `Loading #${tagName} posts…`;
    content.appendChild(spinner);

    let posts;
    try {
      posts = await apiFetch(`/api/v1/timelines/tag/${encodeURIComponent(tagName)}?limit=40`);
    } catch(e) {
      spinner.remove();
      if (e.authError) {
        showAuthGateInContent(content);
      } else {
        const err = document.createElement('div');
        err.style.cssText = `font-size:13px;opacity:.6;text-align:center;padding:16px 0;`;
        err.textContent = `Could not load posts: ${e.msg || 'Unknown error'}`;
        content.appendChild(err);
      }
      return;
    }
    spinner.remove();

    if (!posts || posts.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `font-size:13px;opacity:.5;text-align:center;padding:24px 0;`;
      empty.textContent = `No recent posts found for #${tagName} on ${instance}`;
      content.appendChild(empty);
      return;
    }

    posts.forEach(post => {
      const card = document.createElement('a');
      card.href = post.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.style.cssText = `display:block;text-decoration:none;color:inherit;background:${dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)'};border:1px solid ${colors.grid};border-radius:10px;padding:11px 13px;cursor:pointer;transition:background .15s;`;
      card.addEventListener('mouseenter', () => card.style.background = dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)');
      card.addEventListener('mouseleave', () => card.style.background = dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)');

      const acct = post.account || {};
      const displayName = acct.display_name || acct.username || 'Unknown';
      const handle = acct.acct ? `@${acct.acct}` : '';
      const plainText = htmlToText(post.content || '');
      const LIMIT = 280;
      const isLong = plainText.length > LIMIT;
      const preview = isLong ? plainText.slice(0, LIMIT).trimEnd() + '…' : plainText;

      const topRow = document.createElement('div');
      topRow.style.cssText = `display:flex;align-items:center;gap:8px;margin-bottom:8px;`;
      const av = document.createElement('img');
      av.src = ctx.image(acct.avatar_static || acct.avatar || '');
      av.style.cssText = `width:32px;height:32px;border-radius:50%;object-fit:cover;flex-shrink:0;background:${colors.grid};`;
      av.onerror = () => { av.style.display='none'; };
      const meta = document.createElement('div');
      meta.style.cssText = `flex:1;min-width:0;`;
      meta.innerHTML = `<div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(displayName)}</div>
                        <div style="font-size:11px;opacity:.55;">${escHtml(handle)}</div>`;
      const ts = document.createElement('div');
      ts.textContent = relTime(post.created_at);
      ts.style.cssText = `font-size:11px;opacity:.45;flex-shrink:0;`;
      topRow.append(av, meta, ts);

      const body = document.createElement('div');
      body.style.cssText = `font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word;margin-bottom:6px;`;
      body.textContent = preview;
      card.append(topRow, body);

      if (isLong) {
        const moreBtn = document.createElement('button');
        moreBtn.textContent = 'Show more';
        moreBtn.style.cssText = `background:none;border:none;color:${colors.accent};font-size:12px;cursor:pointer;padding:0;font-family:inherit;margin-bottom:6px;`;
        let expanded = false;
        moreBtn.addEventListener('click', e => {
          e.preventDefault(); e.stopPropagation();
          expanded = !expanded;
          body.textContent = expanded ? plainText : preview;
          moreBtn.textContent = expanded ? 'Show less' : 'Show more';
        });
        card.appendChild(moreBtn);
      }

      const metrics = document.createElement('div');
      metrics.style.cssText = `display:flex;gap:14px;font-size:12px;opacity:.6;`;
      metrics.innerHTML = `<span>🔁 ${fmt(post.reblogs_count)}</span><span>⭐ ${fmt(post.favourites_count)}</span><span>💬 ${fmt(post.replies_count)}</span>`;
      card.appendChild(metrics);
      content.appendChild(card);
    });
  }

  /* ═══════════════════════ LINKS VIEW ═══════════════════════ */
  function renderLinks(links) {
    content.innerHTML = '';
    if (!links || links.length === 0) {
      content.innerHTML = `<div style="text-align:center;opacity:.5;padding:32px 0;font-size:13px;">No trending links found on ${instance}</div>`;
      return;
    }
    links.forEach(link => {
      const card = document.createElement('a');
      card.href = link.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.style.cssText = `display:flex;gap:11px;text-decoration:none;color:inherit;background:${dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)'};border:1px solid ${colors.grid};border-radius:10px;padding:11px 13px;cursor:pointer;transition:background .15s;align-items:flex-start;`;
      card.addEventListener('mouseenter', () => card.style.background = dark?'rgba(255,255,255,.08)':'rgba(0,0,0,.06)');
      card.addEventListener('mouseleave', () => card.style.background = dark?'rgba(255,255,255,.04)':'rgba(0,0,0,.03)');

      if (link.image) {
        const thumb = document.createElement('img');
        thumb.src = ctx.image(link.image);
        thumb.style.cssText = `width:72px;height:54px;object-fit:cover;border-radius:6px;flex-shrink:0;background:${colors.grid};`;
        thumb.onerror = () => { thumb.style.display='none'; };
        card.appendChild(thumb);
      }

      const body = document.createElement('div');
      body.style.cssText = `flex:1;min-width:0;`;

      const providerLine = `${link.provider_name || ''}${link.author_name ? ' · ' + link.author_name : ''}`;
      const shares = (link.history || [])[0];
      const shareCount = shares ? Number(shares.uses) : 0;

      body.innerHTML = `
        <div style="font-weight:700;font-size:13px;line-height:1.4;margin-bottom:4px;">${escHtml(link.title || link.url)}</div>
        ${link.description ? `<div style="font-size:12px;opacity:.65;line-height:1.45;margin-bottom:5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escHtml(link.description)}</div>` : ''}
        <div style="font-size:11px;opacity:.5;display:flex;gap:10px;flex-wrap:wrap;">
          ${providerLine ? `<span>${escHtml(providerLine)}</span>` : ''}
          ${shareCount ? `<span>🔁 ${fmt(shareCount)} shares</span>` : ''}
          ${link.published_at ? `<span>${relTime(link.published_at)}</span>` : ''}
        </div>`;

      card.appendChild(body);
      content.appendChild(card);
    });
  }

  /* ── auth-gate inline ── */
  function showAuthGateInContent(container) {
    const box = document.createElement('div');
    box.style.cssText = `background:${dark?'rgba(255,80,80,.12)':'rgba(200,0,0,.07)'};border:1px solid ${dark?'rgba(255,80,80,.3)':'rgba(200,0,0,.18)'};border-radius:10px;padding:18px 16px;text-align:center;`;
    box.innerHTML = `<div style="font-size:22px;margin-bottom:8px">🔒</div>
                     <div style="font-weight:700;font-size:14px;margin-bottom:6px">Instance requires authentication</div>
                     <div style="font-size:12px;opacity:.75;line-height:1.5"><b>${instance}</b> does not allow unauthenticated access.<br>Try switching to <em>mastodon.social</em> — it always works.</div>`;
    container.appendChild(box);
  }

  /* ═══════════════════════ LOAD VIEW ═══════════════════════ */
  async function loadView() {
    // If tag drill is active, go straight to drill
    if (tagDrill) {
      await loadTagDrill(tagDrill.name);
      return;
    }

    showLoading();

    try {
      if (activeTab === 'posts') {
        const data = await apiFetch('/api/v1/trends/statuses?limit=40');
        renderPosts(data);
      } else if (activeTab === 'tags') {
        const data = await apiFetch('/api/v1/trends/tags?limit=20');
        renderTags(data);
      } else if (activeTab === 'links') {
        const data = await apiFetch('/api/v1/trends/links?limit=20');
        renderLinks(data);
      }
    } catch (e) {
      if (e.authError) {
        showError('', true);
      } else {
        showError(e.msg || String(e), false);
      }
    }
  }

  /* ── safe HTML escape ── */
  function escHtml(s) {
    return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  /* ── init ── */
  setTab(activeTab);
}
