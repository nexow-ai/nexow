// World Clock v4 — a meeting planner. Analog + digital clocks per city, a time scrubber
// (±24h) that moves every clock together, a DST-correct 48h timeline per city, and a
// "best slot" finder for the hours when everyone is inside working hours.
// Pure Intl — no network. ctx.state keeps: cities, h24 (24h clock), home (pinned city).
export async function render(ctx) {
  const { colors, dark } = ctx.theme;
  const CITY_DB = [
    ['London','Europe/London'],['New York','America/New_York'],['Tokyo','Asia/Tokyo'],['Sydney','Australia/Sydney'],
    ['Los Angeles','America/Los_Angeles'],['Chicago','America/Chicago'],['Toronto','America/Toronto'],['São Paulo','America/Sao_Paulo'],
    ['Buenos Aires','America/Argentina/Buenos_Aires'],['Mexico City','America/Mexico_City'],['Paris','Europe/Paris'],['Berlin','Europe/Berlin'],
    ['Amsterdam','Europe/Amsterdam'],['Madrid','Europe/Madrid'],['Rome','Europe/Rome'],['Moscow','Europe/Moscow'],['Istanbul','Europe/Istanbul'],
    ['Dubai','Asia/Dubai'],['Riyadh','Asia/Riyadh'],['Karachi','Asia/Karachi'],['Mumbai','Asia/Kolkata'],['Dhaka','Asia/Dhaka'],['Bangkok','Asia/Bangkok'],
    ['Singapore','Asia/Singapore'],['Jakarta','Asia/Jakarta'],['Hong Kong','Asia/Hong_Kong'],['Shanghai','Asia/Shanghai'],['Seoul','Asia/Seoul'],
    ['Melbourne','Australia/Melbourne'],['Perth','Australia/Perth'],['Auckland','Pacific/Auckland'],['Honolulu','Pacific/Honolulu'],['Anchorage','America/Anchorage'],
    ['Vancouver','America/Vancouver'],['Denver','America/Denver'],['Miami','America/New_York'],['Lagos','Africa/Lagos'],['Cairo','Africa/Cairo'],
    ['Nairobi','Africa/Nairobi'],['Johannesburg','Africa/Johannesburg'],['Lisbon','Europe/Lisbon'],['Dublin','Europe/Dublin'],['Stockholm','Europe/Stockholm'],
    ['Warsaw','Europe/Warsaw'],['Zurich','Europe/Zurich'],['Athens','Europe/Athens'],['Tehran','Asia/Tehran'],['Kathmandu','Asia/Kathmandu'],
    ['Manila','Asia/Manila'],['Ho Chi Minh','Asia/Ho_Chi_Minh'],['Reykjavik','Atlantic/Reykjavik'],['Bogotá','America/Bogota'],['Lima','America/Lima']
  ].map(([name, tz]) => ({ name, tz }));
  const byName = n => CITY_DB.find(c => c.name === n);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

  let selected = (ctx.state.cities || []).filter(byName);
  if (!selected.length) selected = ['London', 'New York', 'Tokyo', 'Sydney'];
  let h24 = ctx.state.h24 ?? true;
  let home = byName(ctx.state.home) ? ctx.state.home : null;
  let shiftMin = 0;                      // scrubber, minutes from now (-1440..+1440)
  const WORK = [9, 18];
  const HOUR = 3600e3;

  // ── time helpers (all DST-correct: every answer comes from Intl at a real instant) ──
  const fmtCache = {};
  const parts = (tz, ms) => {
    const f = fmtCache[tz] ||= new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'short', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const o = {}; for (const p of f.formatToParts(ms)) o[p.type] = p.value;
    return { h: +o.hour % 24, m: +o.minute, s: +o.second, wd: o.weekday, d: o.day, mo: o.month, key: `${o.year}-${o.month}-${o.day}` };
  };
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const clock = (h, m, s) => {
    if (h24) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}${s == null ? '' : ':' + String(s).padStart(2, '0')}`;
    const hh = h % 12 || 12, ap = h < 12 ? 'AM' : 'PM';
    return `${hh}:${String(m).padStart(2, '0')}${s == null ? '' : ':' + String(s).padStart(2, '0')} ${ap}`;
  };
  const offsetMin = (tz, ms) => {
    const p = parts(tz, ms), l = new Date(ms);
    const asUtc = Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), p.h, p.m);
    let d = Math.round((asUtc - Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate(), l.getUTCHours(), l.getUTCMinutes())) / 60000);
    if (d > 720) d -= 1440; if (d < -720) d += 1440;   // crossed a UTC date boundary
    return d;
  };
  const fmtOff = d => d === 0 ? 'same time' : `${d > 0 ? '+' : '−'}${Math.floor(Math.abs(d) / 60)}${Math.abs(d) % 60 ? ':' + String(Math.abs(d) % 60).padStart(2, '0') : ''}h`;
  const phase = h => h < 5 || h >= 22 ? 'night' : h < 7 ? 'dawn' : h < 17 ? 'day' : h < 20 ? 'golden' : 'dusk';
  const PH = {
    night:  { icon: '🌙', label: 'Night',  a: dark ? '#0b0d24' : '#1c1f4a', b: dark ? '#141a3a' : '#2a2f66' },
    dawn:   { icon: '🌅', label: 'Dawn',   a: dark ? '#26142b' : '#5a2d5a', b: dark ? '#3b2036' : '#a0485a' },
    day:    { icon: '☀️', label: 'Day',    a: dark ? '#0f2438' : '#1d4f7e', b: dark ? '#17405f' : '#3a7fb8' },
    golden: { icon: '🌇', label: 'Evening',a: dark ? '#2b1608' : '#8a3a14', b: dark ? '#4a2410' : '#c1642a' },
    dusk:   { icon: '🌆', label: 'Dusk',   a: dark ? '#1a0f26' : '#4a1a50', b: dark ? '#2a1838' : '#6e2c6a' }
  };
  const inWork = h => h >= WORK[0] && h < WORK[1];

  // ── layout ──
  ctx.mount.style.cssText = `background:${colors.background};color:${colors.text};font-family:system-ui,sans-serif;height:100%;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box`;
  const border = dark ? '#333' : '#d4d4d4', field = dark ? '#1e1e1e' : '#f4f4f4';
  ctx.mount.innerHTML = `
    <div style="flex-shrink:0;padding:10px 12px 4px;display:flex;gap:8px;align-items:center;position:relative">
      <input id="q" placeholder="Add a city…" autocomplete="off" style="flex:1;min-width:0;padding:7px 11px;border-radius:8px;border:1px solid ${border};background:${field};color:${colors.text};font-size:14px;outline:none">
      <button id="fmt" style="padding:7px 10px;border-radius:8px;border:1px solid ${border};background:${field};color:${colors.text};font-size:12px;font-weight:700;cursor:pointer"></button>
      <div id="res" style="display:none;position:absolute;top:46px;left:12px;right:70px;z-index:9;border-radius:8px;border:1px solid ${border};background:${dark ? '#1e1e1e' : '#fff'};box-shadow:0 6px 20px #0004;max-height:190px;overflow:auto"></div>
    </div>
    <div style="flex-shrink:0;padding:4px 12px 2px">
      <div style="display:flex;align-items:center;gap:8px;font-size:12px">
        <span id="shiftLbl" style="font-weight:700;flex:1"></span>
        <button id="now" style="padding:3px 9px;border-radius:10px;border:1px solid ${border};background:none;color:${colors.text};font-size:11px;cursor:pointer">Now</button>
      </div>
      <input id="scrub" type="range" min="-1440" max="1440" step="15" value="0" aria-label="Shift all clocks" style="width:100%;accent-color:${colors.accent}">
    </div>
    <div id="best" style="flex-shrink:0;padding:0 12px 6px"></div>
    <div id="cards" style="flex:1;overflow-y:auto;padding:0 12px 12px;display:flex;flex-direction:column;gap:8px"></div>`;
  const $ = s => ctx.mount.querySelector(s);
  const q = $('#q'), res = $('#res'), cards = $('#cards'), best = $('#best'), scrub = $('#scrub');

  const save = () => ctx.setState({ cities: selected, h24, home });
  const at = () => Date.now() + shiftMin * 60000;

  // ── search ──
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    const m = t ? CITY_DB.filter(c => c.name.toLowerCase().includes(t) && !selected.includes(c.name)).slice(0, 8) : [];
    res.style.display = m.length ? 'block' : 'none';
    res.innerHTML = m.map(c => `<div class="hit" data-n="${esc(c.name)}" style="padding:9px 12px;cursor:pointer;font-size:14px;border-bottom:1px solid ${border}">${esc(c.name)} <span style="opacity:.5;font-size:12px">${esc(c.tz)}</span></div>`).join('');
  });
  res.addEventListener('click', e => {
    const n = e.target.closest('.hit')?.dataset.n; if (!n) return;
    selected.push(n); q.value = ''; res.style.display = 'none'; save(); draw();
  });
  $('#fmt').addEventListener('click', () => { h24 = !h24; save(); draw(); });
  $('#now').addEventListener('click', () => { shiftMin = 0; scrub.value = 0; draw(); });
  scrub.addEventListener('input', () => { shiftMin = +scrub.value; draw(); });

  // ── analog face (SVG) ──
  const face = (h, m, s, ph) => {
    const a = (v, max) => (v / max) * 360;
    const hand = (deg, len, w, col) => `<line x1="30" y1="30" x2="30" y2="${30 - len}" stroke="${col}" stroke-width="${w}" stroke-linecap="round" transform="rotate(${deg} 30 30)"/>`;
    const ticks = [...Array(12)].map((_, i) => `<line x1="30" y1="4.5" x2="30" y2="${i % 3 ? 6.5 : 8}" stroke="#fff" stroke-opacity="${i % 3 ? .45 : .9}" stroke-width="1.2" transform="rotate(${i * 30} 30 30)"/>`).join('');
    return `<svg viewBox="0 0 60 60" width="64" height="64" aria-hidden="true"><circle cx="30" cy="30" r="28" fill="#ffffff14" stroke="#ffffff40"/>${ticks}${hand(a(h % 12 + m / 60, 12), 15, 2.4, '#fff')}${hand(a(m + s / 60, 60), 22, 1.6, '#fff')}${s == null ? '' : hand(a(s, 60), 24, .8, '#ffb020')}<circle cx="30" cy="30" r="1.8" fill="#ffb020"/></svg>`;
  };

  // ── 48h timeline: hour cells from (now-24h) → (now+24h) around the scrubbed instant ──
  const timeline = (tz, base) => {
    const start = Math.floor(base / HOUR) * HOUR - 24 * HOUR;
    let cells = '';
    for (let i = 0; i < 48; i++) {
      const t = start + i * HOUR, h = parts(tz, t).h;
      const col = inWork(h) ? (dark ? '#3f9b6a' : '#59b583') : phase(h) === 'night' ? '#00000066' : '#ffffff26';
      cells += `<i title="${clock(h, 0)}" style="flex:1;height:100%;background:${col};margin:0 .4px;border-radius:1px"></i>`;
    }
    const pos = ((base - start) / HOUR / 48) * 100;
    return `<div style="position:relative;display:flex;height:10px;margin-top:8px">${cells}<b style="position:absolute;left:${pos}%;top:-3px;bottom:-3px;width:2px;margin-left:-1px;background:#fff;border-radius:1px;box-shadow:0 0 6px #fff9"></b></div>`;
  };

  // ── best slot: next 24h of whole hours when every city is inside working hours ──
  const bestSlot = () => {
    if (selected.length < 2) return null;
    const start = Math.ceil(Date.now() / HOUR) * HOUR, ok = [];
    for (let i = 0; i < 24; i++) {
      const t = start + i * HOUR;
      if (selected.every(n => inWork(parts(byName(n).tz, t).h))) ok.push(t);
    }
    if (!ok.length) return { none: true };
    // longest consecutive run
    let bestRun = [ok[0]], run = [ok[0]];
    for (let i = 1; i < ok.length; i++) {
      run = ok[i] - ok[i - 1] === HOUR ? [...run, ok[i]] : [ok[i]];
      if (run.length > bestRun.length) bestRun = run;
    }
    return { from: bestRun[0], to: bestRun[bestRun.length - 1] + HOUR };
  };
  const slotText = s => selected.map(n => { const c = byName(n), a = parts(c.tz, s.from), b = parts(c.tz, s.to); return `${n}: ${clock(a.h, a.m)}–${clock(b.h, b.m)}`; }).join('\n');

  function drawBest() {
    const s = bestSlot();
    if (!s) { best.innerHTML = ''; return; }
    if (s.none) { best.innerHTML = `<div style="font-size:12px;opacity:.6;padding:6px 10px;border-radius:8px;background:${field}">No hour in the next 24h is working time (${WORK[0]}–${WORK[1]}) for all ${selected.length} cities.</div>`; return; }
    const lp = parts(localTz, s.from), lq = parts(localTz, s.to);
    best.innerHTML = `<div style="display:flex;align-items:center;gap:8px;padding:7px 10px;border-radius:10px;background:${dark ? '#12301f' : '#dff3e6'};font-size:12px">
      <span style="flex:1"><b>Best slot</b> · ${lp.wd} ${clock(lp.h, lp.m)}–${clock(lq.h, lq.m)} your time</span>
      <button id="jump" style="border:1px solid ${border};background:none;color:${colors.text};border-radius:8px;padding:3px 8px;font-size:11px;cursor:pointer">Preview</button>
      <button id="copy" style="border:0;background:${colors.accent};color:#fff;border-radius:8px;padding:3px 8px;font-size:11px;cursor:pointer">Copy</button></div>`;
    $('#jump').onclick = () => { shiftMin = Math.round((s.from - Date.now()) / 900000) * 15; scrub.value = shiftMin; draw(); };
    $('#copy').onclick = async e => {
      const txt = `Proposed meeting:\n${slotText(s)}`;
      try { await navigator.clipboard.writeText(txt); e.target.textContent = 'Copied ✓'; } catch { e.target.textContent = 'Copy blocked'; }
    };
  }

  // ── cards ──
  function draw() {
    const now = at();
    const lp = parts(localTz, now);
    $('#fmt').textContent = h24 ? '24h' : '12h';
    $('#shiftLbl').textContent = shiftMin === 0 ? 'Live' : `${shiftMin > 0 ? '+' : '−'}${Math.floor(Math.abs(shiftMin) / 60)}h${Math.abs(shiftMin) % 60 ? ' ' + Math.abs(shiftMin) % 60 + 'm' : ''} · ${lp.wd} ${clock(lp.h, lp.m)} your time`;
    drawBest();
    if (!selected.length) { cards.innerHTML = `<div style="opacity:.5;text-align:center;margin-top:30px">Search above to add a city</div>`; return; }
    const order = [...selected].sort((a, b) => (b === home) - (a === home));
    cards.innerHTML = order.map(n => {
      const c = byName(n), p = parts(c.tz, now), ph = PH[phase(p.h)], d = offsetMin(c.tz, now) - offsetMin(localTz, now);
      const dd = Math.floor((now + offsetMin(c.tz, now) * 60000) / 864e5) - Math.floor((now + offsetMin(localTz, now) * 60000) / 864e5);
      const dayDelta = dd > 0 ? 'Tomorrow' : dd < 0 ? 'Yesterday' : '';
      return `<div class="card" data-n="${esc(n)}" style="position:relative;border-radius:14px;padding:12px 14px;color:#fff;background:linear-gradient(120deg,${ph.a},${ph.b});border:${n === home ? '1.5px solid #ffb020' : '1px solid #ffffff12'};flex-shrink:0">
        <button class="rm" aria-label="Remove ${esc(n)}" style="position:absolute;top:6px;right:8px;background:none;border:0;color:#ffffff80;font-size:18px;cursor:pointer">×</button>
        <div style="display:flex;align-items:center;gap:12px">
          ${face(p.h, p.m, shiftMin === 0 ? p.s : null, ph)}
          <div style="flex:1;min-width:0">
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><button class="pin" title="Pin as home" style="background:none;border:0;color:#fff;font-size:17px;font-weight:700;padding:0;cursor:pointer">${n === home ? '📌 ' : ''}${esc(n)}</button>
              <span style="font-size:10px;padding:2px 7px;border-radius:9px;background:#ffffff1f;letter-spacing:.05em">${ph.icon} ${ph.label.toUpperCase()}</span>
              ${inWork(p.h) ? `<span style="font-size:10px;padding:2px 7px;border-radius:9px;background:#2fa86a88">WORKING</span>` : ''}</div>
            <div class="t" style="font-size:32px;font-weight:800;line-height:1.1;font-variant-numeric:tabular-nums">${clock(p.h, p.m, shiftMin === 0 ? p.s : null)}</div>
            <div style="font-size:12px;opacity:.8">${p.wd}, ${p.d} ${p.mo}${dayDelta ? ' · <b>' + dayDelta + '</b>' : ''} · ${fmtOff(d)}</div>
          </div></div>${timeline(c.tz, now)}</div>`;
    }).join('');
  }
  cards.addEventListener('click', e => {
    const n = e.target.closest('.card')?.dataset.n; if (!n) return;
    if (e.target.closest('.rm')) { selected = selected.filter(s => s !== n); if (home === n) home = null; }
    else if (e.target.closest('.pin')) home = home === n ? null : n;
    else return;
    save(); draw();
  });

  draw();
  // live tick only re-renders when not scrubbing (a drag owns the display)
  const iv = setInterval(() => { if (shiftMin === 0) draw(); }, 1000);
  const away = e => { if (!ctx.mount.contains(e.target)) res.style.display = 'none'; };
  document.addEventListener('click', away);
  ctx.onCleanup(() => { clearInterval(iv); document.removeEventListener('click', away); });
}
