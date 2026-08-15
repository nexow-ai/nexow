export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Styles ---
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { margin: 0; }
    #hn-root {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
      height: 100%;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    #hn-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px 8px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
      flex-shrink: 0;
    }
    #hn-logo {
      width: 22px; height: 22px; border-radius: 4px;
      background: #ff6600;
      display: flex; align-items: center; justify-content: center;
      font-weight: 900; font-size: 13px; color: #fff; flex-shrink: 0;
    }
    #hn-title {
      font-size: 14px; font-weight: 700; color: ${colors.text};
      letter-spacing: 0.02em; flex: 1;
    }
    #hn-updated {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.35)'};
    }
    #hn-refresh {
      background: none; border: none; cursor: pointer;
      color: #ff6600; font-size: 16px; padding: 2px 4px; border-radius: 4px;
      line-height: 1; flex-shrink: 0;
      transition: opacity 0.15s;
    }
    #hn-refresh:hover { opacity: 0.7; }
    #hn-list {
      flex: 1;
      overflow-y: auto;
      padding: 4px 0 8px;
    }
    #hn-list::-webkit-scrollbar { width: 5px; }
    #hn-list::-webkit-scrollbar-track { background: transparent; }
    #hn-list::-webkit-scrollbar-thumb {
      background: ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'};
      border-radius: 3px;
    }
    .hn-item {
      display: flex; align-items: flex-start; gap: 10px;
      padding: 8px 14px;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'};
      transition: background 0.12s;
    }
    .hn-item:last-child { border-bottom: none; }
    .hn-item:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }
    .hn-rank {
      font-size: 12px; font-weight: 600; min-width: 22px; text-align: right;
      color: ${dark ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)'};
      padding-top: 2px; flex-shrink: 0;
    }
    .hn-body { flex: 1; min-width: 0; }
    .hn-title-link {
      font-size: 13px; font-weight: 600; color: ${colors.text};
      text-decoration: none; line-height: 1.35;
      display: block; word-break: break-word;
    }
    .hn-title-link:hover { color: #ff6600; }
    .hn-domain {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.38)' : 'rgba(0,0,0,0.38)'};
      margin-top: 1px; display: block;
    }
    .hn-meta {
      display: flex; flex-wrap: wrap; gap: 2px 10px;
      margin-top: 4px; align-items: center;
    }
    .hn-points {
      font-size: 11px; font-weight: 700; color: #ff6600;
    }
    .hn-stat {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
      text-decoration: none; display: flex; align-items: center; gap: 3px;
    }
    .hn-stat:hover { color: #ff6600; }
    .hn-sep {
      font-size: 11px; color: ${dark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)'};
    }
    #hn-status {
      flex: 1; display: flex; align-items: center; justify-content: center;
      font-size: 13px; color: ${dark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.45)'};
      padding: 20px;
      text-align: center;
    }
    .hn-spin {
      display: inline-block;
      width: 18px; height: 18px; border-radius: 50%;
      border: 2px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'};
      border-top-color: #ff6600;
      animation: spin 0.7s linear infinite;
      margin-bottom: 8px;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  `;
  document.head.appendChild(style);

  // --- DOM ---
  const root = document.createElement('div');
  root.id = 'hn-root';
  root.innerHTML = `
    <div id="hn-header">
      <div id="hn-logo">Y</div>
      <span id="hn-title">Hacker News</span>
      <span id="hn-updated"></span>
      <button id="hn-refresh" title="Refresh">↻</button>
    </div>
    <div id="hn-list"><div id="hn-status"><div><div class="hn-spin"></div><br>Loading front page…</div></div></div>
  `;
  ctx.mount.appendChild(root);

  const list = root.querySelector('#hn-list');
  const updatedEl = root.querySelector('#hn-updated');
  const refreshBtn = root.querySelector('#hn-refresh');

  // --- Helpers ---
  function timeAgo(unixSec) {
    const diff = Math.floor(Date.now() / 1000) - unixSec;
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function extractDomain(text) {
    if (!text) return null;
    // text may have title on first line and URL on second line
    const lines = text.split('\n');
    const urlLine = lines.find(l => l.startsWith('http'));
    if (!urlLine) return null;
    try {
      const h = new URL(urlLine.trim()).hostname;
      return h.replace(/^www\./, '');
    } catch { return null; }
  }

  function extractUrl(text) {
    if (!text) return null;
    const lines = text.split('\n');
    return lines.find(l => l.startsWith('http'))?.trim() || null;
  }

  function renderPosts(posts) {
    if (!posts || posts.length === 0) {
      list.innerHTML = '<div id="hn-status">No stories found.</div>';
      return;
    }

    list.innerHTML = '';
    posts.forEach((p, i) => {
      const title = p.text?.split('\n')[0] || '(no title)';
      const domain = extractDomain(p.text);
      const submittedUrl = extractUrl(p.text) || p.url;
      const discussionUrl = p.url; // always the HN discussion
      const points = p.metrics?.likes ?? 0;
      const comments = p.metrics?.replies ?? 0;
      const ago = timeAgo(p.createdAt);
      const author = p.author || '?';

      const item = document.createElement('div');
      item.className = 'hn-item';
      item.innerHTML = `
        <div class="hn-rank">${i + 1}</div>
        <div class="hn-body">
          <a class="hn-title-link" href="${submittedUrl}" target="_blank" rel="noopener">${title}</a>
          ${domain ? `<span class="hn-domain">${domain}</span>` : ''}
          <div class="hn-meta">
            <span class="hn-points">▲ ${points}</span>
            <span class="hn-sep">·</span>
            <span class="hn-stat">by ${author}</span>
            <span class="hn-sep">·</span>
            <span class="hn-stat">${ago}</span>
            <span class="hn-sep">·</span>
            <a class="hn-stat" href="${discussionUrl}" target="_blank" rel="noopener">💬 ${comments}</a>
          </div>
        </div>
      `;
      list.appendChild(item);
    });

    const now = new Date();
    updatedEl.textContent = `Updated ${now.getHours().toString().padStart(2,'0')}:${now.getMinutes().toString().padStart(2,'0')}`;
  }

  function renderError(msg) {
    list.innerHTML = `<div id="hn-status">⚠️ ${msg}</div>`;
  }

  async function load() {
    refreshBtn.style.opacity = '0.4';
    refreshBtn.disabled = true;
    try {
      const posts = await ctx.data.feed({ provider: 'hackernews', limit: 30 });
      renderPosts(posts);
    } catch (e) {
      renderError(e?.message || 'Failed to load front page.');
    } finally {
      refreshBtn.style.opacity = '1';
      refreshBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener('click', load);

  await load();

  ctx.onCleanup(() => {
    style.remove();
  });
}
