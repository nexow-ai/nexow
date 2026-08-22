export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const year = new Date().getFullYear();

  // ── helpers ──────────────────────────────────────────────────────────────
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  };

  const pad2 = n => String(n).padStart(2,'0');
  const dateStr = d => `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;

  const dayOfWeek = s => { // 0=Sun,6=Sat without timezone issues
    const [y,m,d] = s.split('-').map(Number);
    return new Date(y,m-1,d).getDay();
  };

  const addDays = (s, n) => {
    const [y,m,d] = s.split('-').map(Number);
    const dt = new Date(y,m-1,d);
    dt.setDate(dt.getDate() + n);
    return dateStr(dt);
  };

  const diffDays = (a, b) => { // b - a in days
    const [ay,am,ad] = a.split('-').map(Number);
    const [by,bm,bd] = b.split('-').map(Number);
    return Math.round((new Date(by,bm-1,bd) - new Date(ay,am-1,ad)) / 86400000);
  };

  const fmtDate = s => {
    const [y,m,d] = s.split('-').map(Number);
    return new Date(y,m-1,d).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' });
  };

  const monthName = m => new Date(year,m,1).toLocaleString(undefined,{month:'long'});

  // ── root layout ──────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};overflow:auto;height:100%;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .hw-wrap{display:flex;flex-direction:column;min-height:100%;padding:12px 14px 20px;box-sizing:border-box;gap:12px}
      .hw-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      select.hw-sel{background:${colors.grid};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:5px 10px;font-size:14px;cursor:pointer}
      .hw-countdown{background:${colors.accent};color:#fff;border-radius:10px;padding:12px 16px;display:flex;flex-direction:column;gap:2px}
      .hw-countdown .lbl{font-size:11px;font-weight:600;text-transform:uppercase;opacity:.85}
      .hw-countdown .name{font-size:15px;font-weight:700}
      .hw-countdown .sub{font-size:13px;opacity:.9}
      .hw-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
      .hw-month{background:${dark?'#1a1a2e':'#f5f6fa'};border-radius:10px;padding:10px}
      .hw-month-title{font-size:12px;font-weight:700;text-transform:uppercase;opacity:.6;margin-bottom:6px;letter-spacing:.5px}
      .hw-cal{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
      .hw-day-hd{font-size:10px;font-weight:600;text-align:center;opacity:.5;padding:2px 0}
      .hw-day{font-size:11px;text-align:center;padding:3px 1px;border-radius:4px;position:relative;cursor:default;line-height:1.3}
      .hw-day.holiday{background:${colors.accent};color:#fff;font-weight:700;border-radius:4px}
      .hw-day.long-wknd{outline:2px solid ${colors.up};outline-offset:-1px}
      .hw-day.today{box-shadow:0 0 0 2px ${colors.text} inset}
      .hw-day.other-month{opacity:.25}
      .hw-day.weekend{background:${dark?'rgba(255,255,255,.06)':'rgba(0,0,0,.06)'}}
      .hw-list-section{background:${dark?'#1a1a2e':'#f5f6fa'};border-radius:10px;padding:12px 14px}
      .hw-list-title{font-size:12px;font-weight:700;text-transform:uppercase;opacity:.6;margin-bottom:8px;letter-spacing:.5px}
      .hw-row{display:flex;align-items:flex-start;gap:10px;padding:7px 0;border-bottom:1px solid ${colors.grid}}
      .hw-row:last-child{border-bottom:none}
      .hw-row.past{opacity:.45}
      .hw-badge{min-width:38px;height:38px;border-radius:8px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:700;font-size:11px;flex-shrink:0}
      .hw-badge.future{background:${colors.accent};color:#fff}
      .hw-badge.past-b{background:${colors.grid};color:${colors.text};opacity:.7}
      .hw-badge.long-b{outline:2px solid ${colors.up};outline-offset:-2px}
      .hw-info{flex:1;min-width:0}
      .hw-info .hname{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .hw-info .hmeta{font-size:11px;opacity:.6;margin-top:1px}
      .hw-lw-tag{font-size:10px;font-weight:700;background:${colors.up};color:#fff;border-radius:4px;padding:1px 5px;margin-left:5px;vertical-align:middle}
      .hw-loading{padding:40px;text-align:center;opacity:.6}
      .hw-err{padding:20px;color:${colors.down}}
    </style>
    <div class="hw-wrap">
      <div class="hw-top">
        <select class="hw-sel" id="hw-country"></select>
        <span style="font-size:13px;opacity:.5">${year} Public Holidays</span>
      </div>
      <div id="hw-body"><div class="hw-loading">Loading countries…</div></div>
    </div>`;

  const sel = ctx.mount.querySelector('#hw-country');
  const body = ctx.mount.querySelector('#hw-body');

  // ── load countries ────────────────────────────────────────────────────────
  const countriesRes = await ctx.data.http({ url:'https://date.nager.at/api/v3/AvailableCountries', cacheSeconds:300 });
  if (countriesRes.status !== 200) {
    body.innerHTML = `<div class="hw-err">Failed to load countries (${countriesRes.status})</div>`;
    return;
  }
  const countries = countriesRes.data.sort((a,b)=>a.name.localeCompare(b.name));
  const saved = ctx.state.country || 'US';
  countries.forEach(c => {
    const o = document.createElement('option');
    o.value = c.countryCode; o.textContent = `${c.name} (${c.countryCode})`;
    if (c.countryCode === saved) o.selected = true;
    sel.appendChild(o);
  });

  // ── main loader ───────────────────────────────────────────────────────────
  async function load(cc) {
    ctx.setState({ country: cc });
    body.innerHTML = '<div class="hw-loading">Loading holidays…</div>';

    const [holRes, lwRes] = await Promise.all([
      ctx.data.http({ url:`https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`, cacheSeconds:300 }),
      ctx.data.http({ url:`https://date.nager.at/api/v3/LongWeekend/${year}/${cc}`, cacheSeconds:300 })
    ]);

    if (holRes.status !== 200) {
      body.innerHTML = `<div class="hw-err">No holiday data for ${cc} (${holRes.status})</div>`;
      return;
    }

    const holidays = holRes.data || [];
    const longWeekends = (lwRes.status === 200 ? lwRes.data : []) || [];

    // build a set of all long-weekend date strings
    const lwDates = new Set();
    longWeekends.forEach(lw => {
      let cur = lw.startDate;
      while (cur <= lw.endDate) { lwDates.add(cur); cur = addDays(cur,1); }
    });

    // set of holiday date strings
    const holMap = {};
    holidays.forEach(h => { holMap[h.date] = h; });

    const today = todayStr();

    // ── countdown ─────────────────────────────────────────────────────────
    const upcoming = holidays.filter(h => h.date >= today).sort((a,b)=>a.date.localeCompare(b.date));
    let countdownHtml = '';
    if (upcoming.length) {
      const next = upcoming[0];
      const days = diffDays(today, next.date);
      const isLW = lwDates.has(next.date);
      const lwLabel = isLW ? ` <span style="font-size:11px;background:rgba(255,255,255,.25);border-radius:4px;padding:1px 6px;">🏖 Long weekend</span>` : '';
      const daysLabel = days === 0 ? 'Today!' : days === 1 ? 'Tomorrow' : `In ${days} days`;
      countdownHtml = `
        <div class="hw-countdown">
          <span class="lbl">Next public holiday</span>
          <span class="name">${next.name}${next.global===false||next.counties?' <span style="font-size:11px;opacity:.8">(regional)</span>':''}${lwLabel}</span>
          <span class="sub">${fmtDate(next.date)} &nbsp;·&nbsp; ${daysLabel}</span>
        </div>`;
    }

    // ── calendar grid ─────────────────────────────────────────────────────
    const DAY_HEADS = ['Su','Mo','Tu','We','Th','Fr','Sa'];
    let calHtml = '<div class="hw-grid">';
    for (let m = 0; m < 12; m++) {
      const firstDay = new Date(year, m, 1).getDay(); // 0=Sun
      const daysInMonth = new Date(year, m+1, 0).getDate();
      calHtml += `<div class="hw-month"><div class="hw-month-title">${monthName(m)}</div><div class="hw-cal">`;
      DAY_HEADS.forEach(h => { calHtml += `<div class="hw-day-hd">${h}</div>`; });
      // leading blanks
      for (let i = 0; i < firstDay; i++) calHtml += '<div></div>';
      for (let d = 1; d <= daysInMonth; d++) {
        const ds = `${year}-${pad2(m+1)}-${pad2(d)}`;
        const dow = (firstDay + d - 1) % 7;
        const isWknd = dow === 0 || dow === 6;
        const isHol = !!holMap[ds];
        const isLW = lwDates.has(ds);
        const isToday = ds === today;
        let cls = 'hw-day';
        if (isWknd && !isHol) cls += ' weekend';
        if (isHol) cls += ' holiday';
        if (isLW) cls += ' long-wknd';
        if (isToday) cls += ' today';
        const title = isHol ? holMap[ds].name : '';
        calHtml += `<div class="${cls}" title="${title}">${d}</div>`;
      }
      calHtml += '</div></div>';
    }
    calHtml += '</div>';

    // ── holiday list ──────────────────────────────────────────────────────
    let listHtml = '<div class="hw-list-section"><div class="hw-list-title">All Holidays</div>';
    if (!holidays.length) {
      listHtml += '<div style="opacity:.5;font-size:13px">No holidays found.</div>';
    } else {
      holidays.forEach(h => {
        const past = h.date < today;
        const isLW = lwDates.has(h.date);
        const nationwide = h.global !== false && !h.counties;
        const dow = dayOfWeek(h.date);
        const dowName = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dow];
        const mon = h.date.slice(5,7);
        const day = h.date.slice(8,10);
        listHtml += `
          <div class="hw-row${past?' past':''}">
            <div class="hw-badge ${past?'past-b':'future'}${isLW?' long-b':''}">
              <span>${monthName(parseInt(mon)-1).slice(0,3)}</span>
              <span style="font-size:14px">${day}</span>
            </div>
            <div class="hw-info">
              <div class="hname">${h.localName !== h.name ? h.localName + ' / ' + h.name : h.name}${isLW?'<span class="hw-lw-tag">🏖 LW</span>':''}</div>
              <div class="hmeta">${dowName} &nbsp;·&nbsp; ${nationwide ? '🌍 Nationwide' : '📍 Regional'}</div>
            </div>
          </div>`;
      });
    }
    listHtml += '</div>';

    // ── legend ─────────────────────────────────────────────────────────────
    const legendHtml = `
      <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:11px;opacity:.7;padding:0 2px">
        <span><span style="display:inline-block;width:12px;height:12px;border-radius:3px;background:${colors.accent};vertical-align:middle"></span> Holiday</span>
        <span><span style="display:inline-block;width:12px;height:12px;border-radius:3px;outline:2px solid ${colors.up};vertical-align:middle"></span> Long weekend</span>
        <span><span style="display:inline-block;width:12px;height:12px;border-radius:3px;box-shadow:0 0 0 2px ${colors.text} inset;vertical-align:middle"></span> Today</span>
      </div>`;

    body.innerHTML = countdownHtml + legendHtml + calHtml + listHtml;
  }

  sel.addEventListener('change', () => load(sel.value));
  await load(saved);
}
