export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const INSTANCES = [
    'lemmy.world',
    'lemmy.ml',
    'programming.dev',
    'sh.itjust.works',
  ];

  const SORTS = [
    { label: 'Hot', value: 'Hot' },
    { label: 'Active', value: 'Active' },
    { label: 'New', value: 'New' },
    { label: 'Top Day', value: 'TopDay' },
    { label: 'Top Week', value: 'TopWeek' },
  ];

  // Restore state
  let currentInstance = ctx.state.instance || 'lemmy.world';
  let currentSort = ctx.state.sort || 'Hot';
  let currentCommunity = ctx.state.community || '';
  let expandedIds = new Set();
  let posts = [];
  let status = 'loading'; // 'loading' | 'ok' | 'empty' | 'error'
  let errorMsg = '';
  let communitySearchTerm = ctx.state.community || '';
  let communitySearchResults = [];
  let searchDebounce = null;
  let refreshTimer = null;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `display:flex;flex-direction:column;height:100%;overflow:hidden;background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;font-size:13px;`;

  // ── Header ───────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `flex-shrink:0;padding:8px 10px 6px;border-bottom:1px solid ${colors.grid};`;

  // Instance row
  const instanceRow = document.createElement('div');
  instanceRow.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;align-items:center;`;
  const instanceLabel = document.createElement('span');
  instanceLabel.textContent = 'Instance:';
  instanceLabel.style.cssText = `color:${colors.text}99;font-size:11px;margin-right:2px;`;
  instanceRow.appendChild(instanceLabel);

  const instanceBtns = {};
  INSTANCES.forEach(inst => {
    const b = document.createElement('button');
    b.textContent = inst;
    b.style.cssText = btnStyle(inst === currentInstance);
    b.onclick = () => {
      if (inst === currentInstance) return;
      currentInstance = inst;
      // Reset community when switching instance
      currentCommunity = '';
      communitySearchTerm = '';
      communityInput.value = '';
      communitySearchResults = [];
      communityDropdown.style.display = 'none';
      ctx.setState({ instance: inst, community: '' });
      refreshInstanceBtns();
      load();
    };
    instanceBtns[inst] = b;
    instanceRow.appendChild(b);
  });

  function refreshInstanceBtns() {
    INSTANCES.forEach(inst => {
      instanceBtns[inst].style.cssText = btnStyle(inst === currentInstance);
    });
  }

  // Sort row
  const sortRow = document.createElement('div');
  sortRow.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px;align-items:center;`;
  const sortLabel = document.createElement('span');
  sortLabel.textContent = 'Sort:';
  sortLabel.style.cssText = `color:${colors.text}99;font-size:11px;margin-right:2px;`;
  sortRow.appendChild(sortLabel);

  const sortBtns = {};
  SORTS.forEach(({ label, value }) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = btnStyle(value === currentSort);
    b.onclick = () => {
      if (value === currentSort) return;
      currentSort = value;
      ctx.setState({ sort: value });
      refreshSortBtns();
      load();
    };
    sortBtns[value] = b;
    sortRow.appendChild(b);
  });

  function refreshSortBtns() {
    SORTS.forEach(({ value }) => {
      sortBtns[value].style.cssText = btnStyle(value === currentSort);
    });
  }

  // Community search row
  const communityRow = document.createElement('div');
  communityRow.style.cssText = `position:relative;`;

  const communityInput = document.createElement('input');
  communityInput.type = 'text';
  communityInput.placeholder = 'Filter by community… (leave blank for all)';
  communityInput.value = communitySearchTerm;
  communityInput.style.cssText = `width:100%;box-sizing:border-box;padding:5px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${dark ? '#ffffff18' : '#00000010'};color:${colors.text};font-size:12px;outline:none;`;

  const communityDropdown = document.createElement('div');
  communityDropdown.style.cssText = `display:none;position:absolute;top:100%;left:0;right:0;z-index:99;background:${dark ? '#1e1e2e' : '#fff'};border:1px solid ${colors.grid};border-radius:6px;box-shadow:0 4px 16px #0004;max-height:180px;overflow-y:auto;margin-top:2px;`;

  communityInput.oninput = () => {
    const q = communityInput.value.trim();
    communitySearchTerm = q;
    if (!q) {
      clearTimeout(searchDebounce);
      communityDropdown.style.display = 'none';
      communitySearchResults = [];
      if (currentCommunity) {
        currentCommunity = '';
        ctx.setState({ community: '' });
        load();
      }
      return;
    }
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => searchCommunities(q), 350);
  };

  communityInput.onblur = () => {
    setTimeout(() => { communityDropdown.style.display = 'none'; }, 180);
  };
  communityInput.onfocus = () => {
    if (communitySearchResults.length > 0) communityDropdown.style.display = 'block';
  };

  communityRow.appendChild(communityInput);
  communityRow.appendChild(communityDropdown);

  header.appendChild(instanceRow);
  header.appendChild(sortRow);
  header.appendChild(communityRow);
  ctx.mount.appendChild(header);

  // ── Post list ────────────────────────────────────────────────────────────
  const listEl = document.createElement('div');
  listEl.style.cssText = `flex:1;overflow-y:auto;padding:6px 8px;`;
  ctx.mount.appendChild(listEl);

  // ── Helpers ──────────────────────────────────────────────────────────────
  function btnStyle(active) {
    return `padding:3px 8px;border-radius:12px;border:1px solid ${active ? colors.accent : colors.grid};background:${active ? colors.accent : 'transparent'};color:${active ? '#fff' : colors.text};font-size:11px;cursor:pointer;white-space:nowrap;transition:background .15s;`;
  }

  function domainOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
  }

  function timeAgo(unix) {
    if (!unix) return '';
    const s = Math.floor(Date.now() / 1000) - unix;
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function instanceOf(apId) {
    try { return new URL(apId).hostname; } catch { return ''; }
  }

  // ── Community search ─────────────────────────────────────────────────────
  async function searchCommunities(q) {
    try {
      const res = await ctx.data.http({
        url: `https://${currentInstance}/api/v3/search?q=${encodeURIComponent(q)}&type_=Communities&sort=TopAll&limit=10`,
        cacheSeconds: 30,
      });
      if (res.status !== 200 || !res.data?.communities) {
        communitySearchResults = [];
        communityDropdown.style.display = 'none';
        return;
      }
      communitySearchResults = res.data.communities.map(c => ({
        name: c.community.name,
        title: c.community.title || c.community.name,
        subscribers: c.counts?.subscribers ?? 0,
      }));
      renderCommunityDropdown();
    } catch {
      communitySearchResults = [];
      communityDropdown.style.display = 'none';
    }
  }

  function renderCommunityDropdown() {
    communityDropdown.innerHTML = '';
    if (!communitySearchResults.length) {
      communityDropdown.style.display = 'none';
      return;
    }
    communitySearchResults.forEach(c => {
      const item = document.createElement('div');
      item.style.cssText = `padding:7px 10px;cursor:pointer;border-bottom:1px solid ${colors.grid}22;display:flex;justify-content:space-between;align-items:center;`;
      item.innerHTML = `<span style="font-weight:600;font-size:12px;">c/${c.name}</span><span style="color:${colors.text}88;font-size:11px;">${c.subscribers.toLocaleString()} subscribers</span>`;
      item.onmousedown = (e) => {
        e.preventDefault();
        currentCommunity = c.name;
        communitySearchTerm = c.name;
        communityInput.value = c.name;
        communityDropdown.style.display = 'none';
        ctx.setState({ community: c.name });
        load();
      };
      item.onmouseover = () => item.style.background = dark ? '#ffffff12' : '#00000008';
      item.onmouseout = () => item.style.background = '';
      communityDropdown.appendChild(item);
    });
    communityDropdown.style.display = 'block';
  }

  // ── Loading / status states ───────────────────────────────────────────────
  function showStatus(type, msg) {
    listEl.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.style.cssText = `display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:10px;color:${colors.text}88;text-align:center;padding:20px;`;
    if (type === 'loading') {
      wrap.innerHTML = `<div style="font-size:24px;">⏳</div><div>Loading posts…</div>`;
    } else if (type === 'error') {
      wrap.innerHTML = `<div style="font-size:24px;">⚠️</div><div style="color:#e06c75;font-weight:600;">Could not reach ${currentInstance}</div><div style="font-size:12px;max-width:280px;">${msg || 'The instance may be down or rate-limiting. Try another instance or refresh.'}</div>`;
    } else if (type === 'empty') {
      wrap.innerHTML = `<div style="font-size:24px;">🪹</div><div style="font-weight:600;">No posts found</div><div style="font-size:12px;">${msg || 'This community may be empty or doesn\'t exist on this instance.'}</div>`;
    }
    listEl.appendChild(wrap);
  }

  // ── Post rendering ────────────────────────────────────────────────────────
  function renderPosts() {
    const scrollTop = listEl.scrollTop;
    listEl.innerHTML = '';

    if (!posts.length) {
      showStatus('empty', currentCommunity ? `No posts found in c/${currentCommunity} on ${currentInstance}.` : null);
      return;
    }

    posts.forEach(p => {
      const card = document.createElement('div');
      card.style.cssText = `background:${dark ? '#ffffff0a' : '#00000006'};border:1px solid ${colors.grid}55;border-radius:8px;margin-bottom:7px;padding:9px 10px;cursor:default;`;

      // Extract fields from SocialPost
      const textLines = (p.text || '').split('\n\n');
      const title = textLines[0] || '(no title)';
      const bodyRaw = textLines.slice(1).join('\n\n').trim();

      // Detect link post: if body is a URL starting with http
      const isLinkPost = bodyRaw && /^https?:\/\//.test(bodyRaw.trim()) && !bodyRaw.includes('\n');
      const linkUrl = isLinkPost ? bodyRaw.trim() : null;
      const domain = linkUrl ? domainOf(linkUrl) : null;
      const bodyText = (!isLinkPost && bodyRaw) ? bodyRaw : '';

      const thumbnail = p.media?.[0] || null;
      const postUrl = p.url || '#';
      const postInstance = instanceOf(postUrl);
      const isExternal = postInstance && postInstance !== currentInstance;
      const score = p.metrics?.likes ?? 0;
      const comments = p.metrics?.replies ?? 0;
      const channel = p.channel || '';
      const author = p.handle || p.author || '?';
      const age = timeAgo(p.createdAt);
      const pid = p.id;

      // Top row: thumbnail + content
      const topRow = document.createElement('div');
      topRow.style.cssText = `display:flex;gap:9px;align-items:flex-start;`;

      if (thumbnail) {
        const img = document.createElement('img');
        img.src = ctx.image(thumbnail);
        img.style.cssText = `width:64px;height:64px;object-fit:cover;border-radius:5px;flex-shrink:0;background:${colors.grid}33;`;
        img.onerror = () => { img.style.display = 'none'; };
        topRow.appendChild(img);
      }

      const content = document.createElement('div');
      content.style.cssText = `flex:1;min-width:0;`;

      // Title
      const titleEl = document.createElement('a');
      titleEl.href = postUrl;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener noreferrer';
      titleEl.textContent = title;
      titleEl.style.cssText = `display:block;font-weight:600;font-size:13px;color:${colors.text};text-decoration:none;line-height:1.4;margin-bottom:3px;word-break:break-word;`;
      titleEl.onmouseover = () => titleEl.style.textDecoration = 'underline';
      titleEl.onmouseout = () => titleEl.style.textDecoration = 'none';
      content.appendChild(titleEl);

      // Meta: community, author, age, instance badge, domain
      const meta = document.createElement('div');
      meta.style.cssText = `display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:4px;`;

      const communityBadge = document.createElement('span');
      communityBadge.textContent = channel || `c/unknown`;
      communityBadge.style.cssText = `background:${colors.accent}22;color:${colors.accent};border-radius:10px;padding:1px 7px;font-size:10px;font-weight:600;`;
      meta.appendChild(communityBadge);

      const authorEl = document.createElement('span');
      authorEl.textContent = `by ${author}`;
      authorEl.style.cssText = `color:${colors.text}88;font-size:11px;`;
      meta.appendChild(authorEl);

      if (age) {
        const ageEl = document.createElement('span');
        ageEl.textContent = age;
        ageEl.style.cssText = `color:${colors.text}66;font-size:11px;`;
        meta.appendChild(ageEl);
      }

      if (postInstance) {
        const instBadge = document.createElement('span');
        instBadge.textContent = postInstance;
        instBadge.title = isExternal ? `Federated from ${postInstance}` : `Local to ${currentInstance}`;
        instBadge.style.cssText = `border-radius:10px;padding:1px 7px;font-size:10px;font-weight:500;${isExternal ? `background:#61afef22;color:#61afef;border:1px solid #61afef44;` : `background:${colors.grid}33;color:${colors.text}66;border:1px solid ${colors.grid}55;`}`;
        meta.appendChild(instBadge);
      }

      if (domain) {
        const domEl = document.createElement('a');
        domEl.href = linkUrl;
        domEl.target = '_blank';
        domEl.rel = 'noopener noreferrer';
        domEl.textContent = `🔗 ${domain}`;
        domEl.style.cssText = `color:${colors.text}77;font-size:11px;text-decoration:none;`;
        domEl.onmouseover = () => domEl.style.textDecoration = 'underline';
        domEl.onmouseout = () => domEl.style.textDecoration = 'none';
        meta.appendChild(domEl);
      }

      content.appendChild(meta);

      // Stats row
      const stats = document.createElement('div');
      stats.style.cssText = `display:flex;gap:10px;align-items:center;font-size:11px;color:${colors.text}88;`;
      stats.innerHTML = `<span>▲ ${score.toLocaleString()}</span><span>💬 ${comments.toLocaleString()}</span>`;

      // Expand button if body text exists
      if (bodyText) {
        const expandBtn = document.createElement('button');
        const isOpen = expandedIds.has(pid);
        expandBtn.textContent = isOpen ? '▲ Hide' : '▼ Read more';
        expandBtn.style.cssText = `background:none;border:none;color:${colors.accent};font-size:11px;cursor:pointer;padding:0;margin-left:4px;`;
        expandBtn.onclick = () => {
          if (expandedIds.has(pid)) {
            expandedIds.delete(pid);
          } else {
            expandedIds.add(pid);
          }
          // Re-render keeping scroll
          renderPosts();
        };
        stats.appendChild(expandBtn);
      }

      content.appendChild(stats);
      topRow.appendChild(content);
      card.appendChild(topRow);

      // Expanded body
      if (bodyText && expandedIds.has(pid)) {
        const bodyEl = document.createElement('div');
        bodyEl.style.cssText = `margin-top:8px;padding:8px;background:${dark ? '#ffffff0d' : '#00000008'};border-radius:6px;font-size:12px;line-height:1.6;color:${colors.text}cc;white-space:pre-wrap;word-break:break-word;max-height:260px;overflow-y:auto;border-left:3px solid ${colors.accent}55;`;
        bodyEl.textContent = bodyText;
        card.appendChild(bodyEl);
      }

      listEl.appendChild(card);
    });

    // Restore scroll position
    listEl.scrollTop = scrollTop;
  }

  // ── Load posts ────────────────────────────────────────────────────────────
  async function load() {
    showStatus('loading');
    try {
      const feedParams = {
        provider: 'lemmy',
        limit: 50,
      };

      // We use ctx.data.http directly so we can target the chosen instance and sort
      let url = `https://${currentInstance}/api/v3/post/list?limit=50&sort=${currentSort}`;
      if (currentCommunity) {
        url += `&community_name=${encodeURIComponent(currentCommunity)}`;
      }

      const res = await ctx.data.http({ url, cacheSeconds: 60, timeoutMs: 12000 });

      if (res.status !== 200) {
        // Distinguish timeout / unreachable from API error
        const msg = res.status === 0
          ? 'Connection timed out — the instance may be down or blocking requests.'
          : `Server returned ${res.status}.`;
        showStatus('error', msg);
        posts = [];
        return;
      }

      const raw = res.data?.posts ?? [];

      if (!raw.length) {
        posts = [];
        showStatus('empty', currentCommunity
          ? `No posts found in c/${currentCommunity} on ${currentInstance}.`
          : `${currentInstance} returned no posts for the "${currentSort}" feed.`);
        return;
      }

      // Map raw Lemmy post-view objects to our internal shape
      posts = raw.map(pv => {
        const post = pv.post || {};
        const creator = pv.creator || {};
        const community = pv.community || {};
        const counts = pv.counts || {};

        const apId = post.ap_id || '';
        const postInst = instanceOf(apId);

        return {
          id: post.id,
          title: post.name || '(no title)',
          url: apId || post.url || '#',
          linkUrl: post.url && post.url !== apId ? post.url : null,
          body: post.body || '',
          thumbnail: post.thumbnail_url || null,
          community: community.name || '',
          author: creator.display_name || creator.name || '?',
          authorHandle: creator.name ? `${creator.name}@${postInst || currentInstance}` : '?',
          instance: postInst,
          score: counts.score ?? counts.upvotes ?? 0,
          comments: counts.comments ?? 0,
          published: post.published ? Math.floor(new Date(post.published).getTime() / 1000) : 0,
        };
      });

      renderPostsDirect();
    } catch (e) {
      showStatus('error', e?.message || 'Unknown error. The instance may be down.');
      posts = [];
    }
  }

  // Render directly from our mapped data (not SocialPost)
  function renderPostsDirect() {
    const scrollTop = listEl.scrollTop;
    listEl.innerHTML = '';

    if (!posts.length) {
      showStatus('empty');
      return;
    }

    posts.forEach(p => {
      const card = document.createElement('div');
      card.style.cssText = `background:${dark ? '#ffffff0a' : '#00000006'};border:1px solid ${colors.grid}55;border-radius:8px;margin-bottom:7px;padding:9px 10px;`;

      const domain = p.linkUrl ? domainOf(p.linkUrl) : null;
      const isExternal = p.instance && p.instance !== currentInstance;
      const age = timeAgo(p.published);

      // Top row
      const topRow = document.createElement('div');
      topRow.style.cssText = `display:flex;gap:9px;align-items:flex-start;`;

      if (p.thumbnail) {
        const img = document.createElement('img');
        img.src = ctx.image(p.thumbnail);
        img.style.cssText = `width:64px;height:64px;object-fit:cover;border-radius:5px;flex-shrink:0;background:${colors.grid}33;`;
        img.onerror = () => { img.style.display = 'none'; };
        topRow.appendChild(img);
      }

      const content = document.createElement('div');
      content.style.cssText = `flex:1;min-width:0;`;

      // Title
      const titleEl = document.createElement('a');
      titleEl.href = p.url;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener noreferrer';
      titleEl.textContent = p.title;
      titleEl.style.cssText = `display:block;font-weight:600;font-size:13px;color:${colors.text};text-decoration:none;line-height:1.4;margin-bottom:3px;word-break:break-word;`;
      titleEl.onmouseover = () => titleEl.style.textDecoration = 'underline';
      titleEl.onmouseout = () => titleEl.style.textDecoration = 'none';
      content.appendChild(titleEl);

      // Meta
      const meta = document.createElement('div');
      meta.style.cssText = `display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-bottom:5px;`;

      const commBadge = document.createElement('span');
      commBadge.textContent = `c/${p.community}`;
      commBadge.style.cssText = `background:${colors.accent}22;color:${colors.accent};border-radius:10px;padding:1px 7px;font-size:10px;font-weight:600;`;
      meta.appendChild(commBadge);

      const authorEl = document.createElement('span');
      authorEl.textContent = `by ${p.authorHandle}`;
      authorEl.style.cssText = `color:${colors.text}88;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:160px;`;
      authorEl.title = p.authorHandle;
      meta.appendChild(authorEl);

      if (age) {
        const ageEl = document.createElement('span');
        ageEl.textContent = age;
        ageEl.style.cssText = `color:${colors.text}66;font-size:11px;`;
        meta.appendChild(ageEl);
      }

      if (p.instance) {
        const instBadge = document.createElement('span');
        instBadge.textContent = p.instance;
        instBadge.title = isExternal ? `Federated from ${p.instance}` : `Local to ${currentInstance}`;
        instBadge.style.cssText = `border-radius:10px;padding:1px 7px;font-size:10px;font-weight:500;flex-shrink:0;${isExternal
          ? `background:#61afef22;color:#61afef;border:1px solid #61afef44;`
          : `background:${colors.grid}33;color:${colors.text}66;border:1px solid ${colors.grid}55;`}`;
        meta.appendChild(instBadge);
      }

      if (domain) {
        const domEl = document.createElement('a');
        domEl.href = p.linkUrl;
        domEl.target = '_blank';
        domEl.rel = 'noopener noreferrer';
        domEl.textContent = `🔗 ${domain}`;
        domEl.style.cssText = `color:${colors.text}77;font-size:11px;text-decoration:none;flex-shrink:0;`;
        domEl.onmouseover = () => domEl.style.textDecoration = 'underline';
        domEl.onmouseout = () => domEl.style.textDecoration = 'none';
        meta.appendChild(domEl);
      }

      content.appendChild(meta);

      // Stats + expand
      const stats = document.createElement('div');
      stats.style.cssText = `display:flex;gap:10px;align-items:center;font-size:11px;color:${colors.text}88;flex-wrap:wrap;`;
      stats.innerHTML = `<span title="Score">▲ ${p.score.toLocaleString()}</span><span title="Comments">💬 ${p.comments.toLocaleString()}</span>`;

      if (p.body) {
        const expandBtn = document.createElement('button');
        const isOpen = expandedIds.has(p.id);
        expandBtn.textContent = isOpen ? '▲ Collapse' : '▼ Read more';
        expandBtn.style.cssText = `background:none;border:none;color:${colors.accent};font-size:11px;cursor:pointer;padding:0;`;
        expandBtn.onclick = () => {
          if (expandedIds.has(p.id)) expandedIds.delete(p.id);
          else expandedIds.add(p.id);
          renderPostsDirect();
        };
        stats.appendChild(expandBtn);
      }

      content.appendChild(stats);
      topRow.appendChild(content);
      card.appendChild(topRow);

      // Body expansion
      if (p.body && expandedIds.has(p.id)) {
        const bodyEl = document.createElement('div');
        bodyEl.style.cssText = `margin-top:8px;padding:8px 10px;background:${dark ? '#ffffff0d' : '#00000008'};border-radius:6px;font-size:12px;line-height:1.65;color:${colors.text}cc;white-space:pre-wrap;word-break:break-word;max-height:260px;overflow-y:auto;border-left:3px solid ${colors.accent}55;`;
        bodyEl.textContent = p.body;
        card.appendChild(bodyEl);
      }

      listEl.appendChild(card);
    });

    listEl.scrollTop = scrollTop;
  }

  // ── Auto-refresh every 90s ────────────────────────────────────────────────
  refreshTimer = setInterval(() => {
    if (posts.length > 0) load(); // only background-refresh if we have data
  }, 90000);

  ctx.onCleanup(() => {
    clearInterval(refreshTimer);
    clearTimeout(searchDebounce);
  });

  ctx.onResume(() => load());

  // ── Initial load ─────────────────────────────────────────────────────────
  showStatus('loading');
  load();
}
