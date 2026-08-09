export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Styles ──────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    #otd-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      font-family: system-ui, sans-serif;
      background: ${colors.background};
      color: ${colors.text};
    }
    #otd-header {
      padding: 14px 18px 10px;
      border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0;
    }
    #otd-header h1 {
      font-size: 1rem;
      font-weight: 700;
      letter-spacing: .02em;
    }
    #otd-header .date-label {
      font-size: 0.78rem;
      opacity: 0.55;
      margin-top: 2px;
    }
    #otd-list {
      overflow-y: auto;
      flex: 1;
      padding: 10px 0 12px;
    }
    .otd-item {
      display: flex;
      gap: 14px;
      padding: 10px 18px;
      border-bottom: 1px solid ${colors.grid}22;
      align-items: flex-start;
      transition: background 0.15s;
    }
    .otd-item:hover { background: ${colors.grid}22; }
    .otd-year {
      flex-shrink: 0;
      min-width: 48px;
      font-size: 0.85rem;
      font-weight: 700;
      color: ${colors.accent};
      padding-top: 2px;
      text-align: right;
    }
    .otd-thumb {
      flex-shrink: 0;
      width: 54px;
      height: 40px;
      border-radius: 5px;
      object-fit: cover;
      background: ${colors.grid}44;
    }
    .otd-body {
      flex: 1;
      min-width: 0;
    }
    .otd-text {
      font-size: 0.84rem;
      line-height: 1.45;
    }
    .otd-links {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 5px;
    }
    .otd-link {
      font-size: 0.72rem;
      color: ${colors.accent};
      text-decoration: none;
      border: 1px solid ${colors.accent}55;
      border-radius: 3px;
      padding: 1px 6px;
      white-space: nowrap;
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .otd-link:hover { background: ${colors.accent}22; }
    #otd-status {
      padding: 32px 18px;
      font-size: 0.88rem;
      opacity: 0.6;
      text-align: center;
    }
    #otd-err {
      padding: 24px 18px;
      font-size: 0.84rem;
      color: ${colors.down};
      text-align: center;
    }
  `;
  document.head.appendChild(style);

  // ── Shell ────────────────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'otd-root';
  ctx.mount.appendChild(root);

  const header = document.createElement('div');
  header.id = 'otd-header';

  const now = new Date();
  const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const dateLabel = `${monthNames[now.getMonth()]} ${now.getDate()}`;

  header.innerHTML = `
    <h1>On This Day in History</h1>
    <div class="date-label">Wikipedia · ${dateLabel}</div>
  `;
  root.appendChild(header);

  const status = document.createElement('div');
  status.id = 'otd-status';
  status.textContent = 'Loading…';
  root.appendChild(status);

  // ── Fetch ────────────────────────────────────────────────────────────────────
  const url = `https://en.wikipedia.org/api/rest_v1/feed/onthisday/events/${mm}/${dd}`;
  let result;
  try {
    result = await ctx.data.http({ url, cacheSeconds: 3600 });
  } catch (e) {
    status.id = 'otd-err';
    status.textContent = `Error: ${e?.message ?? 'Failed to load data'}`;
    return;
  }

  if (result.status !== 200) {
    status.id = 'otd-err';
    status.textContent = `Wikipedia returned status ${result.status}`;
    return;
  }

  const events = result.data?.events ?? [];
  if (!events.length) {
    status.textContent = `No events found for ${dateLabel}.`;
    return;
  }

  status.remove();

  // Sort by year ascending
  events.sort((a, b) => (a.year ?? 0) - (b.year ?? 0));

  // ── Render list ──────────────────────────────────────────────────────────────
  const list = document.createElement('div');
  list.id = 'otd-list';
  root.appendChild(list);

  for (const ev of events) {
    const item = document.createElement('div');
    item.className = 'otd-item';

    // Year
    const yearEl = document.createElement('div');
    yearEl.className = 'otd-year';
    yearEl.textContent = ev.year ?? '?';
    item.appendChild(yearEl);

    // Thumbnail (first page with one)
    const pages = ev.pages ?? [];
    const thumbPage = pages.find(p => p.thumbnail?.source);
    if (thumbPage) {
      const img = document.createElement('img');
      img.className = 'otd-thumb';
      img.src = ctx.image(thumbPage.thumbnail.source);
      img.alt = '';
      img.loading = 'lazy';
      item.appendChild(img);
    }

    // Body: text + links
    const body = document.createElement('div');
    body.className = 'otd-body';

    const text = document.createElement('div');
    text.className = 'otd-text';
    text.textContent = ev.text ?? '';
    body.appendChild(text);

    if (pages.length) {
      const linksRow = document.createElement('div');
      linksRow.className = 'otd-links';
      for (const page of pages.slice(0, 3)) {
        const pageUrl = page.content_urls?.desktop?.page;
        if (!pageUrl) continue;
        const a = document.createElement('a');
        a.className = 'otd-link';
        a.href = pageUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = page.titles?.normalized ?? page.title ?? 'Wikipedia';
        linksRow.appendChild(a);
      }
      if (linksRow.children.length) body.appendChild(linksRow);
    }

    item.appendChild(body);
    list.appendChild(item);
  }

  ctx.onCleanup(() => style.remove());
}
