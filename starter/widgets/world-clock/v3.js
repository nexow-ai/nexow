export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── City database ──────────────────────────────────────────────────────────
  const CITY_DB = [
    { name: 'London',         tz: 'Europe/London' },
    { name: 'New York',       tz: 'America/New_York' },
    { name: 'Tokyo',          tz: 'Asia/Tokyo' },
    { name: 'Sydney',         tz: 'Australia/Sydney' },
    { name: 'Los Angeles',    tz: 'America/Los_Angeles' },
    { name: 'Chicago',        tz: 'America/Chicago' },
    { name: 'Toronto',        tz: 'America/Toronto' },
    { name: 'São Paulo',      tz: 'America/Sao_Paulo' },
    { name: 'Buenos Aires',   tz: 'America/Argentina/Buenos_Aires' },
    { name: 'Mexico City',    tz: 'America/Mexico_City' },
    { name: 'Paris',          tz: 'Europe/Paris' },
    { name: 'Berlin',         tz: 'Europe/Berlin' },
    { name: 'Amsterdam',      tz: 'Europe/Amsterdam' },
    { name: 'Madrid',         tz: 'Europe/Madrid' },
    { name: 'Rome',           tz: 'Europe/Rome' },
    { name: 'Moscow',         tz: 'Europe/Moscow' },
    { name: 'Istanbul',       tz: 'Europe/Istanbul' },
    { name: 'Dubai',          tz: 'Asia/Dubai' },
    { name: 'Riyadh',         tz: 'Asia/Riyadh' },
    { name: 'Karachi',        tz: 'Asia/Karachi' },
    { name: 'Mumbai',         tz: 'Asia/Kolkata' },
    { name: 'Delhi',          tz: 'Asia/Kolkata' },
    { name: 'Kolkata',        tz: 'Asia/Kolkata' },
    { name: 'Dhaka',          tz: 'Asia/Dhaka' },
    { name: 'Bangkok',        tz: 'Asia/Bangkok' },
    { name: 'Singapore',      tz: 'Asia/Singapore' },
    { name: 'Kuala Lumpur',   tz: 'Asia/Kuala_Lumpur' },
    { name: 'Jakarta',        tz: 'Asia/Jakarta' },
    { name: 'Hong Kong',      tz: 'Asia/Hong_Kong' },
    { name: 'Shanghai',       tz: 'Asia/Shanghai' },
    { name: 'Beijing',        tz: 'Asia/Shanghai' },
    { name: 'Seoul',          tz: 'Asia/Seoul' },
    { name: 'Taipei',         tz: 'Asia/Taipei' },
    { name: 'Osaka',          tz: 'Asia/Tokyo' },
    { name: 'Melbourne',      tz: 'Australia/Melbourne' },
    { name: 'Brisbane',       tz: 'Australia/Brisbane' },
    { name: 'Perth',          tz: 'Australia/Perth' },
    { name: 'Auckland',       tz: 'Pacific/Auckland' },
    { name: 'Honolulu',       tz: 'Pacific/Honolulu' },
    { name: 'Anchorage',      tz: 'America/Anchorage' },
    { name: 'Vancouver',      tz: 'America/Vancouver' },
    { name: 'Denver',         tz: 'America/Denver' },
    { name: 'Phoenix',        tz: 'America/Phoenix' },
    { name: 'Miami',          tz: 'America/New_York' },
    { name: 'Atlanta',        tz: 'America/New_York' },
    { name: 'Boston',         tz: 'America/New_York' },
    { name: 'Washington DC',  tz: 'America/New_York' },
    { name: 'Dallas',         tz: 'America/Chicago' },
    { name: 'Houston',        tz: 'America/Chicago' },
    { name: 'Seattle',        tz: 'America/Los_Angeles' },
    { name: 'San Francisco',  tz: 'America/Los_Angeles' },
    { name: 'Lagos',          tz: 'Africa/Lagos' },
    { name: 'Cairo',          tz: 'Africa/Cairo' },
    { name: 'Nairobi',        tz: 'Africa/Nairobi' },
    { name: 'Johannesburg',   tz: 'Africa/Johannesburg' },
    { name: 'Casablanca',     tz: 'Africa/Casablanca' },
    { name: 'Accra',          tz: 'Africa/Accra' },
    { name: 'Addis Ababa',    tz: 'Africa/Addis_Ababa' },
    { name: 'Lisbon',         tz: 'Europe/Lisbon' },
    { name: 'Dublin',         tz: 'Europe/Dublin' },
    { name: 'Stockholm',      tz: 'Europe/Stockholm' },
    { name: 'Oslo',           tz: 'Europe/Oslo' },
    { name: 'Copenhagen',     tz: 'Europe/Copenhagen' },
    { name: 'Helsinki',       tz: 'Europe/Helsinki' },
    { name: 'Warsaw',         tz: 'Europe/Warsaw' },
    { name: 'Prague',         tz: 'Europe/Prague' },
    { name: 'Vienna',         tz: 'Europe/Vienna' },
    { name: 'Zurich',         tz: 'Europe/Zurich' },
    { name: 'Brussels',       tz: 'Europe/Brussels' },
    { name: 'Athens',         tz: 'Europe/Athens' },
    { name: 'Bucharest',      tz: 'Europe/Bucharest' },
    { name: 'Kiev',           tz: 'Europe/Kiev' },
    { name: 'Minsk',          tz: 'Europe/Minsk' },
    { name: 'Riyadh',         tz: 'Asia/Riyadh' },
    { name: 'Tehran',         tz: 'Asia/Tehran' },
    { name: 'Kabul',          tz: 'Asia/Kabul' },
    { name: 'Tashkent',       tz: 'Asia/Tashkent' },
    { name: 'Almaty',         tz: 'Asia/Almaty' },
    { name: 'Colombo',        tz: 'Asia/Colombo' },
    { name: 'Kathmandu',      tz: 'Asia/Kathmandu' },
    { name: 'Yangon',         tz: 'Asia/Rangoon' },
    { name: 'Phnom Penh',     tz: 'Asia/Phnom_Penh' },
    { name: 'Ho Chi Minh',    tz: 'Asia/Ho_Chi_Minh' },
    { name: 'Hanoi',          tz: 'Asia/Bangkok' },
    { name: 'Manila',         tz: 'Asia/Manila' },
    { name: 'Ulaanbaatar',    tz: 'Asia/Ulaanbaatar' },
    { name: 'Vladivostok',    tz: 'Asia/Vladivostok' },
    { name: 'Novosibirsk',    tz: 'Asia/Novosibirsk' },
    { name: 'Yekaterinburg',  tz: 'Asia/Yekaterinburg' },
    { name: 'Tbilisi',        tz: 'Asia/Tbilisi' },
    { name: 'Baku',           tz: 'Asia/Baku' },
    { name: 'Yerevan',        tz: 'Asia/Yerevan' },
  ];

  // Deduplicate by name
  const CITIES = [...new Map(CITY_DB.map(c => [c.name, c])).values()];

  // ── State ──────────────────────────────────────────────────────────────────
  const defaultCities = ['London', 'New York', 'Tokyo', 'Sydney'];
  let selected = (ctx.state.cities && ctx.state.cities.length)
    ? ctx.state.cities
    : defaultCities;

  // ── Root layout ────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    background:${colors.background};
    color:${colors.text};
    font-family:system-ui,sans-serif;
    display:flex;
    flex-direction:column;
    height:100%;
    overflow:hidden;
    box-sizing:border-box;
  `;

  ctx.mount.innerHTML = `
    <div id="header" style="flex-shrink:0;padding:12px 14px 8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <input id="search" placeholder="Search city…" autocomplete="off"
        style="flex:1;min-width:140px;padding:7px 11px;border-radius:8px;border:1px solid ${dark?'#444':'#ccc'};
               background:${dark?'#1e1e1e':'#f5f5f5'};color:${colors.text};font-size:14px;outline:none;" />
      <div id="dropdown" style="position:relative;flex:1;min-width:140px;display:none;">
        <div id="results" style="position:absolute;top:0;left:0;right:0;z-index:999;
          border-radius:8px;border:1px solid ${dark?'#444':'#ccc'};
          background:${dark?'#1e1e1e':'#fff'};max-height:180px;overflow-y:auto;box-shadow:0 4px 16px #0003;"></div>
      </div>
    </div>
    <div id="overlap-bar" style="flex-shrink:0;padding:0 14px 8px;"></div>
    <div id="cards" style="flex:1;overflow-y:auto;padding:0 14px 12px;display:flex;flex-direction:column;gap:8px;"></div>
  `;

  const searchEl   = ctx.mount.querySelector('#search');
  const dropdown   = ctx.mount.querySelector('#dropdown');
  const resultsEl  = ctx.mount.querySelector('#results');
  const cardsEl    = ctx.mount.querySelector('#cards');
  const overlapEl  = ctx.mount.querySelector('#overlap-bar');

  // ── Search ─────────────────────────────────────────────────────────────────
  searchEl.addEventListener('input', () => {
    const q = searchEl.value.trim().toLowerCase();
    if (!q) { dropdown.style.display = 'none'; resultsEl.innerHTML = ''; return; }
    const matches = CITIES.filter(c =>
      c.name.toLowerCase().includes(q) && !selected.includes(c.name)
    ).slice(0, 8);
    if (!matches.length) { dropdown.style.display = 'none'; resultsEl.innerHTML = ''; return; }
    dropdown.style.display = 'block';
    resultsEl.innerHTML = matches.map(c => `
      <div class="result-item" data-name="${c.name}"
        style="padding:9px 12px;cursor:pointer;font-size:14px;border-bottom:1px solid ${dark?'#333':'#eee'};">
        ${c.name}
      </div>`).join('');
    resultsEl.querySelectorAll('.result-item').forEach(el => {
      el.addEventListener('mouseenter', () => el.style.background = dark?'#2a2a2a':'#f0f0f0');
      el.addEventListener('mouseleave', () => el.style.background = '');
      el.addEventListener('click', () => {
        selected = [...selected, el.dataset.name];
        ctx.setState({ cities: selected });
        searchEl.value = '';
        dropdown.style.display = 'none';
        resultsEl.innerHTML = '';
        renderAll();
      });
    });
  });

  document.addEventListener('click', e => {
    if (!ctx.mount.contains(e.target)) { dropdown.style.display = 'none'; }
  });

  // ── Helpers ────────────────────────────────────────────────────────────────
  function getCityInfo(name) {
    const city = CITIES.find(c => c.name === name);
    if (!city) return null;
    const now = new Date();
    const fmt = (opts) => new Intl.DateTimeFormat('en-GB', { timeZone: city.tz, ...opts });

    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: city.tz,
      hour: 'numeric', minute: '2-digit', second: '2-digit',
      hour12: true, day: '2-digit', month: 'short', weekday: 'short', year: 'numeric'
    }).formatToParts(now);

    const get = type => parts.find(p => p.type === type)?.value ?? '';
    const hour12raw  = parseInt(get('hour'));
    const minute     = parseInt(get('minute'));
    const dayPeriod  = get('dayPeriod').toUpperCase(); // AM/PM
    const hour24     = dayPeriod === 'PM' ? (hour12raw === 12 ? 12 : hour12raw + 12)
                                           : (hour12raw === 12 ? 0 : hour12raw);

    // Offset from local
    const localOff  = -now.getTimezoneOffset();
    const tzOff = (() => {
      const utc = Date.UTC(
        parseInt(fmt({year:'numeric'}).format(now)),
        parseInt(fmt({month:'numeric'}).format(now)) - 1,
        parseInt(fmt({day:'numeric'}).format(now)),
        parseInt(fmt({hour:'numeric',hour12:false}).format(now).replace('24','0')),
        parseInt(fmt({minute:'numeric'}).format(now))
      );
      return Math.round((utc - Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate(),now.getUTCHours(),now.getUTCMinutes())) / 60000);
    })();
    // Simpler offset: use Intl offset trick
    const cityMidnight = new Date(Date.UTC(2020,0,1,12,0,0));
    const localStr  = new Intl.DateTimeFormat('en',{timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      hour:'numeric',minute:'numeric',hour12:false}).format(cityMidnight);
    const cityStr   = new Intl.DateTimeFormat('en',{timeZone:city.tz,
      hour:'numeric',minute:'numeric',hour12:false}).format(cityMidnight);
    const toMins = s => { const [h,m] = s.replace('24:','0:').split(':').map(Number); return h*60+m; };
    let diffMins = toMins(cityStr) - toMins(localStr);
    if (diffMins > 720) diffMins -= 1440;
    if (diffMins < -720) diffMins += 1440;
    const diffH = diffMins / 60;
    const diffLabel = diffMins === 0 ? 'Same as you'
      : (diffMins > 0 ? '+' : '') + (Number.isInteger(diffH) ? diffH+'h' : diffH.toFixed(1).replace('.5','½') + 'h') + ' from you';

    // Day/night
    const sunriseH = 6, sunsetH = 20;
    const isDaytime = hour24 >= sunriseH && hour24 < sunsetH;
    const phase = hour24 < 5 ? 'deep-night'
      : hour24 < sunriseH  ? 'dawn'
      : hour24 < 9         ? 'morning'
      : hour24 < 17        ? 'day'
      : hour24 < sunsetH   ? 'evening'
      : hour24 < 22        ? 'dusk'
      : 'night';

    const weekday = get('weekday');
    const day     = get('day');
    const month   = get('month');
    const year    = get('year');
    const timeStr = `${get('hour')}:${get('minute')}:${get('second')} ${dayPeriod}`;

    return { name, tz: city.tz, hour24, minute, timeStr, weekday, day, month, year, diffLabel, diffMins, phase, isDaytime };
  }

  function phaseGradient(phase, dark) {
    const g = {
      'deep-night': dark ? ['#0a0a1a','#111130'] : ['#1a1a3a','#252550'],
      'dawn':       dark ? ['#1a0e1a','#2a1828'] : ['#3d1f3a','#5a2d5a'],
      'morning':    dark ? ['#1a1208','#251c0a'] : ['#6b4c1e','#8b6530'],
      'day':        dark ? ['#0d1520','#101e2a'] : ['#1a3a5c','#2a5080'],
      'evening':    dark ? ['#1a0e05','#2a1808'] : ['#7a3010','#a04020'],
      'dusk':       dark ? ['#150b14','#1f1220'] : ['#4a1a40','#6a2855'],
      'night':      dark ? ['#080815','#10101e'] : ['#10103a','#18184a'],
    };
    return g[phase] || g['day'];
  }

  function phaseIcon(phase) {
    return {
      'deep-night': '🌑', 'dawn': '🌅', 'morning': '🌤',
      'day': '☀️', 'evening': '🌇', 'dusk': '🌆', 'night': '🌙'
    }[phase] || '🕐';
  }

  function phaseLabel(phase) {
    return { 'deep-night':'Deep night','dawn':'Dawn','morning':'Morning',
             'day':'Daytime','evening':'Evening','dusk':'Dusk','night':'Night' }[phase] || '';
  }

  // ── Overlap Bar ────────────────────────────────────────────────────────────
  function renderOverlapBar() {
    if (selected.length < 2) { overlapEl.innerHTML = ''; return; }

    const WORK_START = 9, WORK_END = 17; // 9–17 local working hours per city
    const HOURS = 24;

    // For each UTC hour 0-23, is it working hours in ALL cities?
    const cityInfos = selected.map(n => {
      const city = CITIES.find(c => c.name === n);
      if (!city) return null;
      const nowRef = new Date(Date.UTC(2020,0,15,12,0,0)); // fixed reference
      const cityHourStr = new Intl.DateTimeFormat('en',{timeZone:city.tz,hour:'numeric',hour12:false}).format(nowRef);
      const cityHour = parseInt(cityHourStr.replace('24','0'));
      const utcHour  = 12;
      const offset   = cityHour - utcHour; // hours ahead of UTC
      return { name: n, offset };
    }).filter(Boolean);

    // For each UTC hour slot, find local hour in each city
    const overlap = Array.from({length: HOURS}, (_, utcH) => {
      return cityInfos.every(c => {
        let local = ((utcH + c.offset) % 24 + 24) % 24;
        return local >= WORK_START && local < WORK_END;
      });
    });

    const hasOverlap = overlap.some(Boolean);

    // Also mark current UTC hour
    const nowUtcH = new Date().getUTCHours();

    // Render a 24-slot bar
    const slotW = 100 / HOURS;
    const slots = Array.from({length: HOURS}, (_, i) => {
      const isOverlap = overlap[i];
      const isCurrent = i === nowUtcH;
      let bg = dark ? '#1a1a1a' : '#e0e0e0';
      if (isOverlap) bg = dark ? '#1a4a2a' : '#c8ecd0';
      if (isCurrent) bg = colors.accent;
      return `<div title="UTC ${i}:00" style="flex:1;height:100%;background:${bg};
        border-radius:2px;margin:0 0.5px;opacity:${isOverlap?1:0.55};
        outline:${isCurrent?'2px solid '+colors.accent:'none'};
        outline-offset:1px;"></div>`;
    }).join('');

    const hourLabels = [0,6,12,18].map(h =>
      `<span style="position:absolute;left:${(h/24*100).toFixed(1)}%;transform:translateX(-50%);font-size:9px;color:${colors.text};opacity:0.45;">${h}</span>`
    ).join('');

    overlapEl.innerHTML = `
      <div style="font-size:11px;color:${colors.text};opacity:0.55;margin-bottom:4px;letter-spacing:.03em;text-transform:uppercase;">
        Working hours overlap (UTC) ${hasOverlap ? '· <span style="color:'+(dark?'#4caf80':'#2a7a4a')+'">overlap found</span>' : '· <span style="opacity:.6">no full overlap</span>'}
      </div>
      <div style="display:flex;height:14px;border-radius:4px;overflow:hidden;gap:0;">${slots}</div>
      <div style="position:relative;height:14px;margin-top:2px;">${hourLabels}</div>
    `;
  }

  // ── Cards ──────────────────────────────────────────────────────────────────
  function renderCards() {
    if (!selected.length) {
      cardsEl.innerHTML = `<div style="text-align:center;opacity:.4;margin-top:40px;font-size:15px;">Search above to add a city</div>`;
      return;
    }
    cardsEl.innerHTML = '';
    selected.forEach(name => {
      const info = getCityInfo(name);
      if (!info) return;
      const [bg1, bg2] = phaseGradient(info.phase, dark);
      const isAwake = info.phase !== 'deep-night' && info.phase !== 'night';
      const sleepBadge = !isAwake
        ? `<span style="font-size:11px;padding:2px 7px;border-radius:10px;background:#ffffff18;color:#bbb;letter-spacing:.04em;">ASLEEP</span>`
        : `<span style="font-size:11px;padding:2px 7px;border-radius:10px;background:#ffffff14;color:#ddd;letter-spacing:.04em;">${phaseLabel(info.phase).toUpperCase()}</span>`;

      // Mini 24-bar for THIS city showing working hours (9-17) vs now
      const cityBar = buildCityBar(info);

      const card = document.createElement('div');
      card.style.cssText = `
        border-radius:14px;
        background:linear-gradient(120deg,${bg1},${bg2});
        padding:14px 16px 12px;
        position:relative;
        flex-shrink:0;
        box-shadow:0 2px 12px #00000030;
        border:1px solid #ffffff0a;
      `;
      card.innerHTML = `
        <button class="rm-btn" data-name="${name}" title="Remove" style="
          position:absolute;top:10px;right:10px;background:none;border:none;
          color:#ffffff60;font-size:18px;cursor:pointer;line-height:1;padding:2px 6px;
          border-radius:6px;">×</button>
        <div style="display:flex;align-items:flex-start;gap:10px;">
          <div style="font-size:28px;line-height:1;margin-top:2px;">${phaseIcon(info.phase)}</div>
          <div style="flex:1;min-width:0;">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="font-size:20px;font-weight:700;color:#fff;letter-spacing:-.01em;">${name}</span>
              ${sleepBadge}
            </div>
            <div id="time-${name.replace(/\s/g,'_')}" style="font-size:36px;font-weight:800;color:#fff;letter-spacing:-.02em;line-height:1.1;margin-top:2px;font-variant-numeric:tabular-nums;">${info.timeStr}</div>
            <div style="font-size:13px;color:#ffffffbb;margin-top:2px;">${info.weekday}, ${info.day} ${info.month} ${info.year}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;flex-wrap:wrap;gap:6px;">
          <span style="font-size:13px;color:#ffffffaa;">${info.diffLabel}</span>
          <div style="flex:1;min-width:120px;max-width:220px;">${cityBar}</div>
        </div>
      `;
      card.querySelector('.rm-btn').addEventListener('click', e => {
        e.stopPropagation();
        selected = selected.filter(s => s !== name);
        ctx.setState({ cities: selected });
        renderAll();
      });
      cardsEl.appendChild(card);
    });
  }

  function buildCityBar(info) {
    // 24 slots, highlight 9-17 as work hours, mark current hour
    const HOURS = 24;
    const slots = Array.from({length: HOURS}, (_, h) => {
      const isWork = h >= 9 && h < 17;
      const isCurrent = h === info.hour24;
      const isDawn  = h >= 5 && h < 7;
      const isDusk  = h >= 19 && h < 22;
      const isNight = h < 5 || h >= 22;
      let bg = isWork ? '#ffffff35' : isNight ? '#00000040' : '#ffffff18';
      if (isDawn || isDusk) bg = '#ffffff22';
      if (isCurrent) bg = '#fff';
      return `<div title="${h}:00" style="flex:1;height:8px;background:${bg};border-radius:2px;margin:0 .5px;${isCurrent?'box-shadow:0 0 4px #fff8;':''}"></div>`;
    }).join('');
    return `<div style="display:flex;height:8px;border-radius:3px;overflow:hidden;opacity:.85;">${slots}</div>`;
  }

  function renderAll() {
    renderCards();
    renderOverlapBar();
  }

  renderAll();

  // ── Tick ───────────────────────────────────────────────────────────────────
  let interval = setInterval(() => {
    selected.forEach(name => {
      const id = 'time-' + name.replace(/\s/g,'_');
      const el = cardsEl.querySelector('#' + id);
      if (!el) return;
      const info = getCityInfo(name);
      if (info) el.textContent = info.timeStr;
    });
  }, 1000);
  ctx.onCleanup(() => clearInterval(interval));
}
