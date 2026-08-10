export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // Restore persisted state
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const defaultDate = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const savedTab  = ctx.state.tab  || 'events';
  const savedDate = ctx.state.date || defaultDate;

  let currentTab  = savedTab;
  let currentDate = savedDate; // MM-DD

  // ── Styles ──────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    :host, body { background: transparent; }

    #wd-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      font-family: system-ui, sans-serif;
      color: ${colors.text};
      background: ${colors.background};
      overflow: hidden;
    }

    /* ── header ── */
    #wd-header {
      padding: 12px 14px 0;
      flex-shrink: 0;
    }
    #wd-title-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 10px;
    }
    #wd-title {
      font-size: 15px;
      font-weight: 700;
      white-space: nowrap;
    }
    #wd-date-picker {
      background: ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'};
      border-radius: 6px;
      color: ${colors.text};
      font-size: 13px;
      padding: 4px 8px;
      cursor: pointer;
      outline: none;
    }
    #wd-date-picker:focus {
      border-color: ${colors.accent};
    }

    /* ── tabs ── */
    #wd-tabs {
      display: flex;
      gap: 4px;
      padding-bottom: 10px;
    }
    .wd-tab {
      flex: 1;
      padding: 6px 4px;
      border: none;
      border-radius: 6px;
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'};
      color: ${colors.text};
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      opacity: 0.6;
      transition: all 0.15s;
    }
    .wd-tab.active {
      background: ${colors.accent};
      color: #fff;
      opacity: 1;
    }
    .wd-tab:hover:not(.active) { opacity: 1; }

    /* ── scroll list ── */
    #wd-list {
      flex: 1;
      overflow-y: auto;
      padding: 4px 14px 14px;
      scrollbar-width: thin;
      scrollbar-color: ${dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.15)'} transparent;
    }

    /* ── card ── */
    .wd-card {
      display: grid;
      grid-template-columns: 70px 1fr;
      grid-template-rows: auto;
      gap: 10px;
      padding: 12px 0;
      border-bottom: 1px solid ${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'};
      align-items: start;
    }
    .wd-card:last-child { border-bottom: none; }

    /* image cell — always 70×70, keeps layout stable */
    .wd-img-cell {
      width: 70px;
      height: 70px;
      border-radius: 8px;
      overflow: hidden;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      background: ${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'};
      font-size: 28px;
      line-height: 1;
    }
    .wd-img-cell img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    /* text cell */
    .wd-text-cell { min-width: 0; }
    .wd-year {
      font-size: 12px;
      font-weight: 800;
      color: ${colors.accent};
      letter-spacing: 0.04em;
      margin-bottom: 3px;
    }
    .wd-desc {
      font-size: 13px;
      line-height: 1.45;
      color: ${colors.text};
      margin-bottom: 6px;
      overflow: hidden;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 4;
    }
    .wd-links {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .wd-link {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 20px;
      background: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'};
      color: ${colors.text};
      text-decoration: none;
      white-space: nowrap;
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0.8;
      transition: opacity 0.1s;
    }
    .wd-link:hover { opacity: 1; text-decoration: underline; }

    /* states */
    #wd-state {
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      font-size: 14px;
      opacity: 0.6;
      text-align: center;
    }
  `;
  document.head.appendChild(style);

  // ── DOM skeleton ─────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'wd-root';

  const header = document.createElement('div');
  header.id = 'wd-header';

  const titleRow = document.createElement('div');
  titleRow.id = 'wd-title-row';

  const title = document.createElement('div');
  title.id = 'wd-title';
  title.textContent = '📅 On This Day';

  // Date picker — input[type=date] but we only care about MM-DD
  const datePicker = document.createElement('input');
  datePicker.type = 'date';
  datePicker.id = 'wd-date-picker';
  // Set value to current year + saved MM-DD so the picker renders a valid date
  const [mm, dd] = currentDate.split('-');
  datePicker.value = `${now.getFullYear()}-${mm}-${dd}`;

  titleRow.appendChild(title);
  titleRow.appendChild(datePicker);

  const tabs = document.createElement('div');
  tabs.id = 'wd-tabs';

  const TAB_DEFS = [
    { id: 'events',  label: '⚡ Events'  },
    { id: 'births',  label: '🐣 Births'  },
    { id: 'deaths',  label: '✝ Deaths'  },
  ];

  const tabEls = {};
  TAB_DEFS.forEach(({ id, label }) => {
    const btn = document.createElement('button');
    btn.className = 'wd-tab' + (id === currentTab ? ' active' : '');
    btn.textContent = label;
    btn.dataset.tab = id;
    tabs.appendChild(btn);
    tabEls[id] = btn;
  });

  header.appendChild(titleRow);
  header.appendChild(tabs);

  // Content area (list or state message)
  const listEl  = document.createElement('div');  listEl.id  = 'wd-list';
  const stateEl = document.createElement('div');  stateEl.id = 'wd-state';

  root.appendChild(header);
  root.appendChild(listEl);
  root.appendChild(stateEl);
  ctx.mount.appendChild(root);

  // ── helpers ──────────────────────────────────────────────────────────────
  function showState(msg) {
    listEl.style.display  = 'none';
    stateEl.style.display = 'flex';
    stateEl.textContent   = msg;
  }
  function showList() {
    stateEl.style.display = 'none';
    listEl.style.display  = 'block';
  }

  // emoji fallback per tab
  const EMOJI = { events: '⚡', births: '🐣', deaths: '✝️' };

  async function fetchThumbnail(pages) {
    // Find first page with a thumbnail
    for (const p of (pages || [])) {
      if (p.thumbnail?.source) return p.thumbnail.source;
    }
    return null;
  }

  function makeCard(item, tab) {
    const card = document.createElement('div');
    card.className = 'wd-card';

    // ── image cell (fixed 70×70 always) ──
    const imgCell = document.createElement('div');
    imgCell.className = 'wd-img-cell';

    const thumb = item._thumb;
    if (thumb) {
      const img = document.createElement('img');
      img.src = ctx.image(thumb);
      img.alt = '';
      imgCell.appendChild(img);
    } else {
      imgCell.textContent = EMOJI[tab] || '📅';
    }

    // ── text cell ──
    const textCell = document.createElement('div');
    textCell.className = 'wd-text-cell';

    const yearEl = document.createElement('div');
    yearEl.className = 'wd-year';
    yearEl.textContent = item.year != null ? item.year : '?';

    const desc = document.createElement('div');
    desc.className = 'wd-desc';
    desc.textContent = item.text || '';

    const links = document.createElement('div');
    links.className = 'wd-links';
    (item.pages || []).slice(0, 4).forEach(p => {
      const url = p.content_urls?.desktop?.page;
      if (!url) return;
      const a = document.createElement('a');
      a.className = 'wd-link';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = p.title || 'Article';
      links.appendChild(a);
    });

    textCell.appendChild(yearEl);
    textCell.appendChild(desc);
    textCell.appendChild(links);

    card.appendChild(imgCell);
    card.appendChild(textCell);
    return card;
  }

  async function load() {
    showState('Loading…');
    const [m, d] = currentDate.split('-');
    const url = `https://en.wikipedia.org/api/rest_v1/feed/onthisday/${currentTab}/${m}/${d}`;

    const res = await ctx.data.http({ url, cacheSeconds: 3600 });
    if (res.status !== 200) {
      showState(`Error ${res.status} — could not load Wikipedia feed.`);
      return;
    }

    const raw = res.data?.[currentTab] || [];
    if (!raw.length) {
      showState(`No ${currentTab} found for this date.`);
      return;
    }

    // Sort by year ascending, annotate with thumbnail from first page that has one
    const items = raw
      .slice()
      .sort((a, b) => (a.year ?? 0) - (b.year ?? 0))
      .map(item => ({
        ...item,
        _thumb: (() => {
          for (const p of (item.pages || [])) {
            if (p.thumbnail?.source) return p.thumbnail.source;
          }
          return null;
        })()
      }));

    listEl.innerHTML = '';
    items.forEach(item => listEl.appendChild(makeCard(item, currentTab)));
    showList();
  }

  // ── event listeners ───────────────────────────────────────────────────────
  tabs.addEventListener('click', e => {
    const btn = e.target.closest('.wd-tab');
    if (!btn || btn.dataset.tab === currentTab) return;
    tabEls[currentTab].classList.remove('active');
    currentTab = btn.dataset.tab;
    tabEls[currentTab].classList.add('active');
    ctx.setState({ tab: currentTab });
    load();
  });

  datePicker.addEventListener('change', () => {
    const val = datePicker.value; // YYYY-MM-DD
    if (!val) return;
    const parts = val.split('-');
    currentDate = `${parts[1]}-${parts[2]}`; // MM-DD
    ctx.setState({ date: currentDate });
    load();
  });

  ctx.onCleanup(() => {
    style.remove();
    root.remove();
  });

  await load();
}
