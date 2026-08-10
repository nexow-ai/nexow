export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- Layout ---
  ctx.mount.style.cssText = `
    display: flex; flex-direction: column; height: 100%;
    background: ${colors.background}; color: ${colors.text};
    font-family: system-ui, sans-serif; overflow: hidden;
  `;

  // Header
  const header = document.createElement('div');
  header.style.cssText = `
    padding: 12px 16px 0; flex-shrink: 0;
  `;

  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const monthName = now.toLocaleString('default', { month: 'long' });

  const title = document.createElement('div');
  title.style.cssText = `font-size: 17px; font-weight: 700; margin-bottom: 10px; color: ${colors.text};`;
  title.textContent = `On This Day — ${monthName} ${now.getDate()}`;
  header.appendChild(title);

  // Tab bar
  const tabs = document.createElement('div');
  tabs.style.cssText = `display: flex; gap: 6px; margin-bottom: 12px;`;
  const tabDefs = [
    { key: 'events', label: '📅 Events' },
    { key: 'births', label: '🎂 Births' },
    { key: 'deaths', label: '💀 Deaths' },
  ];
  let activeTab = ctx.state.tab || 'events';

  const tabEls = {};
  tabDefs.forEach(({ key, label }) => {
    const btn = document.createElement('button');
    btn.textContent = label;
    btn.style.cssText = `
      border: none; border-radius: 20px; padding: 5px 13px;
      font-size: 13px; cursor: pointer; font-weight: 600;
      transition: background 0.15s, color 0.15s;
    `;
    btn.dataset.key = key;
    tabs.appendChild(btn);
    tabEls[key] = btn;
  });
  header.appendChild(tabs);
  ctx.mount.appendChild(header);

  // Scrollable list
  const list = document.createElement('div');
  list.style.cssText = `
    flex: 1; overflow-y: auto; padding: 0 16px 16px;
    scrollbar-width: thin;
  `;
  ctx.mount.appendChild(list);

  function applyTabStyles() {
    Object.entries(tabEls).forEach(([key, btn]) => {
      const active = key === activeTab;
      btn.style.background = active ? colors.accent : (dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)');
      btn.style.color = active ? '#fff' : colors.text;
    });
  }

  function showLoading() {
    list.innerHTML = '';
    const msg = document.createElement('div');
    msg.style.cssText = `color: ${colors.text}; opacity: 0.5; padding: 24px 0; text-align: center; font-size: 14px;`;
    msg.textContent = 'Loading…';
    list.appendChild(msg);
  }

  function showError(text) {
    list.innerHTML = '';
    const msg = document.createElement('div');
    msg.style.cssText = `color: ${colors.down}; padding: 24px 0; text-align: center; font-size: 14px;`;
    msg.textContent = text;
    list.appendChild(msg);
  }

  async function loadTab(tabKey) {
    activeTab = tabKey;
    applyTabStyles();
    showLoading();
    ctx.setState({ tab: tabKey });

    const url = `https://en.wikipedia.org/api/rest_v1/feed/onthisday/${tabKey}/${mm}/${dd}`;
    let res;
    try {
      res = await ctx.data.http({ url, cacheSeconds: 3600 });
    } catch (e) {
      showError('Failed to load data.');
      return;
    }
    if (res.status !== 200) {
      showError(`Wikipedia returned ${res.status}.`);
      return;
    }

    const items = (res.data?.[tabKey] || []).slice().sort((a, b) => a.year - b.year);
    if (!items.length) {
      list.innerHTML = '';
      const empty = document.createElement('div');
      empty.style.cssText = `color: ${colors.text}; opacity: 0.5; padding: 24px 0; text-align: center;`;
      empty.textContent = 'No entries found.';
      list.appendChild(empty);
      return;
    }

    list.innerHTML = '';
    for (const item of items) {
      const card = document.createElement('div');
      card.style.cssText = `
        display: flex; gap: 12px; align-items: flex-start;
        padding: 12px 0; border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'};
      `;

      // Thumbnail — pick from pages array if available
      const pages = item.pages || [];
      const thumbPage = pages.find(p => p.thumbnail?.source);
      if (thumbPage) {
        const thumbSrc = thumbPage.thumbnail.source;
        const img = document.createElement('img');
        img.src = ctx.image(thumbSrc);
        img.style.cssText = `
          width: 62px; height: 62px; object-fit: cover;
          border-radius: 8px; flex-shrink: 0; background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
        `;
        img.alt = thumbPage.title || '';
        card.appendChild(img);
      } else {
        // Placeholder spacer so text stays aligned when no image
        const ph = document.createElement('div');
        ph.style.cssText = `width: 62px; height: 62px; border-radius: 8px; flex-shrink: 0;
          background: ${dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)'};
          display: flex; align-items: center; justify-content: center;
          font-size: 22px;`;
        ph.textContent = tabKey === 'births' ? '🎂' : tabKey === 'deaths' ? '💀' : '📅';
        card.appendChild(ph);
      }

      // Text content
      const body = document.createElement('div');
      body.style.cssText = `flex: 1; min-width: 0;`;

      const yearBadge = document.createElement('span');
      yearBadge.style.cssText = `
        font-size: 12px; font-weight: 700; color: ${colors.accent};
        background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'};
        padding: 2px 7px; border-radius: 10px; margin-bottom: 5px; display: inline-block;
      `;
      yearBadge.textContent = item.year ?? '?';
      body.appendChild(yearBadge);

      const text = document.createElement('div');
      text.style.cssText = `font-size: 13.5px; line-height: 1.5; margin: 5px 0 7px; color: ${colors.text};`;
      text.textContent = item.text || '';
      body.appendChild(text);

      // Article links
      if (pages.length) {
        const links = document.createElement('div');
        links.style.cssText = `display: flex; flex-wrap: wrap; gap: 5px;`;
        pages.slice(0, 4).forEach(page => {
          const url = page.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent((page.title || '').replace(/ /g, '_'))}`;
          const a = document.createElement('a');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener';
          a.textContent = page.title || 'Article';
          a.style.cssText = `
            font-size: 11.5px; padding: 2px 8px; border-radius: 10px;
            background: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'};
            color: ${colors.accent}; text-decoration: none; white-space: nowrap;
            overflow: hidden; text-overflow: ellipsis; max-width: 160px; display: inline-block;
          `;
          a.addEventListener('mouseover', () => a.style.textDecoration = 'underline');
          a.addEventListener('mouseout', () => a.style.textDecoration = 'none');
          links.appendChild(a);
        });
        body.appendChild(links);
      }

      card.appendChild(body);
      list.appendChild(card);
    }
  }

  // Wire up tab buttons
  tabDefs.forEach(({ key }) => {
    tabEls[key].addEventListener('click', () => loadTab(key));
  });

  // Initial load
  applyTabStyles();
  loadTab(activeTab);

  // Theme change support
  ctx.onThemeChange((theme) => {
    ctx.mount.style.background = theme.colors.background;
    ctx.mount.style.color = theme.colors.text;
  });
}
