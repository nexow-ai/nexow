export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const year = new Date().getFullYear();

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }

    #hw-root {
      display: flex;
      flex-direction: column;
      height: 100%;
      background: ${colors.background};
      color: ${colors.text};
      font-family: system-ui, sans-serif;
      overflow: hidden;
    }

    #hw-header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 16px 10px;
      border-bottom: 1px solid ${dark ? '#ffffff18' : '#00000014'};
      flex-shrink: 0;
      flex-wrap: wrap;
    }

    #hw-title {
      font-size: 15px;
      font-weight: 600;
      white-space: nowrap;
    }

    #hw-select {
      flex: 1;
      min-width: 160px;
      max-width: 260px;
      padding: 5px 10px;
      border-radius: 8px;
      border: 1px solid ${dark ? '#ffffff30' : '#00000022'};
      background: ${dark ? '#ffffff10' : '#00000008'};
      color: ${colors.text};
      font-size: 13px;
      cursor: pointer;
      outline: none;
    }

    #hw-count {
      font-size: 12px;
      opacity: 0.55;
      margin-left: auto;
      white-space: nowrap;
    }

    #hw-body {
      display: flex;
      flex: 1;
      overflow: hidden;
      gap: 0;
    }

    /* ── Calendar ── */
    #hw-cal {
      flex: 1 1 55%;
      overflow-y: auto;
      padding: 12px 14px;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 10px;
      align-content: start;
    }

    .hw-month {
      background: ${dark ? '#ffffff08' : '#00000006'};
      border-radius: 10px;
      padding: 8px;
    }

    .hw-month-name {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: .06em;
      opacity: .55;
      margin-bottom: 5px;
      padding: 0 2px;
    }

    .hw-grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 1px;
    }

    .hw-dow {
      font-size: 9px;
      font-weight: 700;
      opacity: .4;
      text-align: center;
      padding: 2px 0;
      text-transform: uppercase;
    }

    .hw-day {
      aspect-ratio: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 10.5px;
      border-radius: 5px;
      cursor: default;
      position: relative;
      transition: background .1s;
    }

    .hw-day.holiday {
      background: ${colors.accent};
      color: #fff;
      font-weight: 700;
      cursor: pointer;
    }

    .hw-day.holiday.regional {
      background: transparent;
      color: ${colors.accent};
      border: 1.5px solid ${colors.accent};
      font-weight: 700;
    }

    .hw-day.today {
      outline: 2px solid ${colors.accent};
      outline-offset: -1px;
    }

    .hw-day.holiday:hover, .hw-day.holiday.regional:hover {
      opacity: .8;
    }

    /* ── List ── */
    #hw-list {
      flex: 0 0 42%;
      border-left: 1px solid ${dark ? '#ffffff14' : '#00000010'};
      overflow-y: auto;
      display: flex;
      flex-direction: column;
    }

    .hw-list-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 9px 14px;
      border-bottom: 1px solid ${dark ? '#ffffff0c' : '#00000009'};
      cursor: pointer;
      transition: background .1s;
    }

    .hw-list-item:hover, .hw-list-item.active {
      background: ${dark ? '#ffffff0e' : '#00000008'};
    }

    .hw-list-item.active {
      border-left: 3px solid ${colors.accent};
      padding-left: 11px;
    }

    .hw-list-date {
      font-size: 10px;
      font-weight: 700;
      opacity: .45;
      text-transform: uppercase;
      letter-spacing: .04em;
    }

    .hw-list-name {
      font-size: 13px;
      font-weight: 600;
      line-height: 1.25;
    }

    .hw-list-local {
      font-size: 11px;
      opacity: .55;
      font-style: italic;
    }

    .hw-badge {
      display: inline-block;
      font-size: 9.5px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 99px;
      margin-top: 2px;
    }

    .hw-badge.national {
      background: ${colors.accent}28;
      color: ${colors.accent};
    }

    .hw-badge.regional {
      background: ${dark ? '#ffffff14' : '#00000012'};
      color: ${colors.text};
      opacity: .7;
    }

    #hw-status {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100%;
      font-size: 14px;
      opacity: .5;
      padding: 24px;
      text-align: center;
    }

    .hw-tooltip {
      position: fixed;
      z-index: 999;
      background: ${dark ? '#1e1e2e' : '#fff'};
      color: ${colors.text};
      border: 1px solid ${dark ? '#ffffff22' : '#00000018'};
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 12px;
      pointer-events: none;
      box-shadow: 0 4px 16px #00000030;
      max-width: 220px;
      line-height: 1.45;
    }
  `;
  document.head.appendChild(style);

  // ── Root ──────────────────────────────────────────────────────────────────
  ctx.mount.innerHTML = '';
  const root = document.createElement('div');
  root.id = 'hw-root';
  ctx.mount.appendChild(root);

  // Header
  const header = document.createElement('div');
  header.id = 'hw-header';
  const title = document.createElement('div');
  title.id = 'hw-title';
  title.textContent = `Public Holidays ${year}`;

  const select = document.createElement('select');
  select.id = 'hw-select';
  const optPlaceholder = document.createElement('option');
  optPlaceholder.value = '';
  optPlaceholder.textContent = 'Loading countries…';
  optPlaceholder.disabled = true;
  select.appendChild(optPlaceholder);

  const countEl = document.createElement('div');
  countEl.id = 'hw-count';

  header.appendChild(title);
  header.appendChild(select);
  header.appendChild(countEl);
  root.appendChild(header);

  // Body
  const body = document.createElement('div');
  body.id = 'hw-body';

  const cal = document.createElement('div');
  cal.id = 'hw-cal';

  const list = document.createElement('div');
  list.id = 'hw-list';

  body.appendChild(cal);
  body.appendChild(list);
  root.appendChild(body);

  // Status helper
  function showStatus(msg) {
    cal.innerHTML = `<div id="hw-status">${msg}</div>`;
    list.innerHTML = '';
  }

  showStatus('Loading countries…');

  // ── Tooltip ───────────────────────────────────────────────────────────────
  const tooltip = document.createElement('div');
  tooltip.className = 'hw-tooltip';
  tooltip.style.display = 'none';
  document.body.appendChild(tooltip);
  ctx.onCleanup(() => tooltip.remove());

  function showTooltip(e, html) {
    tooltip.innerHTML = html;
    tooltip.style.display = 'block';
    moveTooltip(e);
  }
  function moveTooltip(e) {
    const x = e.clientX + 12, y = e.clientY + 12;
    tooltip.style.left = Math.min(x, window.innerWidth - 230) + 'px';
    tooltip.style.top = Math.min(y, window.innerHeight - 100) + 'px';
  }
  function hideTooltip() { tooltip.style.display = 'none'; }

  // ── Dates ─────────────────────────────────────────────────────────────────
  const todayStr = new Date().toISOString().slice(0, 10);
  const MONTHS = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  const DAYS_SHORT = ['Su','Mo','Tu','We','Th','Fr','Sa'];

  // ── Fetch countries ───────────────────────────────────────────────────────
  const countriesRes = await ctx.data.http({
    url: 'https://date.nager.at/api/v3/AvailableCountries',
    cacheSeconds: 300
  });

  if (countriesRes.status !== 200 || !Array.isArray(countriesRes.data)) {
    showStatus('Failed to load countries.');
    return;
  }

  const countries = countriesRes.data.sort((a, b) => a.name.localeCompare(b.name));

  // Populate select
  select.innerHTML = '';
  countries.forEach(c => {
    const o = document.createElement('option');
    o.value = c.countryCode;
    o.textContent = `${c.name} (${c.countryCode})`;
    select.appendChild(o);
  });

  // Restore or default to US
  const saved = ctx.state.countryCode || 'US';
  const savedExists = countries.some(c => c.countryCode === saved);
  select.value = savedExists ? saved : 'US';

  // ── Render calendar + list ────────────────────────────────────────────────
  let activeDate = null;

  async function loadHolidays(code) {
    showStatus('Loading holidays…');
    countEl.textContent = '';

    const res = await ctx.data.http({
      url: `https://date.nager.at/api/v3/PublicHolidays/${year}/${code}`,
      cacheSeconds: 300
    });

    if (res.status === 404) {
      showStatus(`No holiday data for <strong>${code}</strong>.`);
      return;
    }
    if (res.status !== 200 || !Array.isArray(res.data)) {
      showStatus(`Error loading holidays (HTTP ${res.status}).`);
      return;
    }

    const holidays = res.data;
    const byDate = {};
    holidays.forEach(h => { byDate[h.date] = h; });

    countEl.textContent = `${holidays.length} holiday${holidays.length !== 1 ? 's' : ''}`;

    // ── Calendar ──
    cal.innerHTML = '';

    for (let m = 0; m < 12; m++) {
      const monthDiv = document.createElement('div');
      monthDiv.className = 'hw-month';

      const nameEl = document.createElement('div');
      nameEl.className = 'hw-month-name';
      nameEl.textContent = MONTHS[m];
      monthDiv.appendChild(nameEl);

      const grid = document.createElement('div');
      grid.className = 'hw-grid';

      // Day-of-week headers
      DAYS_SHORT.forEach(d => {
        const dow = document.createElement('div');
        dow.className = 'hw-dow';
        dow.textContent = d;
        grid.appendChild(dow);
      });

      // Blank cells before 1st
      const firstDay = new Date(year, m, 1).getDay();
      for (let i = 0; i < firstDay; i++) {
        const blank = document.createElement('div');
        grid.appendChild(blank);
      }

      // Day cells
      const daysInMonth = new Date(year, m + 1, 0).getDate();
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        const cell = document.createElement('div');
        cell.className = 'hw-day';
        cell.textContent = d;

        if (dateStr === todayStr) cell.classList.add('today');

        const h = byDate[dateStr];
        if (h) {
          const isNational = h.global && (!h.counties || h.counties.length === 0);
          cell.classList.add('holiday');
          if (!isNational) cell.classList.add('regional');

          cell.addEventListener('mouseenter', e => {
            const scope = isNational ? '🌍 Nationwide' : `📍 Regional`;
            showTooltip(e, `<strong>${h.name}</strong><br>${dateStr}<br>${scope}`);
          });
          cell.addEventListener('mousemove', moveTooltip);
          cell.addEventListener('mouseleave', hideTooltip);

          cell.addEventListener('click', () => {
            activeDate = dateStr;
            highlightListItem(dateStr);
          });
        }

        grid.appendChild(cell);
      }

      monthDiv.appendChild(grid);
      cal.appendChild(monthDiv);
    }

    // ── List ──
    list.innerHTML = '';

    if (holidays.length === 0) {
      list.innerHTML = `<div id="hw-status">No holidays found.</div>`;
      return;
    }

    const sorted = [...holidays].sort((a, b) => a.date.localeCompare(b.date));
    sorted.forEach(h => {
      const isNational = h.global && (!h.counties || h.counties.length === 0);
      const dateObj = new Date(h.date + 'T00:00:00');
      const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
      const displayDate = dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

      const item = document.createElement('div');
      item.className = 'hw-list-item';
      item.dataset.date = h.date;

      const dateEl = document.createElement('div');
      dateEl.className = 'hw-list-date';
      dateEl.textContent = `${displayDate} · ${dayName}`;

      const nameEl = document.createElement('div');
      nameEl.className = 'hw-list-name';
      nameEl.textContent = h.name;

      item.appendChild(dateEl);
      item.appendChild(nameEl);

      if (h.localName && h.localName !== h.name) {
        const localEl = document.createElement('div');
        localEl.className = 'hw-list-local';
        localEl.textContent = h.localName;
        item.appendChild(localEl);
      }

      const badge = document.createElement('span');
      badge.className = `hw-badge ${isNational ? 'national' : 'regional'}`;
      badge.textContent = isNational ? 'Nationwide' : 'Regional';
      item.appendChild(badge);

      if (!isNational && h.counties && h.counties.length) {
        const regEl = document.createElement('div');
        regEl.style.cssText = 'font-size:10px;opacity:.45;margin-top:1px;';
        regEl.textContent = h.counties.join(', ');
        item.appendChild(regEl);
      }

      item.addEventListener('click', () => {
        activeDate = h.date;
        highlightListItem(h.date);
        scrollCalTo(h.date);
      });

      list.appendChild(item);
    });

    // Auto-highlight today's or next upcoming holiday
    const upcoming = sorted.find(h => h.date >= todayStr);
    if (upcoming) {
      activeDate = upcoming.date;
      highlightListItem(upcoming.date);
      // Scroll list to it
      setTimeout(() => {
        const el = list.querySelector(`[data-date="${upcoming.date}"]`);
        if (el) el.scrollIntoView({ block: 'nearest' });
      }, 50);
    }
  }

  function highlightListItem(dateStr) {
    list.querySelectorAll('.hw-list-item').forEach(el => {
      el.classList.toggle('active', el.dataset.date === dateStr);
    });
  }

  function scrollCalTo(dateStr) {
    const parts = dateStr.split('-');
    const monthIdx = parseInt(parts[1], 10) - 1;
    const monthDivs = cal.querySelectorAll('.hw-month');
    if (monthDivs[monthIdx]) {
      monthDivs[monthIdx].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  // ── Country change ────────────────────────────────────────────────────────
  select.addEventListener('change', () => {
    const code = select.value;
    ctx.setState({ countryCode: code });
    loadHolidays(code);
  });

  // Initial load
  await loadHolidays(select.value);

  ctx.onCleanup(() => { style.remove(); });
}
