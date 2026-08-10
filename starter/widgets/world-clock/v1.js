export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  const cities = [
    { name: 'London',   tz: 'Europe/London' },
    { name: 'New York', tz: 'America/New_York' },
    { name: 'Tokyo',    tz: 'Asia/Tokyo' },
    { name: 'Sydney',   tz: 'Australia/Sydney' },
  ];

  // Inject fonts + base styles
  const style = document.createElement('style');
  style.textContent = `
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;600;700&display=swap');
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .wc-root {
      width: 100%; height: 100%;
      background: ${colors.background};
      display: flex; flex-direction: column;
      font-family: 'Inter', sans-serif;
      padding: 16px;
      gap: 10px;
      overflow: hidden;
    }
    .wc-card {
      flex: 1;
      border-radius: 14px;
      background: ${dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)'};
      border: 1px solid ${dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.09)'};
      display: flex;
      align-items: center;
      padding: 12px 20px;
      gap: 16px;
      min-height: 0;
    }
    .wc-dot {
      width: 10px; height: 10px; border-radius: 50%;
      flex-shrink: 0;
    }
    .wc-city {
      flex: 0 0 110px;
      font-size: clamp(14px, 2.2vw, 20px);
      font-weight: 600;
      color: ${colors.text};
      white-space: nowrap;
    }
    .wc-time {
      flex: 1;
      font-size: clamp(28px, 5.5vw, 64px);
      font-weight: 300;
      letter-spacing: -1px;
      color: ${colors.text};
      white-space: nowrap;
    }
    .wc-time span.wc-ampm {
      font-size: 0.45em;
      font-weight: 400;
      opacity: 0.6;
      margin-left: 4px;
      vertical-align: middle;
    }
    .wc-right {
      text-align: right;
      flex-shrink: 0;
      min-width: 120px;
    }
    .wc-date {
      font-size: clamp(11px, 1.5vw, 15px);
      font-weight: 400;
      color: ${colors.text};
      opacity: 0.65;
      white-space: nowrap;
    }
    .wc-offset {
      font-size: clamp(10px, 1.3vw, 13px);
      font-weight: 600;
      margin-top: 2px;
      white-space: nowrap;
    }
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'wc-root';
  ctx.mount.appendChild(root);

  // Accent colors per city
  const accents = ['#4A90E2', '#E25C4A', '#E2B44A', '#4AE2A0'];

  // Hour dots (0-23) to hue approach — color based on time of day
  function dotColor(hour) {
    if (hour >= 6 && hour < 12)  return '#F5A623'; // morning
    if (hour >= 12 && hour < 18) return '#4AE2A0'; // afternoon
    if (hour >= 18 && hour < 22) return '#E25C4A'; // evening
    return '#6B7FD7'; // night
  }

  // Get local offset in minutes
  function localOffsetMinutes() {
    return -new Date().getTimezoneOffset();
  }

  // Get offset minutes for a timezone at current time
  function tzOffsetMinutes(tz) {
    const now = new Date();
    // Use Intl to figure out the UTC offset in that tz
    const utcStr = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
    const tzStr  = new Date(now.toLocaleString('en-US', { timeZone: tz }));
    return (tzStr - utcStr) / 60000;
  }

  function formatOffset(diffMins) {
    if (diffMins === 0) return 'Same as you';
    const sign = diffMins > 0 ? '+' : '−';
    const abs = Math.abs(diffMins);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    const hStr = `${sign}${h}h`;
    const mStr = m ? ` ${m}m` : '';
    return `${hStr}${mStr} from you`;
  }

  // Build card DOM for each city
  const cards = cities.map((city, i) => {
    const card = document.createElement('div');
    card.className = 'wc-card';

    const dot = document.createElement('div');
    dot.className = 'wc-dot';
    dot.style.background = accents[i];

    const cityEl = document.createElement('div');
    cityEl.className = 'wc-city';
    cityEl.textContent = city.name;

    const timeEl = document.createElement('div');
    timeEl.className = 'wc-time';

    const right = document.createElement('div');
    right.className = 'wc-right';

    const dateEl = document.createElement('div');
    dateEl.className = 'wc-date';

    const offsetEl = document.createElement('div');
    offsetEl.className = 'wc-offset';
    offsetEl.style.color = accents[i];

    right.appendChild(dateEl);
    right.appendChild(offsetEl);
    card.appendChild(dot);
    card.appendChild(cityEl);
    card.appendChild(timeEl);
    card.appendChild(right);
    root.appendChild(card);

    return { city, timeEl, dateEl, offsetEl, dot };
  });

  function tick() {
    const localOff = localOffsetMinutes();

    cards.forEach(({ city, timeEl, dateEl, offsetEl, dot }) => {
      const now = new Date();

      // Time in city
      const timeStr = now.toLocaleString('en-US', {
        timeZone: city.tz,
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });

      // Parse hours for dot color
      const hourNum = parseInt(
        now.toLocaleString('en-US', { timeZone: city.tz, hour: 'numeric', hour12: false }),
        10
      );
      dot.style.background = dotColor(hourNum);

      // Split time and AM/PM for styling
      const [timePart, ampm] = timeStr.split(' ');
      timeEl.innerHTML = `${timePart}<span class="wc-ampm">${ampm}</span>`;

      // Date
      dateEl.textContent = now.toLocaleString('en-US', {
        timeZone: city.tz,
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });

      // Offset from local
      const cityOff = tzOffsetMinutes(city.tz);
      const diff = cityOff - localOff;
      offsetEl.textContent = formatOffset(diff);
    });
  }

  tick();
  const timer = setInterval(tick, 1000);
  ctx.onCleanup(() => {
    clearInterval(timer);
    style.remove();
  });

  ctx.onThemeChange((theme) => {
    root.style.background = theme.colors.background;
    // Re-apply card/text colors by re-writing the style sheet
    style.textContent = style.textContent
      .replace(/background: [^;]+;(\s*\/\* root \*\/)?/, `background: ${theme.colors.background};`);
    // Easiest approach: just re-render the entire style block
    // We'll rebuild it inline instead
    const cards2 = root.querySelectorAll('.wc-card');
    cards2.forEach(c => {
      c.style.background = theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)';
      c.style.borderColor = theme.dark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.09)';
    });
  });
}
