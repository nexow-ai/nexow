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
  let currentSort = ctx.state.sort || 'Hot';
  let currentCommunity = ctx.state.community || '';
  let currentInstance = ctx.state.instance || 'lemmy.world';
  let expandedIds = new Set();
  let communitySearchTimer = null;
  let communityResults = [];
  let showCommunityDropdown = false;

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;`;

  // ── Toolbar ───────────────────────────────────────────────────────────────
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `flex-shrink:0;padding:8px 10px 6px;border-bottom:1px solid ${colors.grid};display:flex;flex-direction:column;gap:6px;`;

  // Row 1: Instance tabs
  const instanceRow = document.createElement('div');
  instanceRow.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;align-items:center;`;
  const instanceLabel = document.createElement('span');
  instanceLabel.textContent = 'Instance:';
  instanceLabel.style.cssText = `font-size:11px;opacity:.6;margin-right:2px;`;
  instanceRow.appendChild(instanceLabel);

  function renderInstanceTabs() {
    instanceRow.querySelectorAll('.inst-btn').forEach(b => b.remove());
    INSTANCES.forEach(inst => {
      const btn = document.createElement('button');
      btn.className = 'inst-btn';
      btn.textContent = inst;
      const active = inst === currentInstance;
      btn.style.cssText = `border:1px solid ${active ? colors.accent : colors.grid};background:${active ? colors.accent : 'transparent'};color:${active ? '#fff' : colors.text};border-radius:12px;padding:2px 9px;font-size:11px;cursor:pointer;transition:all .15s;`;
      btn.onclick = () => {
        currentInstance = inst;
        ctx.setState({ instance: inst });
        renderInstanceTabs();
        loadPosts();
      };
      instanceRow.appendChild(btn);
    });
  }
  renderInstanceTabs();
  toolbar.appendChild(instanceRow);

  // Row 2: Sort buttons
  const sortRow = document.createElement('div');
  sortRow.style.cssText = `display:flex;gap:4px;flex-wrap:wrap;align-items:center;`;
  const sortLabel = document.createElement('span');
  sortLabel.textContent = 'Sort:';
  sortLabel.style.cssText = `font-size:11px;opacity:.6;margin-right:2px;`;
  sortRow.appendChild(sortLabel);

  function renderSortBtns() {
    sortRow.querySelectorAll('.sort-btn').forEach(b => b.remove());
    SORTS.forEach(s => {
      const btn = document.createElement('button');
      btn.className = 'sort-btn';
      btn.textContent = s.label;
      const active = s.value === currentSort;
      btn.style.cssText = `border:1px solid ${active ? colors.accent : colors.grid};background:${active ? colors.accent : 'transparent'};color:${active ? '#fff' : colors.text};border-radius:12px;padding:2px 9px;font-size:11px;cursor:pointer;transition:all .15s;`;
      btn.onclick = () => {
        currentSort = s.value;
        ctx.setState({ sort: s.value });
        renderSortBtns();
        loadPosts();
      };
      sortRow.appendChild(btn);
    });
  }
  renderSortBtns();
  toolbar.appendChild(sortRow);

  // Row 3: Community search
  const commRow = document.createElement('div');
  commRow.style.cssText = `display:flex;gap:6px;align-items:center;position:relative;`;

  const commLabel = document.createElement('span');
  commLabel.textContent = 'Community:';
  commLabel.style.cssText = `font-size:11px;opacity:.6;white-space:nowrap;`;
  commRow.appendChild(commLabel);

  const commWrap = document.createElement('div');
  commWrap.style.cssText = `position:relative;flex:1;`;

  const commInput = document.createElement('input');
  commInput.type = 'text';
  commInput.placeholder = 'All (search to filter…)';
  commInput.value = currentCommunity;
  commInput.style.cssText = `width:100%;box-sizing:border-box;background:${dark ? '#ffffff18' : '#00000010'};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;font-size:12px;color:${colors.text};outline:none;`;

  const clearBtn = document.createElement('button');
  clearBtn.textContent = '✕';
  clearBtn.style.cssText = `position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:none;color:${colors.text};opacity:.5;cursor:pointer;font-size:11px;display:${currentCommunity ? 'block' : 'none'};`;
  clearBtn.onclick = () => {
    currentCommunity = '';
    commInput.value = '';
    clearBtn.style.display = 'none';
    ctx.setState({ community: '' });
    hideDrop();
    loadPosts();
  };

  const dropdown = document.createElement('div');
  dropdown.style.cssText = `position:absolute;top:calc(100% + 3px);left:0;right:0;background:${dark ? '#1e2030' : '#fff'};border:1px solid ${colors.grid};border-radius:6px;z-index:100;max-height:180px;overflow-y:auto;display:none;box-shadow:0 4px 16px #0004;`;

  function hideDrop() {
    showCommunityDropdown = false;
    dropdown.style.display = 'none';
  }

  function showDrop(items) {
    dropdown.innerHTML = '';
    if (!items.length) {
      const msg = document.createElement('div');
      msg.textContent = 'No communities found';
      msg.style.cssText = `padding:8px 12px;font-size:12px;opacity:.6;`;
      dropdown.appendChild(msg);
    }
    items.forEach(c => {
      const item = document.createElement('div');
      const name = c.community?.name || c.name || '';
      const title = c.community?.title || c.title || name;
      const subscribers = c.counts?.subscribers ?? c.subscribers ?? '';
      item.style.cssText = `padding:6px 12px;font-size:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid ${colors.grid};`;
      item.innerHTML = `<span style="font-weight:500;">${title}</span><span style="opacity:.5;font-size:11px;">${subscribers ? subscribers.toLocaleString() + ' subs' : ''}</span>`;
      item.onmousedown = (e) => {
        e.preventDefault();
        currentCommunity = name;
        commInput.value = name;
        clearBtn.style.display = 'block';
        ctx.setState({ community: name });
        hideDrop();
        loadPosts();
      };
      item.onmouseenter = () => item.style.background = dark ? '#ffffff12' : '#0000000a';
      item.onmouseleave = () => item.style.background = '';
      dropdown.appendChild(item);
    });
    dropdown.style.display = 'block';
    showCommunityDropdown = true;
  }

  async function searchCommunities(q) {
    if (!q.trim()) { hideDrop(); return; }
    try {
      const url = `https://${currentInstance}/api/v3/search?q=${encodeURIComponent(q)}&type_=Communities&sort=TopAll&limit=10`;
      const res = await ctx.data.http({ url, cacheSeconds: 30 });
      if (res.status !== 200) return;
      const communities = res.data?.communities || [];
      showDrop(communities);
    } catch (_) {}
  }

  commInput.oninput = () => {
    clearTimeout(communitySearchTimer);
    const val = commInput.value.trim();
    if (!val) {
      hideDrop();
      if (currentCommunity) {
        currentCommunity = '';
        clearBtn.style.display = 'none';
        ctx.setState({ community: '' });
        loadPosts();
      }
      return;
    }
    communitySearchTimer = setTimeout(() => searchCommunities(val), 320);
  };
  commInput.onfocus = () => {
    if (communityResults.length) showDrop(communityResults);
  };
  commInput.onblur = () => setTimeout(hideDrop, 150);

  commWrap.appendChild(commInput);
  commWrap.appendChild(clearBtn);
  commWrap.appendChild(dropdown);
  commRow.appendChild(commWrap);
  toolbar.appendChild(commRow);
  ctx.mount.appendChild(toolbar);

  // ── Feed area ─────────────────────────────────────────────────────────────
  const feed = document.createElement('div');
  feed.style.cssText = `flex:1;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;gap:10px;`;
  ctx.mount.appendChild(feed);

  function setLoading() {
    feed.innerHTML = `<div style="text-align:center;padding:40px 0;opacity:.5;font-size:14px;">Loading posts…</div>`;
  }

  function setError(msg) {
    feed.innerHTML = `<div style="text-align:center;padding:40px 0;color:${colors.down};font-size:13px;">${msg}</div>`;
  }

  function getDomain(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
  }

  function renderPosts(posts) {
    feed.innerHTML = '';
    if (!posts.length) {
      feed.innerHTML = `<div style="text-align:center;padding:40px 0;opacity:.5;font-size:14px;">No posts found.</div>`;
      return;
    }

    posts.forEach(pv => {
      const { post, creator, community, counts } = pv;
      const score = counts?.score ?? 0;
      const comments = counts?.comments ?? 0;
      const thumbUrl = post.thumbnail_url;
      const linkUrl = post.url && post.url !== post.ap_id ? post.url : null;
      const domain = linkUrl ? getDomain(linkUrl) : null;
      const body = post.body || '';
      const postId = post.id;
      const isExpanded = expandedIds.has(postId);

      // Origin instance from ap_id
      let originInstance = '';
      try {
        originInstance = new URL(post.ap_id).hostname;
      } catch {}
      const isFederated = originInstance && originInstance !== currentInstance;

      const card = document.createElement('div');
      card.style.cssText = `background:${dark ? '#ffffff0a' : '#00000005'};border:1px solid ${colors.grid};border-radius:8px;padding:10px;display:flex;gap:10px;cursor:pointer;transition:background .1s;`;
      card.onmouseenter = () => card.style.background = dark ? '#ffffff14' : '#0000000e';
      card.onmouseleave = () => card.style.background = dark ? '#ffffff0a' : '#00000005';

      // Thumbnail
      if (thumbUrl) {
        const img = document.createElement('img');
        img.src = ctx.image(thumbUrl);
        img.style.cssText = `width:72px;height:72px;object-fit:cover;border-radius:6px;flex-shrink:0;background:${colors.grid};`;
        img.onerror = () => img.remove();
        card.appendChild(img);
      }

      // Content
      const content = document.createElement('div');
      content.style.cssText = `flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;`;

      // Title + domain
      const titleRow = document.createElement('div');
      titleRow.style.cssText = `display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;`;

      const titleEl = document.createElement('a');
      titleEl.textContent = post.name;
      titleEl.href = post.ap_id;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener';
      titleEl.style.cssText = `font-size:13px;font-weight:600;color:${colors.text};text-decoration:none;line-height:1.35;`;
      titleEl.onclick = e => e.stopPropagation();
      titleRow.appendChild(titleEl);

      if (domain) {
        const domainBadge = document.createElement('a');
        domainBadge.href = linkUrl;
        domainBadge.target = '_blank';
        domainBadge.rel = 'noopener';
        domainBadge.textContent = domain;
        domainBadge.style.cssText = `font-size:10px;padding:1px 6px;border-radius:10px;background:${colors.accent}22;color:${colors.accent};text-decoration:none;white-space:nowrap;flex-shrink:0;`;
        domainBadge.onclick = e => e.stopPropagation();
        titleRow.appendChild(domainBadge);
      }

      content.appendChild(titleRow);

      // Meta: community · author · instance
      const meta = document.createElement('div');
      meta.style.cssText = `font-size:11px;opacity:.65;display:flex;flex-wrap:wrap;gap:4px;align-items:center;`;

      const commSpan = document.createElement('span');
      commSpan.style.cssText = `color:${colors.accent};font-weight:500;`;
      commSpan.textContent = `c/${community.name}`;
      meta.appendChild(commSpan);

      meta.appendChild(document.createTextNode('·'));

      const authorSpan = document.createElement('span');
      authorSpan.textContent = `by ${creator.display_name || creator.name}`;
      meta.appendChild(authorSpan);

      // Instance badge
      const instBadge = document.createElement('span');
      instBadge.textContent = originInstance || currentInstance;
      instBadge.style.cssText = `padding:1px 5px;border-radius:8px;font-size:10px;background:${isFederated ? colors.up + '22' : colors.grid};color:${isFederated ? colors.up : colors.text};opacity:${isFederated ? '1' : '.7'};`;
      instBadge.title = isFederated ? `Federated from ${originInstance}` : `On ${currentInstance}`;
      meta.appendChild(instBadge);

      content.appendChild(meta);

      // Score / comments row
      const stats = document.createElement('div');
      stats.style.cssText = `font-size:11px;display:flex;gap:10px;align-items:center;margin-top:2px;`;

      const scoreEl = document.createElement('span');
      scoreEl.innerHTML = `▲ <strong>${score.toLocaleString()}</strong>`;
      scoreEl.style.color = colors.up;
      stats.appendChild(scoreEl);

      const commentsEl = document.createElement('span');
      commentsEl.innerHTML = `💬 <strong>${comments.toLocaleString()}</strong>`;
      commentsEl.style.cssText = `opacity:.75;`;
      stats.appendChild(commentsEl);

      if (body) {
        const expandEl = document.createElement('span');
        expandEl.textContent = isExpanded ? '▲ collapse' : '▼ expand';
        expandEl.style.cssText = `margin-left:auto;color:${colors.accent};cursor:pointer;font-size:11px;`;
        expandEl.onclick = e => {
          e.stopPropagation();
          if (expandedIds.has(postId)) expandedIds.delete(postId);
          else expandedIds.add(postId);
          renderPosts(posts);
        };
        stats.appendChild(expandEl);
      }

      content.appendChild(stats);

      // Body text (expandable)
      if (body && isExpanded) {
        const bodyEl = document.createElement('div');
        bodyEl.textContent = body;
        bodyEl.style.cssText = `font-size:12px;line-height:1.55;opacity:.8;margin-top:4px;padding-top:6px;border-top:1px solid ${colors.grid};white-space:pre-wrap;max-height:260px;overflow-y:auto;`;
        content.appendChild(bodyEl);
      }

      card.appendChild(content);
      card.onclick = () => {
        // clicking the card anywhere else opens the post
        window.open(post.ap_id, '_blank', 'noopener');
      };
      feed.appendChild(card);
    });
  }

  async function loadPosts() {
    setLoading();
    expandedIds.clear();
    try {
      let url = `https://${currentInstance}/api/v3/post/list?sort=${currentSort}&limit=50`;
      if (currentCommunity) url += `&community_name=${encodeURIComponent(currentCommunity)}`;
      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) {
        setError(`Instance error ${res.status}: ${currentInstance} may be down or rate-limiting.`);
        return;
      }
      const posts = res.data?.posts || [];
      renderPosts(posts);
    } catch (e) {
      setError(`Failed to load from ${currentInstance}: ${e.message}`);
    }
  }

  loadPosts();
}
