export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ──────────────────────────────────────────────
  const saved = ctx.state;
  let ccA = saved.ccA || 'US';
  let ccB = saved.ccB || 'GB';
  let year = saved.year || new Date().getFullYear();
  let vacDays = saved.vacDays || 3;

  // ── Styles ───────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #root {
      display: flex; flex-direction: column; height: 100%;
      background: ${colors.background}; color: ${colors.text};
      font-size: 13px; overflow: hidden;
    }
    /* ── Top bar ── */
    #topbar {
      display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
      padding: 7px 10px; border-bottom: 1px solid ${colors.grid};
      background: ${colors.background}; flex-shrink: 0;
    }
    #topbar label { font-size: 11px; opacity: .7; }
    #topbar input[type=text] {
      width: 42px; padding: 3px 5px; border-radius: 5px;
      border: 1px solid ${colors.grid}; background: ${dark ? '#ffffff18' : '#00000010'};
      color: ${colors.text}; font-size: 13px; text-transform: uppercase;
    }
    #topbar input[type=text]:focus { outline: none; border-color: ${colors.accent}; }
    .year-ctrl { display: flex; align-items: center; gap: 3px; margin-left: auto; }
    .year-btn {
      background: none; border: 1px solid ${colors.grid}; color: ${colors.text};
      border-radius: 5px; cursor: pointer; width: 24px; height: 24px; font-size: 14px;
      display: flex; align-items: center; justify-content: center;
    }
    .year-btn:hover { background: ${colors.accent}22; }
    #year-label { font-weight: 700; font-size: 14px; min-width: 38px; text-align: center; }
    /* ── Tabs ── */
    #tabs {
      display: flex; border-bottom: 1px solid ${colors.grid}; flex-shrink: 0;
      background: ${colors.background};
    }
    .tab {
      flex: 1; padding: 7px 4px; text-align: center; font-size: 12px; font-weight: 600;
      cursor: pointer; opacity: .55; border-bottom: 2px solid transparent;
      transition: opacity .15s;
    }
    .tab.active { opacity: 1; border-bottom-color: ${colors.accent}; }
    /* ── Main area ── */
    #main { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
    /* ── Countdown row ── */
    #countdown-row {
      display: flex; gap: 8px; padding: 8px 10px; flex-shrink: 0;
      border-bottom: 1px solid ${colors.grid};
    }
    .cdown {
      flex: 1; border-radius: 8px; padding: 7px 10px;
      background: ${dark ? '#ffffff0d' : '#0000000a'};
    }
    .cdown-label { font-size: 10px; opacity: .6; text-transform: uppercase; letter-spacing: .04em; }
    .cdown-days { font-size: 22px; font-weight: 800; color: ${colors.accent}; }
    .cdown-name { font-size: 12px; font-weight: 600; margin-top: 1px; }
    .cdown-date { font-size: 11px; opacity: .6; }
    /* ── Shared banner ── */
    #shared-banner {
      padding: 5px 10px; font-size: 11px; text-align: center;
      background: ${colors.accent}22; color: ${colors.accent};
      font-weight: 600; border-bottom: 1px solid ${colors.grid};
      flex-shrink: 0;
    }
    /* ── Two-column list ── */
    #cols { display: flex; flex: 1; overflow: hidden; }
    .col { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
    .col:first-child { border-right: 1px solid ${colors.grid}; }
    .col-head {
      padding: 5px 8px; font-size: 11px; font-weight: 700; letter-spacing: .04em;
      background: ${dark ? '#ffffff0a' : '#0000000a'}; flex-shrink: 0; text-align: center;
    }
    .holiday-list { flex: 1; overflow-y: auto; padding: 4px 0; }
    .hitem {
      display: flex; flex-direction: column; padding: 5px 8px;
      border-bottom: 1px solid ${colors.grid}22;
      border-left: 3px solid transparent;
    }
    .hitem.long-wknd { border-left-color: ${colors.up || '#22c55e'}; }
    .hitem.shared { border-left-color: ${colors.accent}; }
    .hitem.bridge { border-left-color: #f59e0b; }
    .hitem-date { font-size: 10px; opacity: .6; }
    .hitem-name { font-size: 12px; font-weight: 600; }
    .hitem-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 2px; }
    .tag {
      font-size: 9px; padding: 1px 4px; border-radius: 3px; font-weight: 600;
      text-transform: uppercase; letter-spacing: .03em;
    }
    .tag-lw { background: ${(colors.up || '#22c55e')}33; color: ${colors.up || '#22c55e'}; }
    .tag-shared { background: ${colors.accent}33; color: ${colors.accent}; }
    .tag-regional { background: ${dark ? '#ffffff22' : '#00000015'}; color: ${colors.text}; opacity: .8; }
    .tag-bridge { background: #f59e0b33; color: #f59e0b; }
    .err-msg {
      padding: 20px 12px; text-align: center; opacity: .7; font-size: 12px;
    }
    /* ── Year calendar grid ── */
    #cal-view {
      flex: 1; overflow-y: auto; padding: 8px;
      display: grid; gap: 8px;
      grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    }
    .month-block { }
    .month-title { font-size: 11px; font-weight: 700; margin-bottom: 3px; opacity: .8; }
    .day-grid {
      display: grid; grid-template-columns: repeat(7, 1fr); gap: 1px;
    }
    .dow-header { font-size: 8px; text-align: center; opacity: .45; padding: 1px 0; }
    .day-cell {
      font-size: 9px; text-align: center; padding: 2px 1px; border-radius: 3px;
      cursor: default; position: relative; min-width: 0;
    }
    .day-cell.today {
      outline: 1.5px solid ${colors.accent}; outline-offset: -1px;
    }
    .day-cell.holiday-a { background: ${colors.accent}55; font-weight: 700; }
    .day-cell.holiday-b { background: #a855f755; font-weight: 700; }
    .day-cell.holiday-both { background: #f59e0b66; font-weight: 700; }
    .day-cell.long-wknd-a { background: ${colors.accent}22; }
    .day-cell.long-wknd-b { background: #a855f722; }
    .day-cell.bridge-a { background: #f59e0b33; }
    .day-cell.bridge-b { background: #f59e0b33; }
    .day-cell.weekend { opacity: .5; }
    .day-cell.filler { opacity: 0; pointer-events: none; }
    .cal-legend {
      display: flex; gap: 10px; flex-wrap: wrap; padding: 5px 8px 0;
      font-size: 10px; flex-shrink: 0;
    }
    .leg { display: flex; align-items: center; gap: 3px; }
    .leg-dot { width: 10px; height: 10px; border-radius: 2px; flex-shrink: 0; }
    /* ── Bridge planner ── */
    #bridge-view { flex: 1; overflow-y: auto; padding: 8px; }
    .bridge-controls {
      display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap;
    }
    .bridge-controls label { font-size: 11px; opacity: .7; }
    .vac-btn {
      border: 1px solid ${colors.grid}; background: none; color: ${colors.text};
      border-radius: 5px; cursor: pointer; width: 24px; height: 24px; font-size: 15px;
      display: flex; align-items: center; justify-content: center;
    }
    .vac-btn:hover { background: ${colors.accent}22; }
    #vac-count { font-weight: 700; font-size: 16px; min-width: 20px; text-align: center; }
    .bridge-cc { font-size: 11px; opacity: .6; }
    .plan-card {
      border-radius: 8px; padding: 10px 12px; margin-bottom: 8px;
      background: ${dark ? '#ffffff0d' : '#0000000a'};
      border-left: 4px solid #f59e0b;
    }
    .plan-card h3 { font-size: 13px; font-weight: 700; margin-bottom: 4px; }
    .plan-days-off { font-size: 22px; font-weight: 800; color: #f59e0b; }
    .plan-vac-used { font-size: 11px; opacity: .7; margin-top: 2px; }
    .plan-dates { font-size: 11px; margin-top: 6px; opacity: .85; }
    .plan-breakdown { font-size: 10px; opacity: .6; margin-top: 4px; }
    .plan-chip {
      display: inline-block; margin: 2px 3px 0 0; padding: 1px 5px;
      border-radius: 3px; font-size: 10px; font-weight: 600;
    }
    .chip-hol { background: ${colors.accent}33; color: ${colors.accent}; }
    .chip-wknd { background: ${dark ? '#ffffff22' : '#00000015'}; }
    .chip-vac { background: #f59e0b33; color: #f59e0b; }
    .no-plan { padding: 20px; text-align: center; opacity: .6; font-size: 12px; }
    .section-title {
      font-size: 11px; font-weight: 700; opacity: .55; text-transform: uppercase;
      letter-spacing: .05em; margin: 8px 0 4px;
    }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'root';
  ctx.mount.appendChild(root);

  // ── DOM skeleton ─────────────────────────────────────────────────────────
  root.innerHTML = `
    <div id="topbar">
      <label>A</label>
      <input id="inp-a" type="text" maxlength="3" value="${ccA}" title="Country A code">
      <label style="margin-left:6px">B</label>
      <input id="inp-b" type="text" maxlength="3" value="${ccB}" title="Country B code">
      <div class="year-ctrl">
        <button class="year-btn" id="yr-prev">‹</button>
        <span id="year-label">${year}</span>
        <button class="year-btn" id="yr-next">›</button>
      </div>
    </div>
    <div id="tabs">
      <div class="tab active" data-tab="list">📋 Holidays</div>
      <div class="tab" data-tab="cal">📅 Year view</div>
      <div class="tab" data-tab="bridge">🌉 Bridge</div>
    </div>
    <div id="main">
      <div id="countdown-row"></div>
      <div id="shared-banner" style="display:none"></div>
      <div id="panel-list" style="display:flex;flex:1;overflow:hidden;flex-direction:column;">
        <div id="cols"><div class="col" id="col-a"></div><div class="col" id="col-b"></div></div>
      </div>
      <div id="panel-cal" style="display:none;flex:1;overflow:hidden;flex-direction:column;">
        <div class="cal-legend" id="cal-legend"></div>
        <div id="cal-view"></div>
      </div>
      <div id="panel-bridge" style="display:none;flex:1;overflow:hidden;flex-direction:column;">
        <div id="bridge-view"></div>
      </div>
    </div>
  `;

  const inpA = root.querySelector('#inp-a');
  const inpB = root.querySelector('#inp-b');
  const yearLabel = root.querySelector('#year-label');
  const cdRow = root.querySelector('#countdown-row');
  const sharedBanner = root.querySelector('#shared-banner');
  const colA = root.querySelector('#col-a');
  const colB = root.querySelector('#col-b');
  const calView = root.querySelector('#cal-view');
  const calLegend = root.querySelector('#cal-legend');
  const bridgeView = root.querySelector('#bridge-view');
  const panelList = root.querySelector('#panel-list');
  const panelCal = root.querySelector('#panel-cal');
  const panelBridge = root.querySelector('#panel-bridge');

  let activeTab = saved.tab || 'list';
  let dataA = [], dataB = [], longA = [], longB = [];
  let errA = null, errB = null;

  // ── Tab switching ────────────────────────────────────────────────────────
  function setTab(t) {
    activeTab = t;
    ctx.setState({ tab: t });
    root.querySelectorAll('.tab').forEach(el => el.classList.toggle('active', el.dataset.tab === t));
    panelList.style.display = t === 'list' ? 'flex' : 'none';
    panelCal.style.display = t === 'cal' ? 'flex' : 'none';
    panelBridge.style.display = t === 'bridge' ? 'flex' : 'none';
    // countdown visible on list+bridge only
    cdRow.style.display = t === 'cal' ? 'none' : '';
    sharedBanner.style.display = (t === 'list' && sharedBanner.dataset.visible === '1') ? '' : 'none';
    if (t === 'cal') renderCal();
    if (t === 'bridge') renderBridge();
  }
  root.querySelectorAll('.tab').forEach(el => el.addEventListener('click', () => setTab(el.dataset.tab)));

  // ── Helpers ──────────────────────────────────────────────────────────────
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };
  const today = todayStr();

  function dayOfWeek(dateStr) { return new Date(dateStr + 'T12:00:00Z').getUTCDay(); } // 0=Sun
  function addDays(dateStr, n) {
    const d = new Date(dateStr + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0,10);
  }
  function formatDate(dateStr) {
    const [y,m,d] = dateStr.split('-');
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const dow = dayOfWeek(dateStr);
    return `${days[dow]}, ${months[+m-1]} ${+d}`;
  }
  function daysUntil(dateStr) {
    const t = today.replace(/-/g,'');
    const d = dateStr.replace(/-/g,'');
    // simple diff using dates
    const a = new Date(today + 'T12:00:00Z'), b = new Date(dateStr + 'T12:00:00Z');
    return Math.round((b-a)/(1000*86400));
  }

  // ── Long-weekend set helpers ─────────────────────────────────────────────
  function buildLWSet(longWeekends) {
    const s = new Set();
    for (const lw of longWeekends) {
      let d = lw.startDate;
      while (d <= lw.endDate) { s.add(d); d = addDays(d, 1); }
    }
    return s;
  }

  // ── Fetch ────────────────────────────────────────────────────────────────
  async function fetchCountry(cc, yr) {
    const [hResp, lResp] = await Promise.all([
      ctx.data.http({ url: `https://date.nager.at/api/v3/PublicHolidays/${yr}/${cc.toUpperCase()}`, cacheSeconds: 300 }),
      ctx.data.http({ url: `https://date.nager.at/api/v3/LongWeekend/${yr}/${cc.toUpperCase()}`, cacheSeconds: 300 })
    ]);
    if (hResp.status === 404) throw new Error(`No data for '${cc.toUpperCase()}' — check the country code`);
    if (hResp.status !== 200) throw new Error(`Error ${hResp.status} fetching holidays for '${cc.toUpperCase()}'`);
    return { holidays: hResp.data || [], longWeekends: lResp.data || [] };
  }

  // ── Render countdown ─────────────────────────────────────────────────────
  function renderCountdown() {
    cdRow.innerHTML = '';
    [[ccA, dataA, errA, 'A'], [ccB, dataB, errB, 'B']].forEach(([cc, data, err, label]) => {
      const div = document.createElement('div');
      div.className = 'cdown';
      if (err) {
        div.innerHTML = `<div class="cdown-label">${cc.toUpperCase()} (${label})</div><div style="font-size:11px;opacity:.6;margin-top:4px">⚠️ ${err}</div>`;
      } else {
        const next = data.filter(h => h.date >= today).sort((a,b) => a.date < b.date ? -1 : 1)[0];
        if (!next) {
          div.innerHTML = `<div class="cdown-label">${cc.toUpperCase()} (${label})</div><div class="cdown-name" style="opacity:.6">No upcoming holidays</div>`;
        } else {
          const diff = daysUntil(next.date);
          div.innerHTML = `
            <div class="cdown-label">${cc.toUpperCase()} (${label})</div>
            <div class="cdown-days">${diff === 0 ? 'Today!' : diff === 1 ? 'Tomorrow' : diff + ' days'}</div>
            <div class="cdown-name">${next.localName}</div>
            <div class="cdown-date">${formatDate(next.date)}</div>`;
        }
      }
      cdRow.appendChild(div);
    });
  }

  // ── Shared holiday banner ────────────────────────────────────────────────
  function renderSharedBanner() {
    if (errA || errB) { sharedBanner.style.display = 'none'; sharedBanner.dataset.visible = '0'; return; }
    const setA = new Set(dataA.map(h => h.date));
    const shared = dataB.filter(h => setA.has(h.date));
    if (shared.length > 0) {
      sharedBanner.textContent = `🤝 ${shared.length} shared holiday${shared.length>1?'s':''} this year`;
      sharedBanner.dataset.visible = '1';
      if (activeTab === 'list') sharedBanner.style.display = '';
    } else {
      sharedBanner.style.display = 'none';
      sharedBanner.dataset.visible = '0';
    }
  }

  // ── Render holiday list column ───────────────────────────────────────────
  function renderCol(el, cc, data, err, otherData, lwSet) {
    el.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'col-head';
    head.textContent = cc.toUpperCase();
    el.appendChild(head);

    if (err) {
      el.innerHTML += `<div class="err-msg">⚠️ ${err}</div>`;
      return;
    }
    if (!data.length) {
      el.innerHTML += `<div class="err-msg">No holidays found</div>`;
      return;
    }

    const otherDates = new Set((otherData || []).map(h => h.date));
    const list = document.createElement('div');
    list.className = 'holiday-list';

    for (const h of data) {
      const inLW = lwSet.has(h.date);
      const isShared = otherDates.has(h.date);
      const isRegional = !h.global || (h.counties && h.counties.length > 0);

      const item = document.createElement('div');
      item.className = 'hitem' + (isShared ? ' shared' : inLW ? ' long-wknd' : '');

      const tags = [];
      if (isShared) tags.push(`<span class="tag tag-shared">🤝 shared</span>`);
      if (inLW) tags.push(`<span class="tag tag-lw">🟢 long weekend</span>`);
      if (isRegional) tags.push(`<span class="tag tag-regional">regional</span>`);

      item.innerHTML = `
        <div class="hitem-date">${formatDate(h.date)} · ${h.date}</div>
        <div class="hitem-name">${h.localName}</div>
        ${tags.length ? `<div class="hitem-tags">${tags.join('')}</div>` : ''}`;
      list.appendChild(item);
    }
    el.appendChild(list);
  }

  // ── Year calendar view ───────────────────────────────────────────────────
  function renderCal() {
    calView.innerHTML = '';
    calLegend.innerHTML = '';

    const setA = new Set(dataA.map(h => h.date));
    const setB = new Set(dataB.map(h => h.date));
    const lwSetA = buildLWSet(longA);
    const lwSetB = buildLWSet(longB);

    const DOW = ['Su','Mo','Tu','We','Th','Fr','Sa'];
    const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

    for (let m = 0; m < 12; m++) {
      const block = document.createElement('div');
      block.className = 'month-block';

      const title = document.createElement('div');
      title.className = 'month-title';
      title.textContent = MONTHS[m];
      block.appendChild(title);

      const grid = document.createElement('div');
      grid.className = 'day-grid';

      // DOW headers
      DOW.forEach(d => {
        const dh = document.createElement('div');
        dh.className = 'dow-header'; dh.textContent = d; grid.appendChild(dh);
      });

      // First day filler
      const firstDow = new Date(Date.UTC(year, m, 1)).getUTCDay();
      for (let i = 0; i < firstDow; i++) {
        const f = document.createElement('div'); f.className = 'day-cell filler'; f.textContent = ' '; grid.appendChild(f);
      }

      const daysInMonth = new Date(Date.UTC(year, m+1, 0)).getUTCDate();
      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${year}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
        const dow = new Date(dateStr + 'T12:00:00Z').getUTCDay();
        const isWknd = dow === 0 || dow === 6;
        const inA = setA.has(dateStr), inB = setB.has(dateStr);

        const cell = document.createElement('div');
        cell.className = 'day-cell';
        if (dateStr === today) cell.classList.add('today');
        if (inA && inB) cell.classList.add('holiday-both');
        else if (inA) cell.classList.add('holiday-a');
        else if (inB) cell.classList.add('holiday-b');
        else if (isWknd) cell.classList.add('weekend');
        else if (lwSetA.has(dateStr)) cell.classList.add('long-wknd-a');
        else if (lwSetB.has(dateStr)) cell.classList.add('long-wknd-b');

        cell.textContent = d;

        // Tooltip
        const tooltips = [];
        const aHol = dataA.find(h => h.date === dateStr);
        const bHol = dataB.find(h => h.date === dateStr);
        if (aHol) tooltips.push(`${ccA.toUpperCase()}: ${aHol.localName}`);
        if (bHol) tooltips.push(`${ccB.toUpperCase()}: ${bHol.localName}`);
        if (tooltips.length) cell.title = tooltips.join('\n');

        grid.appendChild(cell);
      }

      block.appendChild(grid);
      calView.appendChild(block);
    }

    // Legend
    const legendItems = [
      { color: `${colors.accent}55`, label: `${ccA.toUpperCase()} holiday` },
      { color: '#a855f755', label: `${ccB.toUpperCase()} holiday` },
      { color: '#f59e0b66', label: 'Both' },
      { color: `${colors.accent}22`, label: `${ccA.toUpperCase()} long wknd` },
      { color: '#a855f722', label: `${ccB.toUpperCase()} long wknd` },
    ];
    legendItems.forEach(({ color, label }) => {
      const leg = document.createElement('div'); leg.className = 'leg';
      leg.innerHTML = `<div class="leg-dot" style="background:${color}"></div><span>${label}</span>`;
      calLegend.appendChild(leg);
    });
  }

  // ── Bridge planner ───────────────────────────────────────────────────────
  function renderBridge() {
    bridgeView.innerHTML = '';

    // Controls
    const ctrl = document.createElement('div');
    ctrl.className = 'bridge-controls';
    ctrl.innerHTML = `
      <label>Vacation days to use:</label>
      <button class="vac-btn" id="vac-dec">−</button>
      <span id="vac-count">${vacDays}</span>
      <button class="vac-btn" id="vac-inc">+</button>
      <span class="bridge-cc">for each country</span>
    `;
    bridgeView.appendChild(ctrl);

    ctrl.querySelector('#vac-dec').onclick = () => {
      if (vacDays > 1) { vacDays--; ctx.setState({ vacDays }); renderBridge(); }
    };
    ctrl.querySelector('#vac-inc').onclick = () => {
      if (vacDays < 14) { vacDays++; ctx.setState({ vacDays }); renderBridge(); }
    };

    [[ccA, dataA, errA, longA], [ccB, dataB, errB, longB]].forEach(([cc, data, err, lw]) => {
      const sec = document.createElement('div');
      sec.className = 'section-title';
      sec.textContent = `${cc.toUpperCase()} — Best ${vacDays}-day bridges`;
      bridgeView.appendChild(sec);

      if (err) {
        const e = document.createElement('div'); e.className = 'no-plan';
        e.textContent = `⚠️ ${err}`; bridgeView.appendChild(e); return;
      }
      if (!data.length) {
        const e = document.createElement('div'); e.className = 'no-plan';
        e.textContent = 'No holiday data available.'; bridgeView.appendChild(e); return;
      }

      const plans = computeBridgePlans(data, vacDays, year);
      if (!plans.length) {
        const e = document.createElement('div'); e.className = 'no-plan';
        e.textContent = `No bridge opportunities found with ${vacDays} day${vacDays>1?'s':''} off.`;
        bridgeView.appendChild(e); return;
      }

      // Show top 3
      plans.slice(0, 3).forEach((plan, i) => {
        const card = document.createElement('div');
        card.className = 'plan-card';
        const range = `${formatDate(plan.start)} → ${formatDate(plan.end)}`;
        const chips = plan.segments.map(s => {
          if (s.type === 'holiday') return `<span class="plan-chip chip-hol">🎉 ${s.name}</span>`;
          if (s.type === 'weekend') return `<span class="plan-chip chip-wknd">🏖️ Weekend</span>`;
          return `<span class="plan-chip chip-vac">✈️ ${s.count} vacation day${s.count>1?'s':''}</span>`;
        }).join('');
        card.innerHTML = `
          <h3>#${i+1}: ${plan.totalDays}-day break</h3>
          <div class="plan-days-off">${plan.totalDays} days off</div>
          <div class="plan-vac-used">Uses ${plan.vacUsed} of your ${vacDays} vacation days</div>
          <div class="plan-dates">${range}</div>
          <div class="plan-breakdown">${chips}</div>`;
        bridgeView.appendChild(card);
      });
    });
  }

  // ── Bridge planning algorithm ────────────────────────────────────────────
  function computeBridgePlans(holidays, maxVac, yr) {
    const holSet = new Set(holidays.map(h => h.date));
    const holMap = {};
    holidays.forEach(h => { holMap[h.date] = h.localName; });

    function isWknd(dateStr) { const d = dayOfWeek(dateStr); return d === 0 || d === 6; }
    function isFree(dateStr) { return isWknd(dateStr) || holSet.has(dateStr); }

    // For each contiguous window ending/starting near a holiday or weekend,
    // try adding vacation days to bridge gaps and maximise total days.
    const plans = [];
    const seen = new Set();

    // Collect all "anchor" dates: holidays + adjacent weekends
    const anchors = new Set();
    for (const h of holidays) {
      for (let d = -7; d <= 7; d++) anchors.add(addDays(h.date, d));
    }

    for (const anchor of [...anchors].sort()) {
      if (!anchor.startsWith(String(yr))) continue;

      // Try extending backward and forward using up to maxVac vacation days
      // We do a BFS/greedy: keep expanding while vacation budget allows
      for (let startOffset = -maxVac; startOffset <= 0; startOffset++) {
        let start = addDays(anchor, startOffset);
        if (!start.startsWith(String(yr))) continue;
        let vacUsed = 0;
        let end = start;
        const segments = [];

        // Walk forward, consuming vacation days for working-day gaps
        let cur = start;
        let inBlock = false;
        let lastFreeEnd = null;

        // Expand end as far as possible without exceeding budget
        let blockStart = start;
        let pos = start;
        let vacBudget = maxVac;
        let totalFree = 0;
        let totalVac = 0;
        const dayList = [];

        // Gather a span of days starting at `start`
        while (true) {
          const free = isFree(pos);
          if (!free) {
            if (vacBudget <= 0) break;
            vacBudget--;
            totalVac++;
          } else {
            totalFree++;
          }
          dayList.push({ date: pos, free, holiday: holSet.has(pos), weekend: isWknd(pos) });
          pos = addDays(pos, 1);
          // Stop if we've gone 30 days without finding anything or run way past yr
          if (dayList.length > 30) break;
          if (pos > `${yr}-12-31`) break;
        }

        // Trim trailing vacation days (don't count if not followed by free day)
        while (dayList.length && !dayList[dayList.length-1].free) {
          const removed = dayList.pop();
          totalVac--;
          vacBudget++;
        }
        // Trim leading vacation days
        while (dayList.length && !dayList[0].free) {
          dayList.shift();
          totalVac--;
          vacBudget++;
        }

        const vacUsedFinal = totalVac;
        if (vacUsedFinal > maxVac) continue;
        if (!dayList.length) continue;
        const hasHoliday = dayList.some(d => d.holiday);
        if (!hasHoliday) continue; // must anchor on at least one holiday

        const spanStart = dayList[0].date;
        const spanEnd = dayList[dayList.length-1].date;
        const totalDays = dayList.length;
        if (totalDays < 3) continue;

        const key = `${spanStart}|${spanEnd}`;
        if (seen.has(key)) continue;
        seen.add(key);

        // Build segments
        const segs = [];
        let i = 0;
        while (i < dayList.length) {
          const d = dayList[i];
          if (d.holiday) {
            let j = i;
            while (j < dayList.length && dayList[j].holiday) j++;
            segs.push({ type: 'holiday', name: holMap[d.date] || 'Holiday', count: j-i });
            i = j;
          } else if (d.weekend) {
            let j = i;
            while (j < dayList.length && dayList[j].weekend && !dayList[j].holiday) j++;
            segs.push({ type: 'weekend', count: j-i });
            i = j;
          } else {
            let j = i;
            while (j < dayList.length && !dayList[j].free) j++;
            segs.push({ type: 'vac', count: j-i });
            i = j;
          }
        }

        plans.push({ start: spanStart, end: spanEnd, totalDays, vacUsed: vacUsedFinal, segments: segs });
      }
    }

    // Sort by (totalDays desc, vacUsed asc)
    plans.sort((a, b) => b.totalDays - a.totalDays || a.vacUsed - b.vacUsed);

    // Deduplicate overlapping spans (keep best)
    const deduped = [];
    for (const p of plans) {
      const overlaps = deduped.some(q => !(p.end < q.start || p.start > q.end));
      if (!overlaps) deduped.push(p);
      if (deduped.length >= 3) break;
    }
    return deduped;
  }

  // ── Main load ────────────────────────────────────────────────────────────
  async function load() {
    // Loading state
    cdRow.innerHTML = `<div class="cdown" style="flex:1;opacity:.5">Loading ${ccA.toUpperCase()}…</div><div class="cdown" style="flex:1;opacity:.5">Loading ${ccB.toUpperCase()}…</div>`;
    colA.innerHTML = `<div class="col-head">${ccA.toUpperCase()}</div><div class="err-msg">Loading…</div>`;
    colB.innerHTML = `<div class="col-head">${ccB.toUpperCase()}</div><div class="err-msg">Loading…</div>`;

    const [resA, resB] = await Promise.allSettled([
      fetchCountry(ccA, year),
      fetchCountry(ccB, year)
    ]);

    if (resA.status === 'fulfilled') {
      dataA = resA.value.holidays; longA = resA.value.longWeekends; errA = null;
    } else {
      dataA = []; longA = []; errA = resA.reason?.message || 'Unknown error';
    }
    if (resB.status === 'fulfilled') {
      dataB = resB.value.holidays; longB = resB.value.longWeekends; errB = null;
    } else {
      dataB = []; longB = []; errB = resB.reason?.message || 'Unknown error';
    }

    const lwSetA = buildLWSet(longA);
    const lwSetB = buildLWSet(longB);

    renderCountdown();
    renderSharedBanner();
    renderCol(colA, ccA, dataA, errA, dataB, lwSetA);
    renderCol(colB, ccB, dataB, errB, dataA, lwSetB);

    if (activeTab === 'cal') renderCal();
    if (activeTab === 'bridge') renderBridge();
  }

  // ── Year controls ────────────────────────────────────────────────────────
  root.querySelector('#yr-prev').onclick = () => { year--; yearLabel.textContent = year; ctx.setState({ year }); load(); };
  root.querySelector('#yr-next').onclick = () => { year++; yearLabel.textContent = year; ctx.setState({ year }); load(); };

  // ── Country input debounce ───────────────────────────────────────────────
  let debA, debB;
  inpA.addEventListener('input', () => {
    clearTimeout(debA);
    debA = setTimeout(() => { ccA = inpA.value.trim().toUpperCase(); if (ccA.length >= 2) { ctx.setState({ ccA }); load(); } }, 700);
  });
  inpA.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(debA); ccA = inpA.value.trim().toUpperCase(); ctx.setState({ ccA }); load(); } });
  inpB.addEventListener('input', () => {
    clearTimeout(debB);
    debB = setTimeout(() => { ccB = inpB.value.trim().toUpperCase(); if (ccB.length >= 2) { ctx.setState({ ccB }); load(); } }, 700);
  });
  inpB.addEventListener('keydown', e => { if (e.key === 'Enter') { clearTimeout(debB); ccB = inpB.value.trim().toUpperCase(); ctx.setState({ ccB }); load(); } });

  // ── Initial render ───────────────────────────────────────────────────────
  setTab(activeTab);
  await load();
}
