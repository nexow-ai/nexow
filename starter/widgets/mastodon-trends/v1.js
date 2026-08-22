export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // Loading state
  ctx.mount.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:system-ui,sans-serif;color:${colors.text};background:${colors.background};">
      <div style="text-align:center;">
        <div style="font-size:2rem;margin-bottom:0.5rem;">🐘</div>
        <div style="opacity:0.6;font-size:0.9rem;">Loading trending posts…</div>
      </div>
    </div>
  `;

  let posts;
  try {
    posts = await ctx.data.feed({ provider: 'mastodon', limit: 40 });
  } catch (e) {
    ctx.mount.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:system-ui,sans-serif;color:${colors.text};background:${colors.background};">
        <div style="text-align:center;padding:1rem;">
          <div style="font-size:1.5rem;margin-bottom:0.5rem;">⚠️</div>
          <div style="color:${colors.down};font-size:0.9rem;">${e.message || 'Failed to load trends'}</div>
        </div>
      </div>
    `;
    return;
  }

  if (!posts || posts.length === 0) {
    ctx.mount.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:system-ui,sans-serif;color:${colors.text};background:${colors.background};">
        <div style="opacity:0.6;">No trending posts found.</div>
      </div>
    `;
    return;
  }

  const accent = colors.accent;
  const bg = colors.background;
  const text = colors.text;
  const grid = colors.grid;
  const cardBg = dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  const metaBg = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)';

  function timeAgo(ts) {
    if (!ts) return '';
    const diff = Math.floor((Date.now() / 1000) - ts);
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function formatNum(n) {
    if (!n && n !== 0) return '0';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(n);
  }

  function escHtml(str) {
    if (!str) return '';
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  const cards = posts.map((post, i) => {
    const boosts = post.metrics?.reposts ?? 0;
    const favs = post.metrics?.likes ?? 0;
    const replies = post.metrics?.replies ?? 0;
    const handle = post.handle ? `@${post.handle}` : '';
    const ago = timeAgo(post.createdAt);
    const hasMedia = post.media && post.media.length > 0;
    const mediaImg = hasMedia ? `<img src="${ctx.image(post.media[0])}" style="width:100%;max-height:180px;object-fit:cover;border-radius:8px;margin-top:0.6rem;" alt="media" />` : '';

    return `
      <div style="
        background:${cardBg};
        border:1px solid ${grid};
        border-radius:12px;
        padding:1rem;
        display:flex;
        flex-direction:column;
        gap:0.5rem;
        transition:box-shadow 0.15s;
        cursor:pointer;
      " onclick="window.open('${escHtml(post.url || '')}','_blank')" title="Open post">
        <!-- Header -->
        <div style="display:flex;align-items:center;gap:0.6rem;flex-wrap:wrap;">
          <div style="display:flex;flex-direction:column;flex:1;min-width:0;">
            <span style="font-weight:700;font-size:0.95rem;color:${text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(post.author || 'Unknown')}</span>
            <span style="font-size:0.75rem;opacity:0.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(handle)}</span>
          </div>
          <span style="font-size:0.72rem;opacity:0.45;white-space:nowrap;">${ago}</span>
        </div>

        <!-- Content -->
        <div style="font-size:0.88rem;color:${text};line-height:1.5;overflow:hidden;display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;">
          ${escHtml(post.text || '')}
        </div>

        ${mediaImg}

        <!-- Metrics -->
        <div style="display:flex;gap:1rem;margin-top:0.3rem;flex-wrap:wrap;">
          <span style="display:flex;align-items:center;gap:0.3rem;font-size:0.8rem;background:${metaBg};padding:0.25rem 0.6rem;border-radius:20px;color:${text};">
            <span style="font-size:1rem;">🔁</span>
            <span style="font-weight:600;">${formatNum(boosts)}</span>
            <span style="opacity:0.55;">boosts</span>
          </span>
          <span style="display:flex;align-items:center;gap:0.3rem;font-size:0.8rem;background:${metaBg};padding:0.25rem 0.6rem;border-radius:20px;color:${text};">
            <span style="font-size:1rem;">⭐</span>
            <span style="font-weight:600;">${formatNum(favs)}</span>
            <span style="opacity:0.55;">favs</span>
          </span>
          <span style="display:flex;align-items:center;gap:0.3rem;font-size:0.8rem;background:${metaBg};padding:0.25rem 0.6rem;border-radius:20px;color:${text};">
            <span style="font-size:1rem;">💬</span>
            <span style="font-weight:600;">${formatNum(replies)}</span>
            <span style="opacity:0.55;">replies</span>
          </span>
        </div>
      </div>
    `;
  }).join('');

  ctx.mount.innerHTML = `
    <div style="
      height:100%;
      display:flex;
      flex-direction:column;
      background:${bg};
      font-family:system-ui,-apple-system,sans-serif;
      color:${text};
      overflow:hidden;
    ">
      <!-- Header -->
      <div style="
        display:flex;
        align-items:center;
        gap:0.6rem;
        padding:0.8rem 1rem;
        border-bottom:1px solid ${grid};
        flex-shrink:0;
      ">
        <span style="font-size:1.5rem;">🐘</span>
        <div>
          <div style="font-weight:700;font-size:1rem;">Trending on Mastodon</div>
          <div style="font-size:0.72rem;opacity:0.5;">mastodon.social · ${posts.length} trending posts</div>
        </div>
      </div>

      <!-- Feed -->
      <div style="
        flex:1;
        overflow-y:auto;
        padding:0.75rem;
        display:flex;
        flex-direction:column;
        gap:0.75rem;
      ">
        ${cards}
      </div>
    </div>
  `;
}
