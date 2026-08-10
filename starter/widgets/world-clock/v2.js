export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // --- City database (city name -> IANA timezone) ---
  const CITIES = [
    { name: 'London', tz: 'Europe/London' },
    { name: 'New York', tz: 'America/New_York' },
    { name: 'Tokyo', tz: 'Asia/Tokyo' },
    { name: 'Sydney', tz: 'Australia/Sydney' },
    { name: 'Los Angeles', tz: 'America/Los_Angeles' },
    { name: 'Chicago', tz: 'America/Chicago' },
    { name: 'Toronto', tz: 'America/Toronto' },
    { name: 'São Paulo', tz: 'America/Sao_Paulo' },
    { name: 'Buenos Aires', tz: 'America/Argentina/Buenos_Aires' },
    { name: 'Mexico City', tz: 'America/Mexico_City' },
    { name: 'Paris', tz: 'Europe/Paris' },
    { name: 'Berlin', tz: 'Europe/Berlin' },
    { name: 'Madrid', tz: 'Europe/Madrid' },
    { name: 'Rome', tz: 'Europe/Rome' },
    { name: 'Amsterdam', tz: 'Europe/Amsterdam' },
    { name: 'Stockholm', tz: 'Europe/Stockholm' },
    { name: 'Oslo', tz: 'Europe/Oslo' },
    { name: 'Helsinki', tz: 'Europe/Helsinki' },
    { name: 'Warsaw', tz: 'Europe/Warsaw' },
    { name: 'Vienna', tz: 'Europe/Vienna' },
    { name: 'Zurich', tz: 'Europe/Zurich' },
    { name: 'Brussels', tz: 'Europe/Brussels' },
    { name: 'Athens', tz: 'Europe/Athens' },
    { name: 'Istanbul', tz: 'Europe/Istanbul' },
    { name: 'Moscow', tz: 'Europe/Moscow' },
    { name: 'Dubai', tz: 'Asia/Dubai' },
    { name: 'Riyadh', tz: 'Asia/Riyadh' },
    { name: 'Karachi', tz: 'Asia/Karachi' },
    { name: 'Mumbai', tz: 'Asia/Kolkata' },
    { name: 'Delhi', tz: 'Asia/Kolkata' },
    { name: 'Dhaka', tz: 'Asia/Dhaka' },
    { name: 'Colombo', tz: 'Asia/Colombo' },
    { name: 'Kathmandu', tz: 'Asia/Kathmandu' },
    { name: 'Bangkok', tz: 'Asia/Bangkok' },
    { name: 'Jakarta', tz: 'Asia/Jakarta' },
    { name: 'Singapore', tz: 'Asia/Singapore' },
    { name: 'Kuala Lumpur', tz: 'Asia/Kuala_Lumpur' },
    { name: 'Manila', tz: 'Asia/Manila' },
    { name: 'Hong Kong', tz: 'Asia/Hong_Kong' },
    { name: 'Shanghai', tz: 'Asia/Shanghai' },
    { name: 'Beijing', tz: 'Asia/Shanghai' },
    { name: 'Seoul', tz: 'Asia/Seoul' },
    { name: 'Taipei', tz: 'Asia/Taipei' },
    { name: 'Osaka', tz: 'Asia/Tokyo' },
    { name: 'Auckland', tz: 'Pacific/Auckland' },
    { name: 'Melbourne', tz: 'Australia/Melbourne' },
    { name: 'Brisbane', tz: 'Australia/Brisbane' },
    { name: 'Perth', tz: 'Australia/Perth' },
    { name: 'Honolulu', tz: 'Pacific/Honolulu' },
    { name: 'Anchorage', tz: 'America/Anchorage' },
    { name: 'Denver', tz: 'America/Denver' },
    { name: 'Phoenix', tz: 'America/Phoenix' },
    { name: 'Miami', tz: 'America/New_York' },
    { name: 'Atlanta', tz: 'America/New_York' },
    { name: 'Boston', tz: 'America/New_York' },
    { name: 'Seattle', tz: 'America/Los_Angeles' },
    { name: 'San Francisco', tz: 'America/Los_Angeles' },
    { name: 'Las Vegas', tz: 'America/Los_Angeles' },
    { name: 'Vancouver', tz: 'America/Vancouver' },
    { name: 'Montreal', tz: 'America/Toronto' },
    { name: 'Cairo', tz: 'Africa/Cairo' },
    { name: 'Nairobi', tz: 'Africa/Nairobi' },
    { name: 'Lagos', tz: 'Africa/Lagos' },
    { name: 'Johannesburg', tz: 'Africa/Johannesburg' },
    { name: 'Casablanca', tz: 'Africa/Casablanca' },
    { name: 'Accra', tz: 'Africa/Accra' },
    { name: 'Lisbon', tz: 'Europe/Lisbon' },
    { name: 'Dublin', tz: 'Europe/Dublin' },
    { name: 'Reykjavik', tz: 'Atlantic/Reykjavik' },
    { name: 'Tashkent', tz: 'Asia/Tashkent' },
    { name: 'Almaty', tz: 'Asia/Almaty' },
    { name: 'Islamabad', tz: 'Asia/Karachi' },
    { name: 'Kabul', tz: 'Asia/Kabul' },
    { name: 'Tehran', tz: 'Asia/Tehran' },
    { name: 'Baghdad', tz: 'Asia/Baghdad' },
    { name: 'Beirut', tz: 'Asia/Beirut' },
    { name: 'Tel Aviv', tz: 'Asia/Jerusalem' },
    { name: 'Doha', tz: 'Asia/Qatar' },
    { name: 'Kuwait City', tz: 'Asia/Kuwait' },
    { name: 'Muscat', tz: 'Asia/Muscat' },
    { name: 'Colombo', tz: 'Asia/Colombo' },
    { name: 'Rangoon', tz: 'Asia/Rangoon' },
    { name: 'Yangon', tz: 'Asia/Rangoon' },
    { name: 'Ho Chi Minh City', tz: 'Asia/Ho_Chi_Minh' },
    { name: 'Hanoi', tz: 'Asia/Bangkok' },
    { name: 'Phnom Penh', tz: 'Asia/Phnom_Penh' },
    { name: 'Ulaanbaatar', tz: 'Asia/Ulaanbaatar' },
    { name: 'Vladivostok', tz: 'Asia/Vladivostok' },
    { name: 'Novosibirsk', tz: 'Asia/Novosibirsk' },
    { name: 'Yekaterinburg', tz: 'Asia/Yekaterinburg' },
  ];

  // Deduplicate by name
  const cityMap = new Map();
  for (const c of CITIES) cityMap.set(c.name, c);
  const ALL_CITIES = [...cityMap.values()];

  const DEFAULT_CITIES = ['London', 'New York', 'Tokyo', 'Sydney'];

  // Load persisted selections
  let selected = ctx.state.selectedCities || DEFAULT_CITIES;
  // Ensure valid
  selected = selected.filter(n => cityMap.has(n));
  if (selected.length === 0) selected = [...DEFAULT_CITIES];

  // Helper: get offset label
  function getOffsetLabel(tz) {
    const now = new Date();
    const local = now.getTime();
    const toMs = (zone) => {
      const parts = new Intl.DateTimeFormat('en', {
        timeZone: zone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false
      }).formatToParts(now);
      const g = k => parseInt(parts.find(p => p.type === k).value, 10);
      return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') === 24 ? 0 : g('hour'), g('minute'), g('second'));
    };
    const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const diff = (toMs(tz) - toMs(localTz)) / 3600000;
    if (diff === 0) return 'Same as you';
    const sign = diff > 0 ? '+' : '−';
    const abs = Math.abs(diff);
    const hrs = Math.floor(abs);
    const mins = Math.round((abs - hrs) * 60);
    let str = sign;
    if (hrs) str += `${hrs}h`;
    if (mins) str += `${mins > 9 ? mins : '0' + mins}m`;
    return `${str} from you`;
  }

  function getDotColor(hour) {
    if (hour >= 5 && hour < 12) return '#f59e0b';   // morning - amber
    if (hour >= 12 && hour < 17) return '#22c55e';  // afternoon - green
    if (hour >= 17 && hour < 21) return '#f97316';  // evening - orange
    return '#818cf8';                                 // night - indigo
  }

  function getCityTime(tz) {
    const now = new Date();
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
    }).format(now);
    const date = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, weekday: 'short', month: 'short', day: 'numeric'
    }).format(now);
    const hourStr = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour: '2-digit', hour12: false
    }).format(now);
    const hour = parseInt(hourStr, 10) % 24;
    return { time, date, hour };
  }

  // --- Build DOM ---
  ctx.mount.style.cssText = `background:${colors.background};font-family:system-ui,sans-serif;display:flex;flex-direction:column;height:100%;overflow:hidden;`;

  // Top bar: search
  const topBar = document.createElement('div');
  topBar.style.cssText = `padding:10px 12px 6px;flex-shrink:0;`;

  const searchWrap = document.createElement('div');
  searchWrap.style.cssText = `position:relative;`;

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.placeholder = '＋ Add a city…';
  searchInput.style.cssText = `
    width:100%;box-sizing:border-box;
    background:${dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'};
    border:1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'};
    border-radius:8px;padding:8px 12px;
    color:${colors.text};font-size:14px;outline:none;
  `;

  const dropdown = document.createElement('div');
  dropdown.style.cssText = `
    display:none;position:absolute;left:0;right:0;top:calc(100% + 4px);
    background:${dark ? '#1e2130' : '#fff'};
    border:1px solid ${dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'};
    border-radius:8px;z-index:100;max-height:200px;overflow-y:auto;
    box-shadow:0 8px 24px rgba(0,0,0,0.25);
  `;

  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(dropdown);
  topBar.appendChild(searchWrap);
  ctx.mount.appendChild(topBar);

  // Scrollable city list
  const listEl = document.createElement('div');
  listEl.style.cssText = `flex:1;overflow-y:auto;padding:0 10px 10px;display:flex;flex-direction:column;gap:8px;`;
  ctx.mount.appendChild(listEl);

  // Search logic
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();
    if (!q) { dropdown.style.display = 'none'; return; }
    const matches = ALL_CITIES.filter(c =>
      c.name.toLowerCase().includes(q) && !selected.includes(c.name)
    ).slice(0, 8);
    dropdown.innerHTML = '';
    if (matches.length === 0) {
      dropdown.style.display = 'none';
      return;
    }
    matches.forEach(city => {
      const item = document.createElement('div');
      item.textContent = city.name;
      item.style.cssText = `
        padding:9px 14px;cursor:pointer;font-size:14px;color:${colors.text};
        border-radius:6px;margin:3px;transition:background 0.1s;
      `;
      item.addEventListener('mouseenter', () => item.style.background = dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.07)');
      item.addEventListener('mouseleave', () => item.style.background = 'transparent');
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selected.push(city.name);
        ctx.setState({ selectedCities: selected });
        searchInput.value = '';
        dropdown.style.display = 'none';
        renderCities();
      });
      dropdown.appendChild(item);
    });
    dropdown.style.display = 'block';
  });

  searchInput.addEventListener('blur', () => {
    setTimeout(() => { dropdown.style.display = 'none'; }, 150);
  });

  searchInput.addEventListener('focus', () => {
    if (searchInput.value.trim()) searchInput.dispatchEvent(new Event('input'));
  });

  // Render city cards
  function renderCities() {
    listEl.innerHTML = '';
    if (selected.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `color:${colors.text};opacity:0.4;text-align:center;margin-top:40px;font-size:15px;`;
      empty.textContent = 'No cities added yet. Search above to add one.';
      listEl.appendChild(empty);
      return;
    }
    selected.forEach((name) => {
      const city = cityMap.get(name);
      if (!city) return;
      const { time, date, hour } = getCityTime(city.tz);
      const offset = getOffsetLabel(city.tz);
      const dot = getDotColor(hour);
      const isSame = offset === 'Same as you';

      const card = document.createElement('div');
      card.style.cssText = `
        background:${dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)'};
        border:1px solid ${dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'};
        border-radius:12px;padding:14px 16px;
        display:flex;align-items:center;gap:14px;
        position:relative;flex-shrink:0;
      `;
      card.dataset.city = name;

      // Dot
      const dotEl = document.createElement('div');
      dotEl.style.cssText = `width:11px;height:11px;border-radius:50%;background:${dot};flex-shrink:0;box-shadow:0 0 6px ${dot}88;`;

      // Left: name + date + offset
      const left = document.createElement('div');
      left.style.cssText = `flex:1;min-width:0;`;

      const nameEl = document.createElement('div');
      nameEl.textContent = name;
      nameEl.style.cssText = `font-size:clamp(13px,2vw,16px);font-weight:600;color:${colors.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;

      const metaEl = document.createElement('div');
      metaEl.style.cssText = `font-size:clamp(11px,1.5vw,13px);color:${colors.text};opacity:0.5;margin-top:2px;white-space:nowrap;`;
      metaEl.textContent = `${date}  ·  ${isSame ? 'Same as you' : offset}`;

      left.appendChild(nameEl);
      left.appendChild(metaEl);

      // Right: big time
      const timeEl = document.createElement('div');
      timeEl.style.cssText = `font-size:clamp(22px,4vw,36px);font-weight:700;letter-spacing:-0.5px;color:${colors.text};font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0;`;
      timeEl.dataset.tz = city.tz;
      timeEl.textContent = time;

      // Remove button
      const removeBtn = document.createElement('button');
      removeBtn.textContent = '×';
      removeBtn.title = `Remove ${name}`;
      removeBtn.style.cssText = `
        background:none;border:none;cursor:pointer;
        color:${colors.text};opacity:0.25;font-size:20px;line-height:1;
        padding:0 0 0 6px;flex-shrink:0;transition:opacity 0.15s;
      `;
      removeBtn.addEventListener('mouseenter', () => removeBtn.style.opacity = '0.7');
      removeBtn.addEventListener('mouseleave', () => removeBtn.style.opacity = '0.25');
      removeBtn.addEventListener('click', () => {
        selected = selected.filter(n => n !== name);
        ctx.setState({ selectedCities: selected });
        renderCities();
      });

      card.appendChild(dotEl);
      card.appendChild(left);
      card.appendChild(timeEl);
      card.appendChild(removeBtn);
      listEl.appendChild(card);
    });
  }

  // Tick: update times in place
  function tick() {
    listEl.querySelectorAll('[data-tz]').forEach(el => {
      const tz = el.dataset.tz;
      const { time } = getCityTime(tz);
      el.textContent = time;
    });
    // Update dots and dates too
    listEl.querySelectorAll('[data-city]').forEach(card => {
      const name = card.dataset.city;
      const city = cityMap.get(name);
      if (!city) return;
      const { date, hour } = getCityTime(city.tz);
      const offset = getOffsetLabel(city.tz);
      const isSame = offset === 'Same as you';
      const dotEl = card.querySelector('div[style*="border-radius:50%"]');
      const metaEl = card.querySelectorAll('div > div')[1];
      if (dotEl) {
        const c = getDotColor(hour);
        dotEl.style.background = c;
        dotEl.style.boxShadow = `0 0 6px ${c}88`;
      }
      if (metaEl) metaEl.textContent = `${date}  ·  ${isSame ? 'Same as you' : offset}`;
    });
  }

  renderCities();

  const interval = setInterval(tick, 1000);
  ctx.onCleanup(() => clearInterval(interval));
}
