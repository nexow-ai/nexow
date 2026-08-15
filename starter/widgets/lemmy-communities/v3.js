export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Persisted state ──────────────────────────────────────────────────────
  const SORTS = [
    { label: 'Hot',      value: 'Hot' },
    { label: 'Active',   value: 'Active' },
    { label: 'New',      value: 'New' },
    { label: 'Top Day',  value: 'TopDay' },
    { label: 'Top Week', value: 'TopWeek' },
  ];

  let currentSort      = ctx.state.sort      || 'Hot';
  let currentCommunity = ctx.state.community || '';   // '' = all
  let expandedIds      = new Set();

  // ── Root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%;
    background:${colors.background}; color:${colors.text};
    font-family:system-ui,sans-serif; overflow:hidden;
  `;

  // ── Header ────────────────────────────────────────────────────────────────
  const header = document.createElement('div');
  header.style.cssText = `
    flex-shrink:0; padding:10px 12px 6px;
    border-bottom:1px solid ${colors.grid};
  `;

  // Sort row
  const sortRow = document.createElement('div');
  sortRow.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;';
  SORTS.forEach(s => {
    const btn = document.createElement('button');
    btn.textContent = s.label;
    btn.dataset.sort = s.value;
    btn.style.cssText = `
      padding:4px 10px; border-radius:14px; border:1px solid ${colors.grid};
      cursor:pointer; font-size:12px; font-weight:600;
      background:${s.value === currentSort ? colors.accent : 'transparent'};
      color:${s.value === currentSort ? '#fff' : colors.text};
      transition:background .15s,color .15s;
    `;
    btn.onclick = () => {
      if (currentSort === s.value) return;
      currentSort = s.value;
      ctx.setState({ sort: currentSort });
      updateSortButtons();
      load();
    };
    sortRow.appendChild(btn);
  });

  function updateSortButtons() {
    sortRow.querySelectorAll('button').forEach(btn => {
      const active = btn.dataset.sort === currentSort;
      btn.style.background = active ? colors.accent : 'transparent';
      btn.style.color      = active ? '#fff' : colors.text;
    });
  }

  // Community row
  const commRow = document.createElement('div');
  commRow.style.cssText = 'display:flex; gap:6px; align-items:center;';

  const commLabel = document.createElement('span');
  commLabel.textContent = 'Community:';
  commLabel.style.cssText = 'font-size:12px; opacity:.7; white-space:nowrap;';

  const commWrap = document.createElement('div');
  commWrap.style.cssText = 'position:relative; flex:1;';

  const commInput = document.createElement('input');
  commInput.type        = 'text';
  commInput.placeholder = 'All communities…';
  commInput.value       = currentCommunity;
  commInput.style.cssText = `
    width:100%; box-sizing:border-box;
    padding:5px 30px 5px 8px; border-radius:8px;
    border:1px solid ${colors.grid}; background:${dark ? '#1a1a2e' : '#f5f5f5'};
    color:${colors.text}; font-size:13px; outline:none;
  `;

  const clearBtn = document.createElement('button');
  clearBtn.textContent = '✕';
  clearBtn.style.cssText = `
    position:absolute; right:6px; top:50%; transform:translateY(-50%);
    background:none; border:none; cursor:pointer; color:${colors.text};
    opacity:.5; font-size:12px; padding:0; display:${currentCommunity ? 'block' : 'none'};
  `;

  const dropdown = document.createElement('div');
  dropdown.style.cssText = `
    position:absolute; top:calc(100% + 4px); left:0; right:0; z-index:99;
    background:${dark ? '#1a1a2e' : '#fff'};
    border:1px solid ${colors.grid}; border-radius:8px;
    box-shadow:0 4px 16px rgba(0,0,0,.25); display:none; max-height:200px; overflow-y:auto;
  `;

  commWrap.append(commInput, clearBtn, dropdown);
  commRow.append(commLabel, commWrap);
  header.append(sortRow, commRow);

  // ── Post list ─────────────────────────────────────────────────────────────
  const list = document.createElement('div');
  list.style.cssText = 'flex:1; overflow-y:auto; padding:8px 12px;';

  ctx.mount.append(header, list);

  // ── Community search logic ─────────────────────────────────────────────────
  let searchTimer = null;

  commInput.addEventListener('input', () => {
    const q = commInput.value.trim();
    clearBtn.style.display = q ? 'block' : 'none';
    clearTimeout(searchTimer);
    if (!q) { dropdown.style.display = 'none'; return; }
    searchTimer = setTimeout(() => searchCommunities(q), 350);
  });

  commInput.addEventListener('keydown', e => {
    if (e.key === 'Escape') { dropdown.style.display = 'none'; commInput.blur(); }
    if (e.key === 'Enter') {
      const q = commInput.value.trim();
      if (q !== currentCommunity) {
        currentCommunity = q;
        ctx.setState({ community: currentCommunity });
        dropdown.style.display = 'none';
        load();
      }
    }
  });

  commInput.addEventListener('blur', () => {
    setTimeout(() => { dropdown.style.display = 'none'; }, 200);
  });

  clearBtn.onclick = () => {
    commInput.value  = '';
    currentCommunity = '';
    clearBtn.style.display = 'none';
    dropdown.style.display = 'none';
    ctx.setState({ community: '' });
    load();
  };

  async function searchCommunities(q) {
    try {
      const res = await ctx.data.http({
        url: `https://lemmy.world/api/v3/search?q=${encodeURIComponent(q)}&type_=Communities&limit=12&sort=TopAll`,
        cacheSeconds: 60,
      });
      if (res.status !== 200 || !res.data?.communities) { dropdown.style.display = 'none'; return; }
      const items = res.data.communities;
      dropdown.innerHTML = '';
      if (!items.length) { dropdown.style.display = 'none'; return; }
      items.forEach(c => {
        const name = c.community.name;
        const title = c.community.title || name;
        const subs  = c.counts?.subscribers ?? '';
        const row = document.createElement('div');
        row.style.cssText = `
          padding:8px 10px; cursor:pointer; display:flex; justify-content:space-between;
          align-items:center; font-size:13px;
          border-bottom:1px solid ${colors.grid};
        `;
        row.innerHTML = `<span style="font-weight:600">c/${name}</span><span style="opacity:.6;font-size:11px">${subs ? subs.toLocaleString() + ' subs' : title}</span>`;
        row.onmousedown = () => {
          currentCommunity = name;
          commInput.value  = name;
          clearBtn.style.display = 'block';
          ctx.setState({ community: currentCommunity });
          dropdown.style.display = 'none';
          load();
        };
        row.onmouseenter = () => row.style.background = dark ? '#2a2a4a' : '#f0f0f0';
        row.onmouseleave = () => row.style.background = 'transparent';
        dropdown.appendChild(row);
      });
      dropdown.style.display = 'block';
    } catch (_) { dropdown.style.display = 'none'; }
  }

  // ── Loading state ─────────────────────────────────────────────────────────
  function showLoading() {
    list.innerHTML = `<div style="text-align:center;padding:40px;opacity:.5;font-size:14px;">Loading posts…</div>`;
  }

  // ── Post renderer ─────────────────────────────────────────────────────────
  function domainOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
  }

  function renderPosts(posts) {
    list.innerHTML = '';
    if (!posts.length) {
      list.innerHTML = `<div style="text-align:center;padding:40px;opacity:.5;font-size:14px;">No posts found.</div>`;
      return;
    }

    posts.forEach((post, idx) => {
      // Parse fields from SocialPost
      const lines   = (post.text || '').split('\n\n');
      const title   = lines[0] || '(no title)';
      // body is everything after the first paragraph (skip the link line for link posts)
      const rawBody = lines.slice(1).join('\n\n').trim();
      // The SocialPost url is the ap_id permalink; we need the submitted link
      // We reconstruct from the text: link posts have their URL as the second block
      // Actually we get it from media/metrics, so let's use post.url as the external link
      // and detect body vs link post from rawBody looking like a URL
      const isLinkPost = rawBody && /^https?:\/\/\S+$/.test(rawBody.trim());
      const submittedUrl = isLinkPost ? rawBody.trim() : null;
      const bodyText = isLinkPost ? '' : rawBody;

      const thumbnail = post.media && post.media[0];
      const score     = post.metrics?.likes ?? 0;
      const comments  = post.metrics?.replies ?? 0;
      const community = post.channel || '';
      const author    = post.author || post.handle || '';
      const postUrl   = post.url || '#';
      const domain    = submittedUrl ? domainOf(submittedUrl) : null;
      const postId    = post.id;

      const card = document.createElement('div');
      card.style.cssText = `
        display:flex; gap:10px; padding:10px 0;
        border-bottom:1px solid ${colors.grid};
        align-items:flex-start;
      `;

      // Thumbnail
      if (thumbnail) {
        const imgWrap = document.createElement('div');
        imgWrap.style.cssText = 'flex-shrink:0; width:72px; height:54px; border-radius:6px; overflow:hidden; background:' + colors.grid;
        const img = document.createElement('img');
        img.src   = ctx.image(thumbnail);
        img.style.cssText = 'width:100%; height:100%; object-fit:cover;';
        img.onerror = () => { imgWrap.style.display = 'none'; };
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
      }

      // Content
      const content = document.createElement('div');
      content.style.cssText = 'flex:1; min-width:0;';

      // Title + domain
      const titleLine = document.createElement('div');
      titleLine.style.cssText = 'display:flex; align-items:baseline; gap:6px; flex-wrap:wrap;';

      const titleEl = document.createElement('a');
      titleEl.textContent = title;
      titleEl.href        = postUrl;
      titleEl.target      = '_blank';
      titleEl.rel         = 'noopener noreferrer';
      titleEl.style.cssText = `
        font-size:14px; font-weight:600; line-height:1.35;
        color:${colors.text}; text-decoration:none;
        word-break:break-word;
      `;
      titleEl.onmouseenter = () => titleEl.style.textDecoration = 'underline';
      titleEl.onmouseleave = () => titleEl.style.textDecoration = 'none';
      titleLine.appendChild(titleEl);

      if (domain) {
        const domEl = document.createElement('span');
        domEl.textContent = domain;
        domEl.style.cssText = `font-size:11px; opacity:.55; white-space:nowrap; flex-shrink:0;`;
        titleLine.appendChild(domEl);
      }
      content.appendChild(titleLine);

      // Meta row: community · author · score · comments
      const meta = document.createElement('div');
      meta.style.cssText = `
        font-size:11px; opacity:.65; margin-top:4px;
        display:flex; gap:10px; flex-wrap:wrap; align-items:center;
      `;
      const pill = (icon, text) => {
        const s = document.createElement('span');
        s.style.cssText = 'display:flex; align-items:center; gap:3px;';
        s.innerHTML = `<span style="opacity:.8">${icon}</span>${text}`;
        return s;
      };
      if (community) meta.appendChild(pill('💬', community));
      if (author)    meta.appendChild(pill('👤', author));
      meta.appendChild(pill('▲', score.toLocaleString()));
      meta.appendChild(pill('🗨', comments.toLocaleString()));
      content.appendChild(meta);

      // Expand toggle (if has body text)
      if (bodyText) {
        const toggleBtn = document.createElement('button');
        const isExpanded = () => expandedIds.has(postId);
        const updateToggle = () => {
          toggleBtn.textContent = isExpanded() ? '▲ Collapse' : '▼ Read more';
        };
        updateToggle();
        toggleBtn.style.cssText = `
          margin-top:6px; background:none; border:none; cursor:pointer;
          color:${colors.accent}; font-size:11px; font-weight:600; padding:0;
        `;

        const bodyEl = document.createElement('div');
        bodyEl.style.cssText = `
          margin-top:6px; font-size:13px; line-height:1.55;
          color:${colors.text}; opacity:.85; white-space:pre-wrap;
          word-break:break-word; display:${isExpanded() ? 'block' : 'none'};
          max-height:300px; overflow-y:auto;
          background:${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};
          border-radius:6px; padding:8px 10px;
        `;
        bodyEl.textContent = bodyText;

        toggleBtn.onclick = () => {
          if (isExpanded()) { expandedIds.delete(postId); bodyEl.style.display = 'none'; }
          else              { expandedIds.add(postId);    bodyEl.style.display = 'block'; }
          updateToggle();
        };

        content.appendChild(toggleBtn);
        content.appendChild(bodyEl);
      }

      card.appendChild(content);
      list.appendChild(card);
    });
  }

  // ── Load posts ─────────────────────────────────────────────────────────────
  async function load() {
    showLoading();
    expandedIds.clear();
    try {
      // Use ctx.data.http directly for sort + community control
      let url = `https://lemmy.world/api/v3/post/list?limit=50&sort=${currentSort}`;
      if (currentCommunity) url += `&community_name=${encodeURIComponent(currentCommunity)}`;

      const res = await ctx.data.http({ url, cacheSeconds: 60 });
      if (res.status !== 200) {
        list.innerHTML = `<div style="text-align:center;padding:40px;color:#e55;font-size:14px;">Error ${res.status}: ${res.text?.slice(0,120)}</div>`;
        return;
      }

      const rawPosts = res.data?.posts || [];
      if (!rawPosts.length) {
        list.innerHTML = `<div style="text-align:center;padding:40px;opacity:.5;font-size:14px;">No posts found.</div>`;
        return;
      }

      // Map raw API shape to display objects
      const posts = rawPosts.map(item => {
        const p   = item.post;
        const cr  = item.creator;
        const co  = item.community;
        const cnt = item.counts;

        const thumbnail = p.thumbnail_url || null;
        const submittedUrl = p.url && p.url !== p.ap_id ? p.url : null;
        const bodyText = p.body || '';

        return {
          id:         p.id,
          title:      p.name,
          community:  `c/${co.name}`,
          author:     cr.display_name || cr.name,
          score:      cnt.score ?? 0,
          comments:   cnt.comments ?? 0,
          postUrl:    p.ap_id,
          submittedUrl,
          thumbnail,
          bodyText,
        };
      });

      renderPostsDirect(posts);
    } catch (e) {
      list.innerHTML = `<div style="text-align:center;padding:40px;color:#e55;font-size:14px;">Failed to load: ${e.message}</div>`;
    }
  }

  function renderPostsDirect(posts) {
    list.innerHTML = '';
    if (!posts.length) {
      list.innerHTML = `<div style="text-align:center;padding:40px;opacity:.5;font-size:14px;">No posts found.</div>`;
      return;
    }

    posts.forEach(post => {
      const { id: postId, title, community, author, score, comments,
              postUrl, submittedUrl, thumbnail, bodyText } = post;
      const domain = submittedUrl ? domainOf(submittedUrl) : null;

      const card = document.createElement('div');
      card.style.cssText = `
        display:flex; gap:10px; padding:10px 0;
        border-bottom:1px solid ${colors.grid};
        align-items:flex-start;
      `;

      // Thumbnail
      if (thumbnail) {
        const imgWrap = document.createElement('div');
        imgWrap.style.cssText = `
          flex-shrink:0; width:72px; height:54px;
          border-radius:6px; overflow:hidden; background:${colors.grid};
        `;
        const img = document.createElement('img');
        img.src = ctx.image(thumbnail);
        img.style.cssText = 'width:100%; height:100%; object-fit:cover;';
        img.onerror = () => { imgWrap.style.display = 'none'; };
        imgWrap.appendChild(img);
        card.appendChild(imgWrap);
      }

      // Content column
      const content = document.createElement('div');
      content.style.cssText = 'flex:1; min-width:0;';

      // Title + domain badge
      const titleLine = document.createElement('div');
      titleLine.style.cssText = 'display:flex; align-items:baseline; gap:6px; flex-wrap:wrap;';

      const titleEl = document.createElement('a');
      titleEl.textContent = title;
      titleEl.href        = submittedUrl || postUrl;
      titleEl.target      = '_blank';
      titleEl.rel         = 'noopener noreferrer';
      titleEl.style.cssText = `
        font-size:14px; font-weight:600; line-height:1.35;
        color:${colors.text}; text-decoration:none; word-break:break-word;
      `;
      titleEl.onmouseenter = () => titleEl.style.textDecoration = 'underline';
      titleEl.onmouseleave = () => titleEl.style.textDecoration = 'none';
      titleLine.appendChild(titleEl);

      if (domain) {
        const domEl = document.createElement('span');
        domEl.textContent = domain;
        domEl.style.cssText = `
          font-size:10px; background:${dark ? 'rgba(255,255,255,.1)' : 'rgba(0,0,0,.08)'};
          padding:1px 5px; border-radius:10px; white-space:nowrap;
          flex-shrink:0; opacity:.75;
        `;
        titleLine.appendChild(domEl);
      }
      content.appendChild(titleLine);

      // Meta row
      const meta = document.createElement('div');
      meta.style.cssText = `
        font-size:11px; opacity:.65; margin-top:5px;
        display:flex; gap:10px; flex-wrap:wrap; align-items:center;
      `;
      const pill = (icon, text) => {
        const s = document.createElement('span');
        s.style.cssText = 'display:flex; align-items:center; gap:3px;';
        s.innerHTML = `<span>${icon}</span>${escHtml(String(text))}`;
        return s;
      };
      meta.appendChild(pill('💬', community));
      meta.appendChild(pill('👤', author));
      meta.appendChild(pill('▲', score.toLocaleString()));
      meta.appendChild(pill('🗨', comments.toLocaleString()));
      content.appendChild(meta);

      // Discussion link (always)
      const discussLink = document.createElement('a');
      discussLink.textContent = 'Discussion ↗';
      discussLink.href   = postUrl;
      discussLink.target = '_blank';
      discussLink.rel    = 'noopener noreferrer';
      discussLink.style.cssText = `
        display:inline-block; margin-top:4px; font-size:11px;
        color:${colors.accent}; text-decoration:none; opacity:.8;
      `;
      discussLink.onmouseenter = () => discussLink.style.opacity = '1';
      discussLink.onmouseleave = () => discussLink.style.opacity = '.8';
      content.appendChild(discussLink);

      // Expand body
      if (bodyText) {
        const toggleBtn = document.createElement('button');
        const isExp = () => expandedIds.has(postId);
        const refresh = () => { toggleBtn.textContent = isExp() ? '▲ Collapse' : '▼ Read more'; };
        refresh();
        toggleBtn.style.cssText = `
          display:block; margin-top:5px; background:none; border:none;
          cursor:pointer; color:${colors.accent}; font-size:11px; font-weight:600; padding:0;
        `;

        const bodyEl = document.createElement('div');
        bodyEl.style.cssText = `
          margin-top:6px; font-size:13px; line-height:1.55;
          white-space:pre-wrap; word-break:break-word;
          display:${isExp() ? 'block' : 'none'};
          max-height:260px; overflow-y:auto;
          background:${dark ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.04)'};
          border-radius:6px; padding:8px 10px;
        `;
        bodyEl.textContent = bodyText;

        toggleBtn.onclick = () => {
          if (isExp()) { expandedIds.delete(postId); bodyEl.style.display = 'none'; }
          else         { expandedIds.add(postId);    bodyEl.style.display = 'block'; }
          refresh();
        };

        content.appendChild(toggleBtn);
        content.appendChild(bodyEl);
      }

      card.appendChild(content);
      list.appendChild(card);
    });
  }

  function escHtml(s) {
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Go ────────────────────────────────────────────────────────────────────
  showLoading();
  load();
}
