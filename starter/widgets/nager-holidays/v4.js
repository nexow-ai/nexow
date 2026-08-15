export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Restore persisted state ──────────────────────────────────────────────
  const saved = ctx.state;
  let ccA = saved.ccA || 'GB';
  let ccB = saved.ccB || 'US';
  let year = saved.year || new Date().getFullYear();

  // ── Root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box`;

  ctx.mount.innerHTML = `
    <style>
      * { box-sizing: border-box; }
      .toolbar { display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid ${colors.grid};flex-shrink:0;flex-wrap:wrap }
      .toolbar label { font-size:12px;opacity:.65;margin-right:2px }
      .cc-input { width:56px;padding:4px 6px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};font-size:14px;font-weight:600;text-transform:uppercase;letter-spacing:.05em;text-align:center }
      .year-btn { padding:4px 8px;border-radius:6px;border:1px solid ${colors.grid};background:${colors.background};color:${colors.text};cursor:pointer;font-size:14px }
      .year-display { font-size:15px;font-weight:700;min-width:44px;text-align:center }
      .columns { display:flex;flex:1;overflow:hidden;gap:0 }
      .col { flex:1;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid ${colors.grid} }
      .col:last-child { border-right:none }
      .col-head { padding:10px 14px 6px;border-bottom:1px solid ${colors.grid};flex-shrink:0 }
      .col-head h2 { margin:0 0 2px;font-size:16px;font-weight:700 }
      .col-head .sub { font-size:11px;opacity:.55 }
      .countdown-box { margin:8px 14px;padding:8px 12px;border-radius:8px;background:${dark?'rgba(255,255,255,.06)':'rgba(0,0,0,.04)'};font-size:12px }
      .countdown-box .cd-label { opacity:.6;margin-bottom:2px }
      .countdown-box .cd-name { font-weight:700;font-size:13px }
      .countdown-box .cd-days { font-size:20px;font-weight:800;color:${colors.accent} }
      .shared-banner { text-align:center;padding:6px 14px;font-size:12px;background:${dark?'rgba(255,210,0,.1)':'rgba(200,160,0,.1)'};color:${dark?'#ffd700':'#8a6a00'};border-bottom:1px solid ${colors.grid};flex-shrink:0 }
      .list { flex:1;overflow-y:auto;padding:6px 0 10px }
      .month-head { padding:8px 14px 3px;font-size:11px;font-weight:700;opacity:.45;letter-spacing:.08em;text-transform:uppercase;position:sticky;top:0;background:${colors.background};z-index:1 }
      .holiday-row { display:flex;align-items:flex-start;gap:8px;padding:5px 14px;border-left:3px solid transparent;transition:background .12s }
      .holiday-row:hover { background:${dark?'rgba(255,255,255,.05)':'rgba(0,0,0,.04)'} }
      .holiday-row.long { border-left-color:${colors.accent} }
      .holiday-row.past { opacity:.38 }
      .hdate { font-size:11px;opacity:.55;min-width:36px;padding-top:1px }
      .hday { font-size:10px;opacity:.4;min-width:26px;padding-top:2px }
      .hname { font-size:13px;font-weight:600;flex:1;line-height:1.3 }
      .badges { display:flex;gap:4px;flex-wrap:wrap;margin-top:2px }
      .badge { font-size:10px;padding:1px 5px;border-radius:4px;font-weight:600 }
      .badge.nationwide { background:${dark?'rgba(100,200,100,.2)':'rgba(0,140,0,.1)'};color:${dark?'#7fd87f':'#2a7a2a'} }
      .badge.regional { background:${dark?'rgba(180,140,255,.2)':'rgba(100,60,200,.1)'};color:${dark?'#c8aaff':'#5c3a8a'} }
      .badge.long-wknd { background:${dark?'rgba(255,160,50,.25)':'rgba(200,100,0,.12)'};color:${dark?'#ffb347':'#9a5200'} }
      .badge.shared { background:${dark?'rgba(255,215,0,.2)':'rgba(200,160,0,.1)'};color:${dark?'#ffd700':'#8a6a00'} }
      .empty-msg { padding:32px 20px;text-align:center;opacity:.5;font-size:14px }
      .loading-msg { padding:32px 20px;text-align:center;opacity:.5;font-size:14px }
      .error-msg { padding:20px;text-align:center;color:#e55;font-size:13px }
      input:focus { outline:2px solid ${colors.accent};outline-offset:1px }
    </style>

    <div class="toolbar">
      <label>Country A</label>
      <input class="cc-input" id="inA" value="${ccA}" maxlength="3" />
      <label>vs</label>
      <label>Country B</label>
      <input class="cc-input" id="inB" value="${ccB}" maxlength="3" />
      <div style="flex:1"></div>
      <button class="year-btn" id="prevY">‹</button>
      <span class="year-display" id="yearDisp">${year}</span>
      <button class="year-btn" id="nextY">›</button>
    </div>

    <div class="columns">
      <div class="col" id="colA">
        <div class="loading-msg">Loading…</div>
      </div>
      <div class="col" id="colB">
        <div class="loading-msg">Loading…</div>
      </div>
    </div>
  `;

  const inA = ctx.mount.querySelector('#inA');
  const inB = ctx.mount.querySelector('#inB');
  const prevY = ctx.mount.querySelector('#prevY');
  const nextY = ctx.mount.querySelector('#nextY');
  const yearDisp = ctx.mount.querySelector('#yearDisp');
  const colA = ctx.mount.querySelector('#colA');
  const colB = ctx.mount.querySelector('#colB');

  // ── Helpers ───────────────────────────────────────────────────────────────
  const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

  function isLongWeekend(dateStr) {
    const d = new Date(dateStr + 'T12:00:00');
    const dow = d.getDay();
    return dow === 1 || dow === 5; // Mon or Fri → adjacent to weekend
  }

  function daysBetween(dateStr) {
    const today = new Date(); today.setHours(0,0,0,0);
    const t = new Date(dateStr + 'T00:00:00');
    return Math.round((t - today) / 86400000);
  }

  function dedupe(holidays) {
    // Keep one entry per date+name combo (collapse regional duplicates)
    const seen = new Set();
    return holidays.filter(h => {
      const key = h.date + '|' + h.name;
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  }

  async function fetchHolidays(cc, yr) {
    const code = cc.trim().toUpperCase();
    if (!code || code.length < 2) return { error: 'Enter a 2-letter country code.' };
    const res = await ctx.data.http({ url: `https://date.nager.at/api/v3/PublicHolidays/${yr}/${code}`, cacheSeconds: 3600 });
    if (res.status === 404) return { error: `No data for "${code}" — check the country code is valid (e.g. GB, US, DE, FR).` };
    if (res.status !== 200) return { error: `Could not load data for "${code}" (HTTP ${res.status}).` };
    if (!Array.isArray(res.data) || res.data.length === 0) return { error: `No public holidays found for "${code}" in ${yr}.` };
    return { holidays: dedupe(res.data) };
  }

  function renderCol(col, cc, yr, holidays, sharedDates) {
    const today = new Date(); today.setHours(0,0,0,0);
    const todayStr = today.toISOString().slice(0,10);

    // Next upcoming holiday
    const upcoming = holidays.filter(h => h.date >= todayStr);
    const nextH = upcoming[0] || null;

    // Group by month
    const byMonth = {};
    for (const h of holidays) {
      const m = parseInt(h.date.slice(5,7)) - 1;
      if (!byMonth[m]) byMonth[m] = [];
      byMonth[m].push(h);
    }

    const longCount = holidays.filter(h => isLongWeekend(h.date)).length;

    let cdHTML = '';
    if (nextH) {
      const diff = daysBetween(nextH.date);
      const label = diff === 0 ? 'Today!' : diff === 1 ? 'Tomorrow' : `In ${diff} days`;
      cdHTML = `
        <div class="countdown-box">
          <div class="cd-label">Next holiday in ${cc.toUpperCase()}</div>
          <div class="cd-name">${nextH.name}</div>
          <div style="display:flex;align-items:baseline;gap:6px;margin-top:4px">
            <span class="cd-days">${diff === 0 ? '🎉' : diff}</span>
            <span style="font-size:12px;opacity:.7">${label} · ${nextH.date}</span>
          </div>
        </div>`;
    } else {
      cdHTML = `<div class="countdown-box"><div class="cd-label" style="opacity:.4">No upcoming holidays in ${yr}</div></div>`;
    }

    let listHTML = '';
    for (let m = 0; m < 12; m++) {
      const rows = byMonth[m];
      if (!rows) continue;
      listHTML += `<div class="month-head">${MONTHS[m]}</div>`;
      for (const h of rows) {
        const past = h.date < todayStr;
        const longWE = isLongWeekend(h.date);
        const shared = sharedDates.has(h.date);
        const d = new Date(h.date + 'T12:00:00');
        const dayName = DAYS[d.getDay()];
        const dayNum = d.getDate();

        let badges = '';
        if (h.global) badges += `<span class="badge nationwide">Nationwide</span>`;
        else badges += `<span class="badge regional">Regional</span>`;
        if (longWE) badges += `<span class="badge long-wknd">🏖 Long weekend</span>`;
        if (shared) badges += `<span class="badge shared">🤝 Shared</span>`;

        listHTML += `
          <div class="holiday-row${longWE?' long':''}${past?' past':''}">
            <div>
              <div class="hdate">${dayNum}</div>
              <div class="hday">${dayName}</div>
            </div>
            <div style="flex:1">
              <div class="hname">${h.name}${h.localName && h.localName !== h.name ? `<span style="font-size:11px;opacity:.55;font-weight:400"> · ${h.localName}</span>` : ''}</div>
              <div class="badges">${badges}</div>
            </div>
          </div>`;
      }
    }

    col.innerHTML = `
      <div class="col-head">
        <h2>${cc.toUpperCase()} — ${yr}</h2>
        <div class="sub">${holidays.length} holidays · ${longCount} long weekend${longCount !== 1 ? 's' : ''}</div>
      </div>
      ${cdHTML}
      <div class="list">${listHTML}</div>`;
  }

  async function load() {
    colA.innerHTML = `<div class="loading-msg">Loading…</div>`;
    colB.innerHTML = `<div class="loading-msg">Loading…</div>`;

    const [resA, resB] = await Promise.all([
      fetchHolidays(ccA, year),
      fetchHolidays(ccB, year)
    ]);

    // Work out shared dates (only when both have data)
    let sharedDates = new Set();
    if (resA.holidays && resB.holidays) {
      const datesA = new Set(resA.holidays.map(h => h.date));
      const datesB = new Set(resB.holidays.map(h => h.date));
      for (const d of datesA) { if (datesB.has(d)) sharedDates.add(d); }
    }

    // Render Column A
    if (resA.error) {
      colA.innerHTML = `
        <div class="col-head"><h2>${ccA.toUpperCase()} — ${year}</h2></div>
        <div class="error-msg">⚠️ ${resA.error}</div>`;
    } else {
      renderCol(colA, ccA, year, resA.holidays, sharedDates);
    }

    // Render Column B
    if (resB.error) {
      colB.innerHTML = `
        <div class="col-head"><h2>${ccB.toUpperCase()} — ${year}</h2></div>
        <div class="error-msg">⚠️ ${resB.error}</div>`;
    } else {
      renderCol(colB, ccB, year, resB.holidays, sharedDates);
    }

    // Shared banner between columns (inject into columns wrapper)
    const existingBanner = ctx.mount.querySelector('.shared-banner');
    if (existingBanner) existingBanner.remove();
    if (sharedDates.size > 0) {
      const names = [];
      if (resA.holidays) {
        for (const h of resA.holidays) {
          if (sharedDates.has(h.date)) names.push(h.name);
        }
      }
      const banner = document.createElement('div');
      banner.className = 'shared-banner';
      banner.style.cssText = `position:absolute;left:50%;transform:translateX(-50%);white-space:nowrap;border-radius:0 0 8px 8px;border:1px solid ${dark?'rgba(255,215,0,.25)':'rgba(200,160,0,.2)'};border-top:none;z-index:10;font-size:11px;padding:4px 12px`;
      banner.innerHTML = `🤝 ${sharedDates.size} shared holiday${sharedDates.size !== 1 ? 's' : ''}: ${[...sharedDates].slice(0,3).join(', ')}${sharedDates.size > 3 ? ' …' : ''}`;
      const colsEl = ctx.mount.querySelector('.columns');
      colsEl.style.position = 'relative';
      colsEl.appendChild(banner);
    }
  }

  // ── Events ────────────────────────────────────────────────────────────────
  function onCCChange(which, val) {
    const code = val.trim().toUpperCase().slice(0,3);
    if (which === 'A') ccA = code;
    else ccB = code;
    ctx.setState({ ccA, ccB, year });
    load();
  }

  let debounceA, debounceB;
  inA.addEventListener('input', e => {
    clearTimeout(debounceA);
    debounceA = setTimeout(() => onCCChange('A', e.target.value), 700);
  });
  inA.addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(debounceA); onCCChange('A', e.target.value); }
  });
  inB.addEventListener('input', e => {
    clearTimeout(debounceB);
    debounceB = setTimeout(() => onCCChange('B', e.target.value), 700);
  });
  inB.addEventListener('keydown', e => {
    if (e.key === 'Enter') { clearTimeout(debounceB); onCCChange('B', e.target.value); }
  });

  prevY.addEventListener('click', () => {
    year--;
    yearDisp.textContent = year;
    ctx.setState({ ccA, ccB, year });
    load();
  });
  nextY.addEventListener('click', () => {
    year++;
    yearDisp.textContent = year;
    ctx.setState({ ccA, ccB, year });
    load();
  });

  // ── Initial load ──────────────────────────────────────────────────────────
  await load();
}
