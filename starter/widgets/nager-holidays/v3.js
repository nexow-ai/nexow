export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const year = new Date().getFullYear();

  // ── Persisted state ──────────────────────────────────────────────
  let cc1 = ctx.state.cc1 || 'US';
  let cc2 = ctx.state.cc2 || 'GB';

  // ── Root layout ──────────────────────────────────────────────────
  ctx.mount.style.cssText = `font-family:system-ui,sans-serif;background:${colors.background};color:${colors.text};display:flex;flex-direction:column;height:100%;overflow:hidden;box-sizing:border-box;`;

  ctx.mount.innerHTML = `
    <style>
      .hw-root *{box-sizing:border-box;}
      .hw-header{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 12px 6px;border-bottom:1px solid ${colors.grid};}
      .hw-header select{background:${dark?'#2a2a2a':'#f0f0f0'};color:${colors.text};border:1px solid ${colors.grid};border-radius:6px;padding:4px 8px;font-size:13px;cursor:pointer;}
      .hw-header label{font-size:12px;opacity:.7;}
      .hw-countdown{display:flex;gap:12px;padding:8px 12px;border-bottom:1px solid ${colors.grid};flex-wrap:wrap;}
      .hw-cd-box{flex:1;min-width:180px;border-radius:8px;padding:8px 12px;background:${dark?'#1e2a1e':'#f0faf0'};border:1px solid ${colors.grid};}
      .hw-cd-flag{font-size:15px;font-weight:700;margin-bottom:2px;}
      .hw-cd-name{font-size:12px;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .hw-cd-days{font-size:22px;font-weight:800;color:${colors.accent};}
      .hw-cd-date{font-size:11px;opacity:.6;}
      .hw-cols{display:flex;flex:1;overflow:hidden;}
      .hw-col{flex:1;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid ${colors.grid};}
      .hw-col:last-child{border-right:none;}
      .hw-col-head{font-size:12px;font-weight:700;padding:6px 10px;background:${dark?'#1a1a1a':'#f7f7f7'};border-bottom:1px solid ${colors.grid};text-transform:uppercase;letter-spacing:.05em;display:flex;justify-content:space-between;align-items:center;}
      .hw-col-head span{opacity:.55;font-weight:400;font-size:11px;}
      .hw-list{flex:1;overflow-y:auto;padding:4px 0;}
      .hw-list::-webkit-scrollbar{width:4px;}
      .hw-list::-webkit-scrollbar-thumb{background:${colors.grid};border-radius:2px;}
      .hw-item{display:flex;align-items:flex-start;gap:8px;padding:7px 10px;border-bottom:1px solid ${colors.grid}22;transition:background .15s;}
      .hw-item:hover{background:${dark?'#ffffff0a':'#00000008'};}
      .hw-item.past{opacity:.4;}
      .hw-item.next{background:${dark?'#1a2e1a':'#edfaed'};border-left:3px solid ${colors.accent};}
      .hw-item.longwknd{background:${dark?'#2a1a00':'#fff8e6'};}
      .hw-item.next.longwknd{background:${dark?'#1a2800':'#f0fae0'};border-left:3px solid ${colors.accent};}
      .hw-date{font-size:11px;font-weight:700;min-width:54px;padding-top:1px;opacity:.75;white-space:nowrap;}
      .hw-name{font-size:13px;font-weight:500;line-height:1.3;}
      .hw-sub{font-size:10px;opacity:.5;margin-top:1px;display:flex;gap:4px;align-items:center;}
      .hw-badge{font-size:9px;padding:1px 5px;border-radius:3px;font-weight:600;letter-spacing:.03em;}
      .hw-badge.nat{background:${colors.accent}33;color:${colors.accent};}
      .hw-badge.lw{background:#f5a62333;color:#c07800;}
      .hw-badge.next{background:${colors.accent};color:#fff;}
      .hw-both{display:flex;align-items:center;gap:4px;padding:5px 12px;font-size:11px;font-weight:600;background:${dark?'#0d1a2e':'#e8f0fb'};color:${dark?'#7aabf7':'#2255bb'};border-bottom:1px solid ${colors.grid};}
      .hw-loading{padding:20px;text-align:center;opacity:.5;font-size:14px;}
      .hw-err{padding:12px;color:#c44;font-size:13px;}
      select option{background:${dark?'#2a2a2a':'#fff'};}
    </style>
    <div class="hw-root" style="display:flex;flex-direction:column;height:100%;">
      <div class="hw-header">
        <div style="font-size:14px;font-weight:700;margin-right:4px;">🌍 Holiday Comparison</div>
        <label>Country A <select id="sel1"></select></label>
        <label>Country B <select id="sel2"></select></label>
        <div style="margin-left:auto;font-size:11px;opacity:.5;">${year}</div>
      </div>
      <div class="hw-countdown" id="countdown">
        <div class="hw-loading">Loading…</div>
      </div>
      <div id="bothindicator" style="display:none;" class="hw-both">🤝 <span id="bothmsg"></span></div>
      <div class="hw-cols" id="cols">
        <div class="hw-loading" style="flex:1;padding:30px;text-align:center;">Loading holidays…</div>
      </div>
    </div>
  `;

  const sel1 = ctx.mount.querySelector('#sel1');
  const sel2 = ctx.mount.querySelector('#sel2');
  const cdEl = ctx.mount.querySelector('#countdown');
  const colsEl = ctx.mount.querySelector('#cols');
  const bothEl = ctx.mount.querySelector('#bothindicator');
  const bothMsg = ctx.mount.querySelector('#bothmsg');

  // ── Load country list ────────────────────────────────────────────
  let countries = [];
  try {
    const r = await ctx.data.http({ url: 'https://date.nager.at/api/v3/AvailableCountries', cacheSeconds: 86400 });
    if (r.status === 200) countries = r.data;
  } catch (e) { /* ignore */ }

  countries.sort((a, b) => a.name.localeCompare(b.name));

  [sel1, sel2].forEach((sel, i) => {
    const current = i === 0 ? cc1 : cc2;
    countries.forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.countryCode;
      opt.textContent = c.name;
      if (c.countryCode === current) opt.selected = true;
      sel.appendChild(opt);
    });
  });

  // ── Helpers ──────────────────────────────────────────────────────
  const fmtDate = d => {
    const dt = new Date(d + 'T00:00:00');
    return dt.toLocaleDateString('en', { month: 'short', day: 'numeric' });
  };
  const dayOfWeek = d => new Date(d + 'T00:00:00').getDay(); // 0=Sun,6=Sat
  const isLongWeekend = d => {
    const dow = dayOfWeek(d);
    return dow === 1 || dow === 5; // Mon or Fri adjacent to weekend
  };
  const today = new Date(); today.setHours(0,0,0,0);
  const daysDiff = d => {
    const dt = new Date(d + 'T00:00:00');
    return Math.round((dt - today) / 86400000);
  };

  const dedupeHolidays = (holidays) => {
    // Only keep global ones + collapse same-date duplicates
    const seen = new Map();
    for (const h of holidays) {
      if (!seen.has(h.date)) {
        seen.set(h.date, { ...h });
      } else if (h.global && !seen.get(h.date).global) {
        seen.set(h.date, { ...h });
      }
    }
    return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
  };

  // ── Fetch both countries ─────────────────────────────────────────
  const fetchHolidays = async (cc) => {
    const r = await ctx.data.http({ url: `https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`, cacheSeconds: 3600 });
    if (r.status !== 200) throw new Error(`HTTP ${r.status} for ${cc}`);
    return dedupeHolidays(r.data || []);
  };

  const countryName = cc => countries.find(c => c.countryCode === cc)?.name || cc;

  // ── Render countdown ─────────────────────────────────────────────
  const renderCountdown = (h1, h2, name1, name2) => {
    const nextFor = holidays => holidays.find(h => daysDiff(h.date) >= 0);
    const n1 = nextFor(h1);
    const n2 = nextFor(h2);

    const box = (n, cc, name) => {
      if (!n) return `<div class="hw-cd-box"><div class="hw-cd-flag">${cc}</div><div class="hw-cd-days">—</div><div class="hw-cd-name">No upcoming holidays</div></div>`;
      const diff = daysDiff(n.date);
      const lw = isLongWeekend(n.date);
      return `<div class="hw-cd-box${lw?' longwknd':''}">
        <div class="hw-cd-flag">${name} ${lw ? '🏖️' : ''}</div>
        <div class="hw-cd-name" title="${n.name}">${n.name}</div>
        <div class="hw-cd-days">${diff === 0 ? 'Today!' : diff === 1 ? 'Tomorrow!' : `${diff}d`}</div>
        <div class="hw-cd-date">${fmtDate(n.date)}${lw ? ' · Long weekend' : ''}</div>
      </div>`;
    };
    cdEl.innerHTML = box(n1, cc1, name1) + box(n2, cc2, name2);

    // Shared-holiday indicator
    const n1date = n1?.date, n2date = n2?.date;
    if (n1date && n2date && n1date === n2date) {
      bothEl.style.display = 'flex';
      bothMsg.textContent = `Both offices closed on ${fmtDate(n1date)} — ${n1.name} / ${n2.name}`;
    } else {
      bothEl.style.display = 'none';
    }
  };

  // ── Render columns ───────────────────────────────────────────────
  const renderCols = (h1, h2, name1, name2) => {
    // Build set of shared dates
    const dates1 = new Set(h1.map(h => h.date));
    const dates2 = new Set(h2.map(h => h.date));
    const shared = new Set([...dates1].filter(d => dates2.has(d)));

    const makeList = (holidays, otherDates) => {
      return holidays.map(h => {
        const diff = daysDiff(h.date);
        const past = diff < 0;
        const next = diff >= 0 && holidays.find(x => daysDiff(x.date) >= 0)?.date === h.date;
        const lw = isLongWeekend(h.date);
        const sameDay = otherDates.has(h.date);
        const cls = ['hw-item', past ? 'past' : '', next ? 'next' : '', lw && !past ? 'longwknd' : ''].filter(Boolean).join(' ');
        return `<div class="${cls}">
          <div class="hw-date">${fmtDate(h.date)}</div>
          <div style="flex:1;min-width:0;">
            <div class="hw-name">${h.name}</div>
            <div class="hw-sub">
              ${next ? '<span class="hw-badge next">Next</span>' : ''}
              ${h.global ? '<span class="hw-badge nat">Nationwide</span>' : '<span style="opacity:.5;font-size:10px;">Regional</span>'}
              ${lw && !past ? '<span class="hw-badge lw">🏖️ Long wknd</span>' : ''}
              ${sameDay ? '<span style="font-size:10px;opacity:.6;">🤝 shared</span>' : ''}
            </div>
          </div>
        </div>`;
      }).join('');
    };

    const sharedCount = shared.size;
    colsEl.innerHTML = `
      <div class="hw-col">
        <div class="hw-col-head">${name1} <span>${h1.length} holidays · ${sharedCount} shared</span></div>
        <div class="hw-list">${makeList(h1, dates2)}</div>
      </div>
      <div class="hw-col">
        <div class="hw-col-head">${name2} <span>${h2.length} holidays · ${sharedCount} shared</span></div>
        <div class="hw-list">${makeList(h2, dates1)}</div>
      </div>
    `;

    // Sync scroll between the two lists
    const lists = colsEl.querySelectorAll('.hw-list');
    let syncing = false;
    lists.forEach((el, i) => {
      el.addEventListener('scroll', () => {
        if (syncing) return;
        syncing = true;
        lists[1 - i].scrollTop = el.scrollTop;
        syncing = false;
      });
    });

    // Scroll to first upcoming holiday
    requestAnimationFrame(() => {
      lists.forEach(list => {
        const nextEl = list.querySelector('.hw-item.next');
        if (nextEl) nextEl.scrollIntoView({ block: 'start', behavior: 'auto' });
      });
    });
  };

  // ── Load & render ────────────────────────────────────────────────
  const load = async () => {
    cdEl.innerHTML = '<div class="hw-loading">Loading…</div>';
    colsEl.innerHTML = '<div class="hw-loading" style="flex:1;padding:30px;text-align:center;">Loading…</div>';
    bothEl.style.display = 'none';

    try {
      const [h1, h2] = await Promise.all([fetchHolidays(cc1), fetchHolidays(cc2)]);
      const name1 = countryName(cc1);
      const name2 = countryName(cc2);
      renderCountdown(h1, h2, name1, name2);
      renderCols(h1, h2, name1, name2);
    } catch (e) {
      colsEl.innerHTML = `<div class="hw-err">⚠️ ${e.message}</div>`;
    }
  };

  sel1.addEventListener('change', () => { cc1 = sel1.value; ctx.setState({ cc1, cc2 }); load(); });
  sel2.addEventListener('change', () => { cc2 = sel2.value; ctx.setState({ cc1, cc2 }); load(); });

  await load();
}
