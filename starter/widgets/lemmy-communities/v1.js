export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  ctx.mount.innerHTML = `
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      :host { font-family: system-ui, sans-serif; }
      #root {
        display: flex; flex-direction: column; height: 100%;
        background: ${colors.background}; color: ${colors.text};
        font-family: system-ui, -apple-system, sans-serif;
        overflow: hidden;
      }
      #header {
        display: flex; align-items: center; gap: 10px;
        padding: 12px 16px 10px;
        border-bottom: 1px solid ${colors.grid};
        flex-shrink: 0;
      }
      #header svg { flex-shrink: 0; }
      #header h1 {
        font-size: 15px; font-weight: 700; color: ${colors.text};
        letter-spacing: -0.2px;
      }
      #header .sub { font-size: 11px; color: ${colors.text}; opacity: 0.5; margin-top: 1px; }
      #sort-bar {
        display: flex; gap: 6px; padding: 8px 16px;
        border-bottom: 1px solid ${colors.grid};
        flex-shrink: 0;
      }
      .sort-btn {
        font-size: 12px; font-weight: 600; padding: 3px 10px;
        border-radius: 12px; border: 1px solid ${colors.grid};
        background: transparent; color: ${colors.text}; cursor: pointer;
        opacity: 0.6; transition: all 0.15s;
      }
      .sort-btn.active {
        background: ${colors.accent}; border-color: ${colors.accent};
        color: #fff; opacity: 1;
      }
      #list { flex: 1; overflow-y: auto; padding: 0; }
      .post {
        display: flex; gap: 12px; padding: 12px 16px;
        border-bottom: 1px solid ${colors.grid};
        cursor: pointer; transition: background 0.12s;
        text-decoration: none; color: inherit;
      }
      .post:hover { background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'}; }
      .thumb {
        width: 54px; height: 54px; border-radius: 6px;
        object-fit: cover; flex-shrink: 0;
        background: ${dark ? '#2a2a2a' : '#eee'};
      }
      .thumb-ph {
        width: 54px; height: 54px; border-radius: 6px; flex-shrink: 0;
        background: ${dark ? '#2a2a2a' : '#eee'};
        display: flex; align-items: center; justify-content: center;
        font-size: 22px;
      }
      .content { flex: 1; min-width: 0; }
      .title {
        font-size: 13px; font-weight: 600; line-height: 1.35;
        color: ${colors.text};
        display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
        overflow: hidden;
      }
      .meta {
        display: flex; flex-wrap: wrap; gap: 8px; margin-top: 5px;
        font-size: 11px; opacity: 0.55; align-items: center;
      }
      .community {
        color: ${colors.accent}; opacity: 1; font-weight: 600;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 140px;
      }
      .pill {
        display: inline-flex; align-items: center; gap: 3px;
        background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
        border-radius: 8px; padding: 1px 6px;
      }
      .pill svg { width: 10px; height: 10px; flex-shrink: 0; }
      #status {
        display: flex; align-items: center; justify-content: center;
        height: 100%; font-size: 13px; opacity: 0.5; padding: 24px;
        text-align: center;
      }
    </style>
    <div id="root">
      <div id="header">
        <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
          <circle cx="11" cy="11" r="10.5" fill="${colors.accent}" opacity="0.9"/>
          <path d="M7 8.5L11 13L15 8.5" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        <div>
          <h1>Lemmy Digest</h1>
          <div class="sub">lemmy.world · hot posts</div>
        </div>
      </div>
      <div id="sort-bar">
        <button class="sort-btn active" data-sort="score">⬆ Score</button>
        <button class="sort-btn" data-sort="replies">💬 Comments</button>
        <button class="sort-btn" data-sort="original">🔥 Hot order</button>
      </div>
      <div id="list"><div id="status">Loading posts…</div></div>
    </div>
  `;

  const list = ctx.mount.querySelector('#list');
  const statusEl = ctx.mount.querySelector('#status');
  let posts = [];
  let sortMode = 'score';

  function scoreIcon(n) {
    return `<svg viewBox="0 0 12 12" fill="${n >= 0 ? colors.up : colors.down}"><path d="${n >= 0 ? 'M6 2l3.5 5.5h-7z' : 'M6 10l-3.5-5.5h7z'}"/></svg>`;
  }

  function renderList() {
    if (!posts.length) {
      list.innerHTML = '<div id="status">No posts found.</div>';
      return;
    }

    let sorted = [...posts];
    if (sortMode === 'score') {
      sorted.sort((a, b) => (b.metrics?.likes ?? 0) - (a.metrics?.likes ?? 0));
    } else if (sortMode === 'replies') {
      sorted.sort((a, b) => (b.metrics?.replies ?? 0) - (a.metrics?.replies ?? 0));
    }
    // 'original' keeps the hot-feed order

    list.innerHTML = sorted.map((p, i) => {
      const score = p.metrics?.likes ?? 0;
      const comments = p.metrics?.replies ?? 0;
      const title = p.text?.split('\n')[0] ?? '(no title)';
      const community = p.channel ?? '';
      const author = p.handle ?? p.author ?? '';

      const thumbHtml = p.media?.[0]
        ? `<img class="thumb" src="${ctx.image(p.media[0])}" alt="" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
          + `<div class="thumb-ph" style="display:none">📄</div>`
        : `<div class="thumb-ph">📄</div>`;

      return `
        <a class="post" href="${p.url || '#'}" target="_blank" rel="noopener">
          ${thumbHtml}
          <div class="content">
            <div class="title">${escHtml(title)}</div>
            <div class="meta">
              <span class="community">${escHtml(community)}</span>
              <span>by ${escHtml(author)}</span>
              <span class="pill">${scoreIcon(score)} ${score.toLocaleString()}</span>
              <span class="pill">
                <svg viewBox="0 0 12 12" fill="${colors.text}" opacity="0.7"><path d="M2 2h8v7H7l-1.5 2L4 9H2z"/></svg>
                ${comments.toLocaleString()}
              </span>
            </div>
          </div>
        </a>
      `;
    }).join('');
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Sort buttons
  ctx.mount.querySelectorAll('.sort-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      ctx.mount.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      sortMode = btn.dataset.sort;
      renderList();
    });
  });

  // Fetch posts
  try {
    posts = await ctx.data.feed({ provider: 'lemmy', limit: 50 });
    if (!posts || posts.length === 0) {
      list.innerHTML = '<div id="status">No posts found from lemmy.world.</div>';
      return;
    }
    renderList();
  } catch (err) {
    list.innerHTML = `<div id="status">⚠ Could not load posts: ${escHtml(err?.message ?? String(err))}</div>`;
  }
}
