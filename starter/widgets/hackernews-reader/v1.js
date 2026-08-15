export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Layout ---
  ctx.mount.style.cssText = `
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    background: ${colors.background};
    color: ${colors.text};
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px 10px;
    border-bottom: 1px solid ${colors.grid};
    flex-shrink: 0;
  `;
  header.innerHTML = `
    <svg width="20" height="20" viewBox="0 0 16 16" fill="#ff6600">
      <rect width="16" height="16" rx="3"/>
      <text x="3.5" y="12" font-family="monospace" font-weight="bold" font-size="11" fill="white">Y</text>
    </svg>
    <span style="font-size:15px;font-weight:700;letter-spacing:-0.3px;">Hacker News</span>
    <span style="font-size:12px;color:${colors.text}99;margin-left:auto;">Front Page</span>
    <button id="hn-refresh" title="Refresh" style="
      background:none;border:none;cursor:pointer;padding:4px;
      color:${colors.text}88;font-size:15px;line-height:1;
    ">⟳</button>
  `;
  ctx.mount.appendChild(header);

  // Scrollable list
  const list = document.createElement('div');
  list.style.cssText = `
    flex: 1;
    overflow-y: auto;
    padding: 4px 0 8px;
  `;
  ctx.mount.appendChild(list);

  function extractDomain(text) {
    if (!text) return null;
    const lines = text.split('\n');
    const url = lines.find(l => l.startsWith('http'));
    if (!url) return null;
    try {
      const u = new URL(url.trim());
      return u.hostname.replace(/^www\./, '');
    } catch { return null; }
  }

  function timeAgo(unixSec) {
    const diff = Math.floor(Date.now() / 1000) - unixSec;
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function renderPosts(posts) {
    list.innerHTML = '';
    if (!posts || posts.length === 0) {
      list.innerHTML = `<div style="padding:32px;text-align:center;color:${colors.text}66;">No stories found.</div>`;
      return;
    }

    posts.forEach((post, i) => {
      const domain = extractDomain(post.text);
      const points = post.metrics?.likes ?? 0;
      const comments = post.metrics?.replies ?? 0;
      const ago = timeAgo(post.createdAt);
      const author = post.author || post.handle || '?';

      // Title: first line of text
      const title = post.text ? post.text.split('\n')[0] : '(no title)';

      // The submitted URL (second line of text, if present)
      const lines = post.text ? post.text.split('\n') : [];
      const submittedUrl = lines.find(l => l.startsWith('http'))?.trim() || post.url;

      const row = document.createElement('div');
      row.style.cssText = `
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 16px;
        border-bottom: 1px solid ${colors.grid}55;
        cursor: pointer;
        transition: background 0.12s;
      `;
      row.onmouseenter = () => row.style.background = dark ? '#ffffff0d' : '#00000008';
      row.onmouseleave = () => row.style.background = 'transparent';

      // Rank
      const rank = document.createElement('div');
      rank.style.cssText = `
        font-size: 12px;
        color: ${colors.text}55;
        min-width: 20px;
        text-align: right;
        margin-top: 2px;
        flex-shrink: 0;
      `;
      rank.textContent = `${i + 1}.`;

      // Body
      const body = document.createElement('div');
      body.style.cssText = `flex: 1; min-width: 0;`;

      // Title row
      const titleEl = document.createElement('a');
      titleEl.href = submittedUrl;
      titleEl.target = '_blank';
      titleEl.rel = 'noopener noreferrer';
      titleEl.style.cssText = `
        font-size: 14px;
        font-weight: 600;
        color: ${colors.text};
        text-decoration: none;
        line-height: 1.4;
        display: block;
        word-break: break-word;
      `;
      titleEl.textContent = title;
      titleEl.onmouseenter = () => titleEl.style.color = '#ff6600';
      titleEl.onmouseleave = () => titleEl.style.color = colors.text;

      // Domain tag
      const domainTag = domain ? `
        <span style="
          font-size:11px;
          color:${colors.text}66;
          background:${colors.grid}88;
          border-radius:4px;
          padding:1px 6px;
          margin-left:6px;
          white-space:nowrap;
        ">${domain}</span>` : '';

      // Meta row
      const meta = document.createElement('div');
      meta.style.cssText = `
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 4px 10px;
        margin-top: 5px;
        font-size: 12px;
        color: ${colors.text}77;
      `;
      meta.innerHTML = `
        <span style="color:#ff6600;font-weight:600;">▲ ${points}</span>
        <span>by <a href="https://news.ycombinator.com/user?id=${author}" target="_blank" rel="noopener noreferrer"
          style="color:${colors.text}99;text-decoration:none;" onmouseenter="this.style.color='#ff6600'" onmouseleave="this.style.color='${colors.text}99'">${author}</a></span>
        <span>${ago}</span>
        <a href="${post.url}" target="_blank" rel="noopener noreferrer"
          style="color:${colors.text}77;text-decoration:none;display:flex;align-items:center;gap:3px;"
          onmouseenter="this.style.color='#ff6600'" onmouseleave="this.style.color='${colors.text}77'">
          💬 ${comments} comment${comments !== 1 ? 's' : ''}
        </a>
      `;

      const titleRow = document.createElement('div');
      titleRow.style.cssText = 'display:flex;align-items:baseline;flex-wrap:wrap;gap:4px;';
      titleRow.appendChild(titleEl);
      if (domain) {
        const dtag = document.createElement('span');
        dtag.style.cssText = `
          font-size:11px;
          color:${colors.text}66;
          background:${colors.grid}88;
          border-radius:4px;
          padding:1px 6px;
          white-space:nowrap;
          flex-shrink:0;
          align-self:center;
        `;
        dtag.textContent = domain;
        titleRow.appendChild(dtag);
      }

      body.appendChild(titleRow);
      body.appendChild(meta);

      row.appendChild(rank);
      row.appendChild(body);
      list.appendChild(row);
    });
  }

  async function load() {
    list.innerHTML = `<div style="padding:32px;text-align:center;color:${colors.text}66;font-size:13px;">Loading front page…</div>`;
    try {
      const posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      renderPosts(posts);
    } catch (err) {
      list.innerHTML = `<div style="padding:24px;color:#e55;font-size:13px;">Failed to load: ${err?.message || err}</div>`;
    }
  }

  header.querySelector('#hn-refresh').addEventListener('click', load);

  await load();
}
