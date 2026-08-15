export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Restore persisted handle ---
  let handle = ctx.state.handle || 'bsky.app';

  // --- Root layout ---
  ctx.mount.style.cssText = `
    display: flex; flex-direction: column; height: 100%;
    background: ${colors.background}; color: ${colors.text};
    font-family: system-ui, sans-serif; overflow: hidden;
  `;

  // --- Header ---
  const header = document.createElement('div');
  header.style.cssText = `
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px; border-bottom: 1px solid ${colors.grid};
    flex-shrink: 0;
  `;

  const logo = document.createElement('span');
  logo.textContent = '🦋';
  logo.style.fontSize = '20px';

  const input = document.createElement('input');
  input.type = 'text';
  input.value = handle;
  input.placeholder = 'Enter Bluesky handle…';
  input.style.cssText = `
    flex: 1; padding: 6px 10px; border-radius: 8px;
    border: 1px solid ${colors.grid}; background: ${dark ? '#1a1a2e' : '#f5f7fa'};
    color: ${colors.text}; font-size: 14px; outline: none;
  `;

  const btn = document.createElement('button');
  btn.textContent = 'Load';
  btn.style.cssText = `
    padding: 6px 14px; border-radius: 8px; border: none; cursor: pointer;
    background: ${colors.accent}; color: #fff; font-size: 14px; font-weight: 600;
  `;

  header.appendChild(logo);
  header.appendChild(input);
  header.appendChild(btn);
  ctx.mount.appendChild(header);

  // --- Feed area ---
  const feed = document.createElement('div');
  feed.style.cssText = `
    flex: 1; overflow-y: auto; padding: 10px 14px;
  `;
  ctx.mount.appendChild(feed);

  function showMsg(html, isError = false) {
    feed.innerHTML = `<div style="
      margin-top: 40px; text-align: center; opacity: 0.6;
      color: ${isError ? '#e55' : colors.text}; font-size: 14px;
    ">${html}</div>`;
  }

  function timeAgo(unix) {
    const s = Math.floor(Date.now() / 1000 - unix);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  }

  function metricPill(icon, count) {
    const el = document.createElement('span');
    el.style.cssText = `
      display: inline-flex; align-items: center; gap: 4px;
      font-size: 13px; opacity: 0.65;
    `;
    el.textContent = `${icon} ${count ?? 0}`;
    return el;
  }

  function renderPost(post) {
    const card = document.createElement('div');
    card.style.cssText = `
      border-radius: 12px; border: 1px solid ${colors.grid};
      padding: 12px 14px; margin-bottom: 10px;
      background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.02)'};
    `;

    // Author row
    const authorRow = document.createElement('div');
    authorRow.style.cssText = `
      display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
    `;

    const avatar = document.createElement('div');
    avatar.style.cssText = `
      width: 36px; height: 36px; border-radius: 50%;
      background: ${colors.accent}22; display: flex;
      align-items: center; justify-content: center;
      font-size: 16px; flex-shrink: 0; overflow: hidden;
    `;
    avatar.textContent = '🦋';

    const authorInfo = document.createElement('div');
    authorInfo.style.cssText = 'flex: 1; min-width: 0;';

    const authorName = document.createElement('div');
    authorName.style.cssText = `
      font-weight: 600; font-size: 14px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    `;
    authorName.textContent = post.author || post.handle || 'Unknown';

    const handleTime = document.createElement('div');
    handleTime.style.cssText = `font-size: 12px; opacity: 0.5;`;
    const ago = post.createdAt ? timeAgo(post.createdAt) : '';
    handleTime.textContent = `@${post.handle || ''}${ago ? ' · ' + ago : ''}`;

    authorInfo.appendChild(authorName);
    authorInfo.appendChild(handleTime);

    // Link to post
    const linkBtn = document.createElement('a');
    linkBtn.href = post.url || '#';
    linkBtn.target = '_blank';
    linkBtn.rel = 'noopener noreferrer';
    linkBtn.textContent = '↗';
    linkBtn.style.cssText = `
      font-size: 16px; opacity: 0.45; text-decoration: none;
      color: ${colors.text}; flex-shrink: 0;
    `;

    authorRow.appendChild(avatar);
    authorRow.appendChild(authorInfo);
    authorRow.appendChild(linkBtn);

    // Post text
    const text = document.createElement('p');
    text.style.cssText = `margin: 0 0 10px; font-size: 14px; line-height: 1.5; white-space: pre-wrap; word-break: break-word;`;
    text.textContent = post.text || '';

    card.appendChild(authorRow);
    card.appendChild(text);

    // Images
    if (post.media && post.media.length > 0) {
      const imgGrid = document.createElement('div');
      const count = post.media.length;
      imgGrid.style.cssText = `
        display: grid;
        grid-template-columns: ${count === 1 ? '1fr' : 'repeat(2, 1fr)'};
        gap: 6px; margin-bottom: 10px; border-radius: 8px; overflow: hidden;
      `;
      post.media.slice(0, 4).forEach(src => {
        const img = document.createElement('img');
        img.src = ctx.image(src);
        img.alt = 'Post image';
        img.style.cssText = `
          width: 100%; height: ${count === 1 ? '200px' : '120px'};
          object-fit: cover; border-radius: 8px; display: block;
        `;
        img.onerror = () => { img.style.display = 'none'; };
        imgGrid.appendChild(img);
      });
      card.appendChild(imgGrid);
    }

    // Metrics row
    const metrics = document.createElement('div');
    metrics.style.cssText = `display: flex; gap: 16px;`;
    metrics.appendChild(metricPill('💬', post.metrics?.replies));
    metrics.appendChild(metricPill('🔁', post.metrics?.reposts));
    metrics.appendChild(metricPill('♥', post.metrics?.likes));
    card.appendChild(metrics);

    return card;
  }

  async function loadFeed() {
    const raw = input.value.trim().replace(/^@/, '');
    if (!raw) return;
    handle = raw;
    ctx.setState({ handle });

    showMsg('Loading posts…');
    btn.disabled = true;
    btn.style.opacity = '0.5';

    try {
      const posts = await ctx.data.feed({
        provider: 'bluesky',
        channel: handle,
        limit: 50,
      });

      btn.disabled = false;
      btn.style.opacity = '1';

      if (!posts || posts.length === 0) {
        showMsg(`No posts found for <strong>@${handle}</strong>`);
        return;
      }

      feed.innerHTML = '';
      const label = document.createElement('div');
      label.style.cssText = `font-size: 12px; opacity: 0.45; margin-bottom: 10px;`;
      label.textContent = `@${handle} · ${posts.length} posts`;
      feed.appendChild(label);

      for (const post of posts) {
        feed.appendChild(renderPost(post));
      }
    } catch (err) {
      btn.disabled = false;
      btn.style.opacity = '1';
      showMsg(`⚠️ ${err?.message || 'Failed to load posts'}`, true);
    }
  }

  btn.addEventListener('click', loadFeed);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') loadFeed(); });

  // Initial load
  showMsg('Loading posts…');
  loadFeed();

  // Theme reactivity
  ctx.onThemeChange(theme => {
    ctx.mount.style.background = theme.colors.background;
    ctx.mount.style.color = theme.colors.text;
    header.style.borderBottomColor = theme.colors.grid;
    input.style.borderColor = theme.colors.grid;
    input.style.background = theme.dark ? '#1a1a2e' : '#f5f7fa';
    input.style.color = theme.colors.text;
    btn.style.background = theme.colors.accent;
  });
}
