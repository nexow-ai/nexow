
export async function render(ctx) {
  // ── constants ──────────────────────────────────────────────────────────────
  const DEFAULT_TOPIC = 'climate change';
  const WINDOWS = [
    { label: '24 h', days: 1 },
    { label: '3 days', days: 3 },
    { label: '7 days', days: 7 },
    { label: '30 days', days: 30 },
  ];
  const LANGUAGES = [
    { label: 'All',        code: '' },
    { label: 'English',    code: 'English' },
    { label: 'Spanish',    code: 'Spanish' },
    { label: 'French',     code: 'French' },
    { label: 'German',     code: 'German' },
    { label: 'Arabic',     code: 'Arabic' },
    { label: 'Chinese',    code: 'Chinese' },
    { label: 'Russian',    code: 'Russian' },
    { label: 'Portuguese', code: 'Portuguese' },
    { label: 'Japanese',   code: 'Japanese' },
    { label: 'Hindi',      code: 'Hindi' },
  ];
  const TONE_COLORS = { neg: '#e05252', neu: '#f0a500', pos: '#4caf6e' };
  const DOC_API     = 'https://api.gdeltproject.org/api/v2/doc/doc';
  const CACHE_SECS  = 900;
  // GDELT's DOC API routinely takes 10–20 s to answer, so the proxy's 10 s default
  // would abort a perfectly healthy request. 30 s is the proxy's ceiling.
  const TIMEOUT_MS  = 30000;
  // GDELT rate-limits hard (HTTP 429) and the limit is erratic, so a busy answer is
  // retried with a growing wait. Retries bypass the proxy cache: the first attempt's
  // 429 is cached under the same URL and would otherwise be served straight back.
  const RETRY_WAITS = [15000, 25000, 40000, 60000];
  const STAGGER_MS  = 6000; // gap between consecutive GDELT calls

  // Approximate centres for the source countries GDELT reports (its English names).
  const COUNTRY_LL = {
    'Afghanistan':[33.9,67.7],'Albania':[41.2,20.2],'Algeria':[28.0,1.7],'Andorra':[42.5,1.5],'Angola':[-11.2,17.9],
    'Antigua and Barbuda':[17.1,-61.8],'Argentina':[-38.4,-63.6],'Armenia':[40.1,45.0],'Australia':[-25.3,133.8],
    'Austria':[47.5,14.6],'Azerbaijan':[40.1,47.6],'Bahamas':[25.0,-77.4],'The Bahamas':[25.0,-77.4],'Bahrain':[26.0,50.6],
    'Bangladesh':[23.7,90.4],'Barbados':[13.2,-59.5],'Belarus':[53.7,28.0],'Belgium':[50.5,4.5],'Belize':[17.2,-88.5],
    'Benin':[9.3,2.3],'Bermuda':[32.3,-64.8],'Bhutan':[27.5,90.4],'Bolivia':[-16.3,-63.6],'Bosnia and Herzegovina':[43.9,17.7],
    'Bosnia-Herzegovina':[43.9,17.7],'Botswana':[-22.3,24.7],'Brazil':[-14.2,-51.9],'Brunei':[4.5,114.7],'Bulgaria':[42.7,25.5],
    'Burkina Faso':[12.2,-1.6],'Burma':[21.9,95.9],'Myanmar':[21.9,95.9],'Burundi':[-3.4,29.9],'Cambodia':[12.6,104.9],
    'Cameroon':[7.4,12.4],'Canada':[56.1,-106.3],'Cape Verde':[16.0,-24.0],'Cayman Islands':[19.3,-81.3],
    'Central African Republic':[6.6,20.9],'Chad':[15.5,18.7],'Chile':[-35.7,-71.5],'China':[35.9,104.2],'Colombia':[4.6,-74.3],
    'Comoros':[-11.9,43.9],'Congo':[-0.2,15.8],'Republic of the Congo':[-0.2,15.8],'Democratic Republic of the Congo':[-4.0,21.8],
    'Costa Rica':[9.7,-83.8],"Cote d'Ivoire":[7.5,-5.5],'Ivory Coast':[7.5,-5.5],'Croatia':[45.1,15.2],'Cuba':[21.5,-77.8],
    'Cyprus':[35.1,33.4],'Czech Republic':[49.8,15.5],'Czechia':[49.8,15.5],'Denmark':[56.3,9.5],'Djibouti':[11.8,42.6],
    'Dominica':[15.4,-61.4],'Dominican Republic':[18.7,-70.2],'East Timor':[-8.9,125.7],'Timor-Leste':[-8.9,125.7],
    'Ecuador':[-1.8,-78.2],'Egypt':[26.8,30.8],'El Salvador':[13.8,-88.9],'Equatorial Guinea':[1.7,10.3],'Eritrea':[15.2,39.8],
    'Estonia':[58.6,25.0],'Eswatini':[-26.5,31.5],'Swaziland':[-26.5,31.5],'Ethiopia':[9.1,40.5],'Fiji':[-17.7,178.1],
    'Finland':[61.9,25.7],'France':[46.2,2.2],'Gabon':[-0.8,11.6],'Gambia':[13.4,-15.3],'The Gambia':[13.4,-15.3],
    'Georgia':[42.3,43.4],'Germany':[51.2,10.5],'Ghana':[7.9,-1.0],'Gibraltar':[36.1,-5.4],'Greece':[39.1,21.8],
    'Greenland':[71.7,-42.6],'Grenada':[12.1,-61.7],'Guam':[13.4,144.8],'Guatemala':[15.8,-90.2],'Guernsey':[49.5,-2.6],
    'Guinea':[9.9,-9.7],'Guinea-Bissau':[11.8,-15.2],'Guyana':[4.9,-58.9],'Haiti':[18.97,-72.3],'Honduras':[15.2,-86.2],
    'Hong Kong':[22.3,114.2],'Hungary':[47.2,19.5],'Iceland':[64.96,-19.0],'India':[20.6,78.96],'Indonesia':[-0.8,113.9],
    'Iran':[32.4,53.7],'Iraq':[33.2,43.7],'Ireland':[53.4,-8.2],'Isle of Man':[54.2,-4.5],'Israel':[31.0,34.9],
    'Italy':[41.9,12.6],'Jamaica':[18.1,-77.3],'Japan':[36.2,138.3],'Jersey':[49.2,-2.1],'Jordan':[30.6,36.2],
    'Kazakhstan':[48.0,66.9],'Kenya':[-0.02,37.9],'Kiribati':[1.9,-157.4],'Kosovo':[42.6,20.9],'Kuwait':[29.3,47.5],
    'Kyrgyzstan':[41.2,74.8],'Laos':[19.9,102.5],'Latvia':[56.9,24.6],'Lebanon':[33.9,35.9],'Lesotho':[-29.6,28.2],
    'Liberia':[6.4,-9.4],'Libya':[26.3,17.2],'Liechtenstein':[47.2,9.6],'Lithuania':[55.2,23.9],'Luxembourg':[49.8,6.1],
    'Macau':[22.2,113.5],'Macedonia':[41.6,21.7],'North Macedonia':[41.6,21.7],'Madagascar':[-18.8,46.9],'Malawi':[-13.3,34.3],
    'Malaysia':[4.2,101.98],'Maldives':[3.2,73.2],'Mali':[17.6,-4.0],'Malta':[35.9,14.4],'Marshall Islands':[7.1,171.2],
    'Mauritania':[21.0,-10.9],'Mauritius':[-20.3,57.6],'Mexico':[23.6,-102.6],'Micronesia':[7.4,150.6],'Moldova':[47.4,28.4],
    'Monaco':[43.7,7.4],'Mongolia':[46.9,103.8],'Montenegro':[42.7,19.4],'Morocco':[31.8,-7.1],'Mozambique':[-18.7,35.5],
    'Namibia':[-22.96,18.5],'Nauru':[-0.5,166.9],'Nepal':[28.4,84.1],'Netherlands':[52.1,5.3],'New Zealand':[-40.9,174.9],
    'Nicaragua':[12.9,-85.2],'Niger':[17.6,8.1],'Nigeria':[9.1,8.7],'North Korea':[40.3,127.5],'Norway':[60.5,8.5],
    'Oman':[21.5,55.9],'Pakistan':[30.4,69.3],'Palau':[7.5,134.6],'Palestine':[31.9,35.2],'West Bank':[31.9,35.2],
    'Gaza Strip':[31.4,34.3],'Panama':[8.5,-80.8],'Papua New Guinea':[-6.3,143.96],'Paraguay':[-23.4,-58.4],'Peru':[-9.2,-75.0],
    'Philippines':[12.9,121.8],'Poland':[51.9,19.1],'Portugal':[39.4,-8.2],'Puerto Rico':[18.2,-66.6],'Qatar':[25.4,51.2],
    'Romania':[45.9,24.97],'Russia':[61.5,105.3],'Rwanda':[-1.9,29.9],'Saint Kitts and Nevis':[17.4,-62.8],
    'Saint Lucia':[13.9,-60.98],'Saint Vincent and the Grenadines':[12.98,-61.3],'Samoa':[-13.8,-172.1],'San Marino':[43.9,12.5],
    'Sao Tome and Principe':[0.2,6.6],'Saudi Arabia':[23.9,45.1],'Senegal':[14.5,-14.5],'Serbia':[44.0,21.0],
    'Seychelles':[-4.7,55.5],'Sierra Leone':[8.5,-11.8],'Singapore':[1.35,103.8],'Slovakia':[48.7,19.7],'Slovenia':[46.2,14.995],
    'Solomon Islands':[-9.6,160.2],'Somalia':[5.2,46.2],'South Africa':[-30.6,22.9],'South Korea':[35.9,127.8],
    'South Sudan':[6.9,31.3],'Spain':[40.5,-3.7],'Sri Lanka':[7.9,80.8],'Sudan':[12.9,30.2],'Suriname':[3.9,-56.0],
    'Sweden':[60.1,18.6],'Switzerland':[46.8,8.2],'Syria':[34.8,38.97],'Taiwan':[23.7,120.96],'Tajikistan':[38.9,71.3],
    'Tanzania':[-6.4,34.9],'Thailand':[15.9,100.99],'Togo':[8.6,0.8],'Tonga':[-21.2,-175.2],'Trinidad and Tobago':[10.7,-61.2],
    'Tunisia':[33.9,9.5],'Turkey':[38.96,35.2],'Turkmenistan':[38.97,59.6],'Tuvalu':[-7.1,177.6],'Uganda':[1.4,32.3],
    'Ukraine':[48.4,31.2],'United Arab Emirates':[23.4,53.8],'United Kingdom':[55.4,-3.4],'United States':[37.1,-95.7],
    'Uruguay':[-32.5,-55.8],'Uzbekistan':[41.4,64.6],'Vanuatu':[-15.4,166.96],'Vatican City':[41.9,12.45],
    'Venezuela':[6.4,-66.6],'Vietnam':[14.1,108.3],'Yemen':[15.6,48.5],'Zambia':[-13.1,27.8],'Zimbabwe':[-19.0,29.2],
  };

  // ── persisted state ────────────────────────────────────────────────────────
  const saved        = ctx.state || {};
  let currentTopic   = saved.topic    || '';
  let currentDays    = saved.days     || 3;
  let currentLang    = saved.lang != null ? saved.lang : 'English';
  let isDefaultTopic = !saved.topic;
  let panelTab   = ['articles', 'countries', 'sources', 'themes', 'saved'].includes(saved.tab) ? saved.tab : 'articles';
  let colorMode  = saved.colorMode === 'fresh' ? 'fresh' : 'volume';
  let pins       = Array.isArray(saved.pins) ? saved.pins.slice(0, 12) : [];
  let bookmarks  = Array.isArray(saved.bookmarks) ? saved.bookmarks.slice(0, 60) : [];
  let kwFilter   = null;
  let lastFetch  = 0;
  let rangeList  = [];
  const persist = () => ctx.setState({ topic: isDefaultTopic ? '' : currentTopic, days: currentDays, lang: currentLang, tab: panelTab, colorMode, pins, bookmarks });

  // ── theme ──────────────────────────────────────────────────────────────────
  const C = ctx.theme.colors;
  const dark = ctx.theme.dark;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));

  // ── root layout ───────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; overflow:hidden;
    background:${C.background}; color:${C.text}; font-family:sans-serif;
    box-sizing:border-box;
  `;

  // toolbar
  const toolbar = document.createElement('div');
  toolbar.style.cssText = `
    display:flex; align-items:center; gap:6px; padding:8px 10px;
    flex-shrink:0; flex-wrap:wrap;
    border-bottom:1px solid ${C.grid};
  `;

  const searchInput = document.createElement('input');
  searchInput.placeholder = 'Search topic…';
  searchInput.value = currentTopic || DEFAULT_TOPIC;
  searchInput.style.cssText = `
    flex:1; min-width:120px; padding:5px 9px; border-radius:6px;
    border:1px solid ${C.grid}; background:${dark ? '#1e1e2e' : '#f5f5f5'};
    color:${C.text}; font-size:13px;
  `;

  const searchBtn = document.createElement('button');
  searchBtn.textContent = 'Search';
  searchBtn.style.cssText = `
    padding:5px 14px; border-radius:6px; border:none; cursor:pointer;
    background:${C.accent}; color:#fff; font-size:13px; font-weight:600;
    flex-shrink:0;
  `;

  // window selector
  const winSel = document.createElement('select');
  winSel.style.cssText = `
    padding:5px 7px; border-radius:6px; border:1px solid ${C.grid};
    background:${dark ? '#1e1e2e' : '#f5f5f5'}; color:${C.text}; font-size:13px;
  `;
  WINDOWS.forEach(w => {
    const o = document.createElement('option');
    o.value = w.days; o.textContent = w.label;
    if (w.days === currentDays) o.selected = true;
    winSel.appendChild(o);
  });

  // language selector
  const langSel = document.createElement('select');
  langSel.style.cssText = winSel.style.cssText;
  LANGUAGES.forEach(l => {
    const o = document.createElement('option');
    o.value = l.code; o.textContent = l.label;
    if (l.code === currentLang) o.selected = true;
    langSel.appendChild(o);
  });

  const pinBtn = document.createElement('button');
  pinBtn.style.cssText = `padding:4px 8px;border-radius:6px;border:1px solid ${C.grid};cursor:pointer;background:transparent;color:${C.text};font-size:13px;flex-shrink:0;`;
  toolbar.append(searchInput, winSel, langSel, pinBtn, searchBtn);

  // pinned topics + map colour mode + staleness
  const pinsBar = document.createElement('div');
  pinsBar.style.cssText = `display:flex;align-items:center;gap:5px;padding:4px 10px;flex-shrink:0;flex-wrap:wrap;border-bottom:1px solid ${C.grid};font-size:11px;`;
  const pinChips = document.createElement('div');
  pinChips.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;flex:1;min-width:0;align-items:center;';
  const modeBtn = document.createElement('button');
  modeBtn.style.cssText = `font-size:11px;border:1px solid ${C.grid};border-radius:10px;padding:1px 8px;cursor:pointer;background:transparent;color:${C.text};`;
  const staleEl = document.createElement('span');
  staleEl.style.cssText = `color:${C.text}88;white-space:nowrap;`;
  pinsBar.append(pinChips, modeBtn, staleEl);

  // status/notice bar
  const noticeBanner = document.createElement('div');
  noticeBanner.style.cssText = `
    padding:4px 12px; font-size:12px; flex-shrink:0; min-height:22px; box-sizing:border-box;
    background:${dark ? '#2a2a3a' : '#eef2ff'}; color:${C.text};
    border-bottom:1px solid ${C.grid}; display:none;
    white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
  `;

  function showNotice(msg, color) {
    noticeBanner.textContent = msg;
    noticeBanner.title = msg || '';
    noticeBanner.style.display = msg ? 'block' : 'none';
    noticeBanner.style.color = color || C.text;
  }

  // body row
  const body = document.createElement('div');
  body.style.cssText = `display:flex; flex:1; overflow:hidden; min-height:0;`;

  // map + timeline column
  const mapCol = document.createElement('div');
  mapCol.style.cssText = `display:flex; flex-direction:column; flex:1 1 0; min-width:0; min-height:0;`;

  const mapWrap = document.createElement('div');
  mapWrap.style.cssText = 'flex:1; min-height:0; position:relative;';
  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = 'position:absolute; inset:0;';
  mapWrap.appendChild(mapDiv);

  // loading overlay — GDELT is slow, so say so rather than show an empty map
  const loader = document.createElement('div');
  loader.style.cssText = `
    position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); z-index:500;
    background:${dark ? 'rgba(20,20,30,0.9)' : 'rgba(255,255,255,0.93)'}; color:${C.text};
    padding:8px 14px; border-radius:8px; font-size:12px; box-shadow:0 1px 6px rgba(0,0,0,.25);
    display:none; pointer-events:none; text-align:center; max-width:80%;
  `;
  mapWrap.appendChild(loader);
  function showLoader(msg) {
    loader.textContent = msg || '';
    loader.style.display = msg ? 'block' : 'none';
  }

  const timelineDiv = document.createElement('div');
  timelineDiv.style.cssText = `
    height:90px; flex-shrink:0; padding:4px 10px 6px;
    border-top:1px solid ${C.grid}; background:${dark ? '#12121c' : '#f7f7fa'};
    position:relative; user-select:none; box-sizing:border-box;
  `;

  mapCol.append(mapWrap, timelineDiv);

  // article list
  const listPanel = document.createElement('div');
  listPanel.style.cssText = `
    width:300px; flex-shrink:0; overflow-y:auto; border-left:1px solid ${C.grid};
    padding:8px 6px; display:flex; flex-direction:column; gap:6px; box-sizing:border-box;
  `;

  body.append(mapCol, listPanel);
  ctx.mount.append(toolbar, pinsBar, noticeBanner, body);

  // narrow tiles stack the list under the map instead of squeezing the map away
  function applyLayout() {
    const narrow = ctx.mount.clientWidth < 620;
    body.style.flexDirection = narrow ? 'column' : 'row';
    listPanel.style.width = narrow ? 'auto' : '300px';
    listPanel.style.height = narrow ? '34%' : 'auto';
    listPanel.style.borderLeft = narrow ? 'none' : `1px solid ${C.grid}`;
    listPanel.style.borderTop = narrow ? `1px solid ${C.grid}` : 'none';
    timelineDiv.style.height = narrow ? '64px' : '90px';
  }
  applyLayout();

  // ── Leaflet ───────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, worldCopyJump: true, zoomSnap: 0.25 }).setView([25, 10], 1.5);
  L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution,
    maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  // legend: what a bubble means (the tone key lives on the timeline it colours)
  const legend = L.control({ position: 'bottomleft' });
  legend.onAdd = () => {
    const d = document.createElement('div');
    d.style.cssText = `
      background:${dark ? 'rgba(20,20,30,0.88)' : 'rgba(255,255,255,0.9)'};
      padding:3px 8px; border-radius:8px; font-size:11px; line-height:1.5;
      color:${C.text}; box-shadow:0 1px 5px rgba(0,0,0,.3);
    `;
    d.innerHTML = `
      <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${C.accent};opacity:.75;vertical-align:-1px"></span>
      Articles by source country
    `;
    return d;
  };
  legend.addTo(map);

  const bubbleLayer = L.layerGroup().addTo(map);

  function toneColor(tone) {
    if (tone == null) return TONE_COLORS.neu;
    if (tone > 2)  return TONE_COLORS.pos;
    if (tone < -2) return TONE_COLORS.neg;
    return TONE_COLORS.neu;
  }

  // ── time buckets ──────────────────────────────────────────────────────────
  // GDELT timelines come at 15-minute to daily resolution depending on the window;
  // everything (articles included) is folded into one bucket size per window.
  function bucketHours(days) { return days <= 1 ? 1 : days <= 3 ? 3 : days <= 7 ? 6 : 24; }

  function parseGdeltDate(s) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T?(\d{2})(\d{2})(\d{2}))?/.exec(String(s || ''));
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }

  function bucketKey(ms, hours) {
    const step = hours * 3600000;
    return new Date(Math.floor(ms / step) * step).toISOString().slice(0, 13);
  }

  function bucketRange(days, hours) {
    const step = hours * 3600000;
    const end = Math.floor(Date.now() / step) * step;
    const start = end - Math.ceil((days * 24) / hours) * step + step;
    const keys = [];
    for (let t = start; t <= end; t += step) keys.push(new Date(t).toISOString().slice(0, 13));
    return keys;
  }

  function bucketLabel(key, hours) {
    return hours >= 24 ? key.slice(5, 10) : `${key.slice(8, 10)} ${key.slice(11, 13)}h`;
  }

  // ── timeline state ─────────────────────────────────────────────────────────
  let volumeData   = [];   // [{ date: bucketKey, count, tone }]
  let volumeSource = '';   // 'sample' (from the article list) | 'gdelt' (full volume)
  let tlStatus     = '';   // quiet progress line for the background timeline calls
  let curHours     = bucketHours(currentDays);
  let brushStart   = null;
  let brushEnd     = null;
  let brushing     = false;
  let brushAnchor  = null;
  let brushMode    = null; // 'new'|'drag'|'left'|'right'
  let brushDragX   = null;
  let brushDragS   = null;
  let brushDragE   = null;
  const tlCanvas   = document.createElement('canvas');
  tlCanvas.style.cssText = 'width:100%;height:100%;display:block;cursor:crosshair;';
  timelineDiv.appendChild(tlCanvas);

  function tlGeom() {
    const W   = timelineDiv.clientWidth - 20;
    const n   = volumeData.length || 1;
    const bw  = Math.max(1, Math.floor(W / n) - 1);
    const gap = (W - bw * n) / (n + 1);
    return { W, n, bw, gap };
  }

  function drawTimeline() {
    const dpr = window.devicePixelRatio || 1;
    const W   = Math.max(10, timelineDiv.clientWidth - 20);
    const H   = Math.max(10, timelineDiv.clientHeight - 10);
    tlCanvas.width  = W * dpr;
    tlCanvas.height = H * dpr;
    tlCanvas.style.width  = W + 'px';
    tlCanvas.style.height = H + 'px';
    const g = tlCanvas.getContext('2d');
    g.scale(dpr, dpr);

    if (!volumeData.length) {
      g.fillStyle = C.text + '55';
      g.font = '11px sans-serif';
      g.textAlign = 'center';
      g.fillText('No volume data yet', W / 2, H / 2);
      return;
    }

    const { n, bw, gap } = tlGeom();
    const max = Math.max(...volumeData.map(d => d.count), 1);
    const baseH = H - 14;

    const brushIdx = () => {
      const si = volumeData.findIndex(d => d.date >= brushStart);
      const ei = volumeData.findIndex(d => d.date > brushEnd);
      return {
        x1: gap + (si < 0 ? 0 : si) * (bw + gap),
        x2: gap + ((ei < 0 ? n : ei) - 1) * (bw + gap) + bw,
      };
    };

    if (brushStart && brushEnd) {
      const { x1, x2 } = brushIdx();
      g.fillStyle = dark ? 'rgba(100,150,255,0.15)' : 'rgba(60,100,220,0.1)';
      g.fillRect(x1, 0, x2 - x1, baseH);
    }

    volumeData.forEach((d, i) => {
      const x  = gap + i * (bw + gap);
      const bh = d.count ? Math.max(2, Math.round((d.count / max) * (baseH - 4))) : 0;
      const inBrush = !brushStart || !brushEnd || (d.date >= brushStart && d.date <= brushEnd);
      g.fillStyle = !inBrush ? (dark ? '#333' : '#ccc') : d.tone == null ? C.accent : toneColor(d.tone);
      g.fillRect(x, baseH - bh, bw, bh);
    });

    if (brushStart && brushEnd) {
      const { x1, x2 } = brushIdx();
      g.strokeStyle = dark ? '#6699ff' : '#3355cc';
      g.lineWidth = 1.5;
      g.strokeRect(x1, 0, x2 - x1, baseH);
      [x1, x2].forEach(hx => {
        g.fillStyle = dark ? '#6699ff' : '#3355cc';
        g.fillRect(hx - 3, 0, 6, baseH);
      });
    }

    // axis labels
    g.fillStyle = C.text + '99';
    g.font = '10px sans-serif';
    g.textAlign = 'center';
    const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 64))));
    volumeData.forEach((d, i) => {
      if (i % labelEvery !== 0) return;
      g.fillText(bucketLabel(d.date, curHours), gap + i * (bw + gap) + bw / 2, H);
    });

    // what the bars are (left) and, once GDELT's tone series is in, what colours them (right)
    g.font = '10px sans-serif';
    g.fillStyle = C.text + '77';
    g.textAlign = 'left';
    g.fillText(tlStatus || (volumeSource === 'gdelt' ? 'articles / period' : 'listed articles / period'), 0, 9);
    if (volumeData.some(d => d.tone != null)) {
      const key = [['neg', '< −2'], ['neu', '±2'], ['pos', '> +2']];
      let x = W;
      g.textAlign = 'right';
      for (let i = key.length - 1; i >= 0; i--) {
        g.fillStyle = C.text + '99';
        g.fillText(key[i][1], x, 9);
        x -= g.measureText(key[i][1]).width + 3;
        g.fillStyle = TONE_COLORS[key[i][0]];
        g.fillRect(x - 7, 2, 7, 7);
        x -= 13;
      }
      g.fillStyle = C.text + '99';
      g.fillText('tone', x, 9);
    }
  }

  function xToDate(px) {
    const { bw, gap } = tlGeom();
    let best = 0, bestDist = Infinity;
    volumeData.forEach((d, i) => {
      const dist = Math.abs(gap + i * (bw + gap) + bw / 2 - px);
      if (dist < bestDist) { bestDist = dist; best = i; }
    });
    return volumeData[best]?.date || null;
  }

  function brushHitTest(px) {
    if (!brushStart || !brushEnd || !volumeData.length) return 'new';
    const { n, bw, gap } = tlGeom();
    const si  = volumeData.findIndex(d => d.date >= brushStart);
    const ei  = volumeData.findIndex(d => d.date > brushEnd);
    const x1  = gap + (si < 0 ? 0 : si) * (bw + gap);
    const x2  = gap + ((ei < 0 ? n : ei) - 1) * (bw + gap) + bw;
    if (Math.abs(px - x1) <= 6) return 'left';
    if (Math.abs(px - x2) <= 6) return 'right';
    if (px > x1 && px < x2) return 'drag';
    return 'new';
  }

  tlCanvas.addEventListener('mousedown', e => {
    if (!volumeData.length) return;
    brushing = true;
    const px = e.clientX - tlCanvas.getBoundingClientRect().left;
    brushMode = brushHitTest(px);
    if (brushMode === 'new') {
      brushAnchor = xToDate(px);
      brushStart  = brushAnchor;
      brushEnd    = brushAnchor;
    } else if (brushMode === 'drag') {
      brushDragX = px;
      brushDragS = brushStart;
      brushDragE = brushEnd;
    }
    drawTimeline();
  });

  function onMove(e) {
    if (!brushing || !volumeData.length) return;
    const px = e.clientX - tlCanvas.getBoundingClientRect().left;
    if (brushMode === 'new') {
      const d = xToDate(px);
      brushStart = d < brushAnchor ? d : brushAnchor;
      brushEnd   = d < brushAnchor ? brushAnchor : d;
    } else if (brushMode === 'drag') {
      const { n, bw, gap } = tlGeom();
      const iDelta = Math.round((px - brushDragX) / (bw + gap));
      const si = volumeData.findIndex(d => d.date === brushDragS);
      const ei = volumeData.findIndex(d => d.date === brushDragE);
      brushStart = volumeData[Math.max(0, Math.min(n - 1, si + iDelta))].date;
      brushEnd   = volumeData[Math.max(0, Math.min(n - 1, ei + iDelta))].date;
    } else if (brushMode === 'left') {
      const d = xToDate(px);
      brushStart = d < brushEnd ? d : brushEnd;
    } else if (brushMode === 'right') {
      const d = xToDate(px);
      brushEnd = d > brushStart ? d : brushStart;
    }
    drawTimeline();
    applyFilters();
  }

  function onUp() {
    if (!brushing) return;
    brushing = false;
    applyFilters();
  }

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  ctx.onCleanup(() => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  });

  tlCanvas.addEventListener('dblclick', () => {
    brushStart = null; brushEnd = null;
    drawTimeline();
    applyFilters();
  });

  const ro = new ResizeObserver(() => { applyLayout(); map.invalidateSize(); drawTimeline(); });
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  // ── data state ────────────────────────────────────────────────────────────
  let allArticles   = [];   // { url, title, domain, seendate, bucket, country, img }
  let countryFilter = null;
  let searchSeq     = 0;    // incremented per search; stale results ignored
  const timers      = new Set();

  function wait(ms) {
    return new Promise(resolve => {
      const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
      timers.add(t);
    });
  }
  function clearTimers() { timers.forEach(t => clearTimeout(t)); timers.clear(); }
  ctx.onCleanup(clearTimers);

  function applyFilters() {
    const inRange = brushStart && brushEnd
      ? allArticles.filter(a => a.bucket && a.bucket >= brushStart && a.bucket <= brushEnd)
      : allArticles;
    const kw = kwFilter ? inRange.filter(a => (a.title || '').toLowerCase().includes(kwFilter)) : inRange;
    rangeList = kw;
    renderMap(kw);
    renderList(countryFilter ? kw.filter(a => a.country === countryFilter) : kw);
  }

  // freshness colouring: green = coverage seen in the last hours, grey-blue = older
  function freshColor(list) {
    const now = Date.now();
    const ages = list.map(a => (a.seendate ? now - Date.parse(a.seendate) : 0)).filter(x => x >= 0);
    const avg = ages.length ? ages.reduce((p, c) => p + c, 0) / ages.length : 0;
    const f = Math.max(0, Math.min(1, 1 - avg / (currentDays * 86400000)));
    return `hsl(${Math.round(210 - f * 90)},70%,${dark ? 58 : 46}%)`;
  }

  function renderMap(articles) {
    bubbleLayer.clearLayers();
    const byCountry = new Map();
    articles.forEach(a => {
      if (!a.country || !COUNTRY_LL[a.country]) return;
      if (!byCountry.has(a.country)) byCountry.set(a.country, []);
      byCountry.get(a.country).push(a);
    });
    const max = Math.max(1, ...[...byCountry.values()].map(v => v.length));
    [...byCountry.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .forEach(([country, list]) => {
        const n = list.length;
        const active = !countryFilter || countryFilter === country;
        const marker = L.circleMarker(COUNTRY_LL[country], {
          radius: 5 + 20 * Math.sqrt(n / max),
          color: dark ? '#ffffff' : '#1d2433',
          weight: countryFilter === country ? 2.5 : 1,
          opacity: active ? 0.55 : 0.2,
          fillColor: colorMode === 'fresh' ? freshColor(list) : C.accent,
          fillOpacity: active ? 0.6 : 0.15,
        });
        const heads = [...list]
          .sort((x, y) => (y.seendate || '').localeCompare(x.seendate || ''))
          .slice(0, 3)
          .map(a => `<li style="margin:2px 0"><a href="${esc(a.url)}" target="_blank" rel="noopener" style="color:${C.accent}">${esc(a.title || '(no title)')}</a></li>`)
          .join('');
        marker.bindTooltip(`${esc(country)} · ${n} article${n !== 1 ? 's' : ''}`, { direction: 'top' });
        marker.bindPopup(`
          <div style="max-width:250px;font-family:sans-serif;font-size:12px">
            <b style="font-size:13px">${esc(country)}</b>
            <span style="color:#888"> · ${n} article${n !== 1 ? 's' : ''}</span>
            <ul style="padding-left:16px;margin:6px 0 2px">${heads}</ul>
          </div>
        `);
        marker.on('click', () => {
          countryFilter = countryFilter === country ? null : country;
          applyFilters();
        });
        bubbleLayer.addLayer(marker);
      });
  }

  // frame every country that has coverage — a new search, not a brush, moves the map
  function fitToBubbles() {
    const pts = [...new Set(allArticles.map(a => a.country))]
      .filter(c => COUNTRY_LL[c])
      .map(c => COUNTRY_LL[c]);
    if (pts.length >= 2) map.fitBounds(L.latLngBounds(pts), { padding: [24, 24], maxZoom: 4 });
    else if (pts.length === 1) map.setView(pts[0], 4);
  }

  // ── side panel: articles / countries / sources / themes / saved ─────────────
  const STOP = new Set('the and for with from that this these those after over into about new says say will has have had not but more than their they his her who what when how why can could would amid year years news says also been were are was its out'.split(' '));
  const chipCss = () => 'font-size:11px;border:1px solid ' + C.grid + ';border-radius:10px;padding:1px 8px;cursor:pointer;background:' + (dark ? '#1a1a2a' : '#f4f4f8') + ';color:' + C.text;
  const isSaved = (u) => bookmarks.some(x => x.url === u);

  function toggleBookmark(a) {
    if (isSaved(a.url)) bookmarks = bookmarks.filter(x => x.url !== a.url);
    else bookmarks = [{ url: a.url, title: a.title, domain: a.domain, country: a.country, seendate: a.seendate }, ...bookmarks].slice(0, 60);
    persist();
    applyFilters();
  }

  function articleCard(a) {
    const card = document.createElement('div');
    card.style.cssText = 'display:flex;gap:7px;padding:6px;border-radius:7px;background:' + (dark ? '#1a1a2a' : '#f4f4f8') + ';border:1px solid ' + C.grid + ';color:' + C.text + ';align-items:flex-start;flex-shrink:0;';
    const link = document.createElement('a');
    link.href = a.url; link.target = '_blank'; link.rel = 'noopener';
    link.style.cssText = 'display:flex;gap:7px;flex:1;min-width:0;text-decoration:none;color:inherit;align-items:flex-start;';
    const thumb = document.createElement('div');
    thumb.style.cssText = 'width:54px;height:40px;flex-shrink:0;border-radius:4px;overflow:hidden;background:' + (dark ? '#333' : '#dde1ea') + ';';
    if (a.img) {
      const img = document.createElement('img');
      img.src = ctx.image(a.img); img.loading = 'lazy';
      img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
      img.onerror = () => img.remove();
      thumb.appendChild(img);
    }
    const text = document.createElement('div');
    text.style.cssText = 'flex:1;min-width:0;';
    const when = a.seendate ? new Date(a.seendate).toISOString().slice(0, 16).replace('T', ' ') : '';
    text.innerHTML = '<div style="font-size:12px;font-weight:600;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">' + esc(a.title || '(no title)') + '</div>' +
      '<div style="font-size:10px;color:' + C.text + '88;margin-top:2px;">' + esc(a.domain) + (a.country ? ' &nbsp;·&nbsp; ' + esc(a.country) : '') + '</div>' +
      '<div style="font-size:10px;color:' + C.text + '66;">' + when + '</div>';
    link.append(thumb, text);
    const star = document.createElement('button');
    star.textContent = isSaved(a.url) ? '★' : '☆';
    star.title = isSaved(a.url) ? 'Remove from saved' : 'Save article';
    star.style.cssText = 'background:none;border:none;cursor:pointer;font-size:15px;color:' + (isSaved(a.url) ? C.accent : C.text + '88') + ';padding:0 2px;';
    star.addEventListener('click', () => toggleBookmark(a));
    card.append(link, star);
    return card;
  }

  function barRows(rows, onPick, activeKey) {
    const max = Math.max(1, ...rows.map(r => r.n));
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:3px;';
    rows.forEach(r => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;padding:1px 2px;border-radius:4px;' + (activeKey === r.key ? 'background:' + C.accent + '22;' : '');
      row.innerHTML = '<span style="width:92px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0;" title="' + esc(r.key) + '">' + esc(r.key) + '</span>' +
        '<svg viewBox="0 0 100 8" preserveAspectRatio="none" style="flex:1;height:8px;min-width:0"><rect width="100" height="8" fill="' + C.grid + '66"/><rect width="' + (100 * r.n / max).toFixed(1) + '" height="8" fill="' + C.accent + '"/></svg>' +
        '<span style="width:24px;text-align:right;color:' + C.text + '99">' + r.n + '</span>';
      row.addEventListener('click', () => onPick(r.key));
      wrap.appendChild(row);
    });
    return wrap;
  }

  function tally(list, f) {
    const m = new Map();
    list.forEach(a => { const k = f(a); if (k) m.set(k, (m.get(k) || 0) + 1); });
    return [...m.entries()].map(([key, n]) => ({ key, n })).sort((x, y) => y.n - x.n);
  }

  // country x time heatmap (top 8 source countries)
  function heatmap(list) {
    const keys = bucketRange(currentDays, curHours);
    const top = tally(list, a => a.country).slice(0, 8);
    if (!top.length || !keys.length) return null;
    const labW = 74, W = 280, cw = (W - labW) / keys.length, ch = 14;
    const cnt = {};
    list.forEach(a => { if (a.country && a.bucket) cnt[a.country + '|' + a.bucket] = (cnt[a.country + '|' + a.bucket] || 0) + 1; });
    const mx = Math.max(1, ...Object.values(cnt));
    let g = '';
    top.forEach((r, i) => {
      g += '<text x="0" y="' + (i * ch + 10) + '" font-size="9" fill="' + C.text + '" style="cursor:pointer" data-c="' + esc(r.key) + '">' + esc(r.key.slice(0, 13)) + '</text>';
      keys.forEach((k, j) => {
        const v = cnt[r.key + '|' + k] || 0;
        g += '<rect x="' + (labW + j * cw).toFixed(1) + '" y="' + (i * ch + 1) + '" width="' + Math.max(1, cw - 1).toFixed(1) + '" height="' + (ch - 2) + '" rx="1" fill="' + (v ? C.accent : C.grid) + '" fill-opacity="' + (v ? (0.2 + 0.8 * v / mx).toFixed(2) : 0.25) + '"><title>' + esc(r.key) + ' ' + bucketLabel(k, curHours) + ': ' + v + '</title></rect>';
      });
    });
    const d = document.createElement('div');
    d.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + (top.length * ch + 2) + '" style="width:100%;display:block">' + g + '</svg>';
    d.querySelectorAll('text[data-c]').forEach(t => t.addEventListener('click', () => { countryFilter = countryFilter === t.dataset.c ? null : t.dataset.c; applyFilters(); }));
    return d;
  }

  function renderList(articles) {
    listPanel.innerHTML = '';
    // tabs
    const tabs = document.createElement('div');
    tabs.style.cssText = 'display:flex;gap:3px;flex-shrink:0;flex-wrap:wrap;';
    [['articles', 'Articles'], ['countries', 'Countries'], ['sources', 'Sources'], ['themes', 'Themes'], ['saved', 'Saved' + (bookmarks.length ? ' ' + bookmarks.length : '')]].forEach(([id, label]) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'font-size:11px;padding:3px 7px;border-radius:6px;cursor:pointer;border:1px solid ' + C.grid + ';background:' + (panelTab === id ? C.accent : 'transparent') + ';color:' + (panelTab === id ? '#fff' : C.text) + ';';
      b.addEventListener('click', () => { panelTab = id; persist(); renderList(articles); });
      tabs.appendChild(b);
    });
    listPanel.appendChild(tabs);

    const head = document.createElement('div');
    head.style.cssText = 'font-size:11px;color:' + C.text + '88;padding:2px 4px;flex-shrink:0;display:flex;gap:6px;align-items:center;flex-wrap:wrap';
    head.textContent = articles.length + ' article' + (articles.length !== 1 ? 's' : '');
    if (countryFilter) {
      const chip = document.createElement('button');
      chip.textContent = countryFilter + ' ✕'; chip.title = 'Show every country'; chip.style.cssText = chipCss();
      chip.addEventListener('click', () => { countryFilter = null; ctx.emit('country', null); applyFilters(); });
      head.appendChild(chip);
    }
    if (kwFilter) {
      const chip = document.createElement('button');
      chip.textContent = '“' + kwFilter + '” ✕'; chip.title = 'Clear theme filter'; chip.style.cssText = chipCss();
      chip.addEventListener('click', () => { kwFilter = null; applyFilters(); });
      head.appendChild(chip);
    }
    listPanel.appendChild(head);

    const msg = (t) => { const e = document.createElement('div'); e.style.cssText = 'color:' + C.text + '66;font-size:12px;padding:10px 4px;'; e.textContent = t; listPanel.appendChild(e); };

    if (panelTab === 'saved') {
      if (!bookmarks.length) return msg('Nothing saved yet — press ☆ on an article to keep it across sessions.');
      bookmarks.forEach(a => listPanel.appendChild(articleCard(a)));
      return;
    }
    if (!articles.length) return msg(allArticles.length ? 'No articles in this range.' : 'Articles will appear here.');

    if (panelTab === 'countries') {
      const hm = heatmap(rangeList);
      if (hm) listPanel.appendChild(hm);
      const rows = tally(rangeList, a => a.country).slice(0, 15);
      listPanel.appendChild(barRows(rows, k => { countryFilter = countryFilter === k ? null : k; ctx.emit('country', countryFilter); applyFilters(); }, countryFilter));
    } else if (panelTab === 'sources') {
      const rows = tally(articles, a => a.domain).slice(0, 15);
      listPanel.appendChild(barRows(rows, k => { const hit = articles.find(a => a.domain === k); if (hit) window.open(hit.url, '_blank', 'noopener'); }));
    } else if (panelTab === 'themes') {
      const skip = new Set(currentTopic.toLowerCase().split(/\s+/));
      const m = new Map();
      articles.forEach(a => {
        new Set((a.title || '').toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter(w => w.length > 3 && !STOP.has(w) && !skip.has(w))).forEach(w => m.set(w, (m.get(w) || 0) + 1));
      });
      const words = [...m.entries()].filter(e => e[1] > 1).sort((x, y) => y[1] - x[1]).slice(0, 30);
      if (!words.length) return msg('Not enough repeated words in these headlines to show themes.');
      const cloud = document.createElement('div');
      cloud.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;align-items:baseline;';
      const top = words[0][1];
      words.forEach(([w, n]) => {
        const c = document.createElement('button');
        c.textContent = w + ' ' + n;
        c.style.cssText = chipCss() + ';font-size:' + (10 + Math.round(4 * n / top)) + 'px;' + (kwFilter === w ? 'background:' + C.accent + ';color:#fff;' : '');
        c.addEventListener('click', () => { kwFilter = kwFilter === w ? null : w; applyFilters(); });
        cloud.appendChild(c);
      });
      listPanel.appendChild(cloud);
    } else {
      [...articles].sort((x, y) => (y.seendate || '').localeCompare(x.seendate || '')).forEach(a => listPanel.appendChild(articleCard(a)));
    }
  }

  // ── pins, staleness, map mode ────────────────────────────────────────────
  function renderPins() {
    pinBtn.textContent = pins.includes(currentTopic) ? '★' : '☆';
    pinBtn.title = pins.includes(currentTopic) ? 'Unpin this topic' : 'Pin this topic';
    modeBtn.textContent = 'Bubbles: ' + (colorMode === 'fresh' ? 'freshness' : 'volume');
    pinChips.innerHTML = '';
    if (!pins.length) { const h = document.createElement('span'); h.style.color = C.text + '66'; h.textContent = 'Pin a topic with ☆ to jump back to it'; pinChips.appendChild(h); }
    pins.forEach(p => {
      const c = document.createElement('button');
      c.textContent = p;
      c.title = 'Search this topic';
      c.style.cssText = chipCss() + (p === currentTopic ? ';border-color:' + C.accent : '');
      c.addEventListener('click', () => { searchInput.value = p; triggerSearch(); });
      const x = document.createElement('button');
      x.textContent = '✕'; x.title = 'Unpin';
      x.style.cssText = 'background:none;border:none;cursor:pointer;color:' + C.text + '88;font-size:10px;padding:0 4px 0 0;margin-left:-3px;';
      x.addEventListener('click', () => { pins = pins.filter(q => q !== p); persist(); renderPins(); });
      pinChips.append(c, x);
    });
  }
  pinBtn.addEventListener('click', () => {
    const t = currentTopic || searchInput.value.trim() || DEFAULT_TOPIC;
    pins = pins.includes(t) ? pins.filter(x => x !== t) : [t, ...pins].slice(0, 12);
    persist(); renderPins();
  });
  modeBtn.addEventListener('click', () => { colorMode = colorMode === 'fresh' ? 'volume' : 'fresh'; persist(); renderPins(); applyFilters(); });

  function updateStale() {
    if (!lastFetch) { staleEl.textContent = ''; return; }
    const m = Math.floor((Date.now() - lastFetch) / 60000);
    staleEl.textContent = 'updated ' + (m < 1 ? 'just now' : m + ' min ago');
    staleEl.style.color = m >= 20 ? '#f0a500' : C.text + '88';
  }
  const staleTimer = setInterval(() => {
    updateStale();
    // GDELT refreshes every 15 min; re-ask quietly when the page is stale and in view
    if (lastFetch && Date.now() - lastFetch > 20 * 60000 && !document.hidden) { lastFetch = Date.now(); searchSeq++; doSearch(currentTopic || DEFAULT_TOPIC, currentDays, currentLang, searchSeq); }
  }, 60000);
  ctx.onCleanup(() => clearInterval(staleTimer));

  // ── GDELT fetch ───────────────────────────────────────────────────────────
  function docUrl(topic, lang, days, mode, extra) {
    let q = topic.trim();
    if (lang) q += ` sourcelang:${lang}`;
    return `${DOC_API}?query=${encodeURIComponent(q)}&mode=${mode}&format=json&timespan=${days}d${extra || ''}`;
  }

  // One GDELT call. Returns { kind, data, message } and NEVER throws.
  // kind: 'ok' | 'empty' | 'busy' (429, or no answer in time — both worth a retry)
  //     | 'message' (GDELT explained a bad query) | 'error'
  async function gdeltOnce(url, fresh) {
    try {
      const r = await ctx.data.http({ url, cacheSeconds: fresh ? 0 : CACHE_SECS, timeoutMs: TIMEOUT_MS });
      if (!r || typeof r.status !== 'number') {
        // the proxy itself gave up (GDELT too slow to connect or answer)
        return { kind: 'busy', message: (r && (r.statusMessage || r.message)) || 'no answer' };
      }
      if (r.status === 429) return { kind: 'busy' };
      const text = typeof r.text === 'string' ? r.text.trim() : '';
      if (r.status !== 200) {
        return { kind: 'error', message: `GDELT answered HTTP ${r.status}` };
      }
      if (r.data && typeof r.data === 'object') {
        return Object.keys(r.data).length ? { kind: 'ok', data: r.data } : { kind: 'empty' };
      }
      if (!text) return { kind: 'empty' };
      if (text.startsWith('<')) return { kind: 'error', message: 'GDELT served an error page instead of data' };
      // GDELT explains a query it will not run (too short, too common…) in plain text
      return { kind: 'message', message: text.split('\n')[0].slice(0, 180) };
    } catch (e) {
      // a rejected request is the proxy timing out or failing to reach GDELT: transient
      return { kind: 'busy', message: e && e.message ? e.message : String(e) };
    }
  }

  // Retries while GDELT says it is busy; reports each wait through onWait.
  async function gdelt(url, seq, attempts, onWait) {
    let res = await gdeltOnce(url, false);
    for (let i = 0; res.kind === 'busy' && i < attempts; i++) {
      const ms = RETRY_WAITS[Math.min(i, RETRY_WAITS.length - 1)];
      if (onWait) onWait(ms, i + 1);
      await wait(ms);
      if (seq !== searchSeq) return { kind: 'stale' };
      res = await gdeltOnce(url, true);
    }
    if (seq !== searchSeq) return { kind: 'stale' };
    return res;
  }

  function sampleTimeline(days) {
    const keys = bucketRange(days, curHours);
    const counts = {};
    allArticles.forEach(a => { if (a.bucket) counts[a.bucket] = (counts[a.bucket] || 0) + 1; });
    volumeData = keys.map(k => ({ date: k, count: counts[k] || 0, tone: null }));
    volumeSource = 'sample';
  }

  function foldSeries(points, days, how) {
    const keys = bucketRange(days, curHours);
    const acc = {};
    (points || []).forEach(p => {
      const ms = parseGdeltDate(p.date);
      if (ms == null || typeof p.value !== 'number') return;
      const k = bucketKey(ms, curHours);
      if (!acc[k]) acc[k] = { sum: 0, n: 0 };
      acc[k].sum += p.value; acc[k].n += 1;
    });
    return keys.map(k => {
      const a = acc[k];
      if (!a) return null;
      return how === 'sum' ? a.sum : a.sum / a.n;
    });
  }

  function restingNotice(topic) {
    if (isDefaultTopic) showNotice(`Showing default topic: ${topic} — search anything to switch`, C.text + '88');
    else showNotice('', C.text);
  }

  // ── main search ───────────────────────────────────────────────────────────
  async function doSearch(topic, days, lang, seq) {
    curHours = bucketHours(days);
    showLoader('Asking GDELT… it can take 20 s to answer');
    showNotice(`Loading coverage of "${topic}"…`, C.text + '99');

    // ── step 1: the article list (map + list + a first timeline) ─────────
    const art = await gdelt(docUrl(topic, lang, days, 'artlist', '&maxrecords=250'), seq, RETRY_WAITS.length, (ms, n) => {
      showNotice(`GDELT is busy — retrying in ${Math.round(ms / 1000)} s (attempt ${n + 1})…`, '#f0a500');
      showLoader(allArticles.length ? '' : 'GDELT is busy — waiting to retry…');
    });
    if (art.kind === 'stale') return;
    showLoader('');

    if (art.kind === 'busy') {
      showNotice('GDELT is still busy (rate-limited or not answering) after several tries — press Search to try again in a minute.', '#f0a500');
      return;
    }
    if (art.kind === 'message') {
      showNotice(`GDELT: ${art.message}`, '#f0a500');
      return;
    }
    if (art.kind === 'error') {
      showNotice(`Could not load GDELT: ${art.message}. Press Search to retry.`, '#e05252');
      return;
    }

    const rows = art.kind === 'ok' && Array.isArray(art.data.articles) ? art.data.articles : [];
    allArticles = rows.map(p => {
      const ms = parseGdeltDate(p.seendate);
      return {
        url:      p.url || '',
        title:    p.title || '',
        domain:   p.domain || '',
        seendate: ms != null ? new Date(ms).toISOString() : '',
        bucket:   ms != null ? bucketKey(ms, curHours) : null,
        country:  p.sourcecountry || '',
        img:      p.socialimage || '',
      };
    });

    brushStart = null; brushEnd = null;
    if (!allArticles.length) {
      volumeData = [];
      applyFilters(); drawTimeline();
      showNotice(`No coverage of "${topic}" in this window — try a broader query or another language.`, '#f0a500');
      return;
    }
    sampleTimeline(days);
    lastFetch = Date.now(); updateStale();
    applyFilters();
    fitToBubbles();
    restingNotice(topic);

    // The map and list are up; the two timeline calls run in the background and
    // report quietly on the timeline itself rather than in the banner.
    const setTl = (msg) => { tlStatus = msg; drawTimeline(); };

    // ── step 2: full article volume over the window (staggered) ──────────
    setTl('listed articles / period · full volume loading…');
    await wait(STAGGER_MS);
    if (seq !== searchSeq) return;
    const vol = await gdelt(docUrl(topic, lang, days, 'timelinevolraw'), seq, 3, (ms) => {
      setTl(`listed articles / period · GDELT busy, full volume in ${Math.round(ms / 1000)} s…`);
    });
    if (vol.kind === 'stale') return;
    const volPts = vol.kind === 'ok' ? vol.data.timeline?.[0]?.data : null;
    if (volPts && volPts.length) {
      const sums = foldSeries(volPts, days, 'sum');
      volumeData = volumeData.map((d, i) => ({ ...d, count: Math.round(sums[i] || 0) }));
      volumeSource = 'gdelt';
    }
    setTl('');

    // ── step 3: average tone per period colours the timeline ─────────────
    await wait(STAGGER_MS);
    if (seq !== searchSeq) return;
    const tone = await gdelt(docUrl(topic, lang, days, 'timelinetone'), seq, 3, () => {});
    if (tone.kind === 'stale') return;
    const tonePts = tone.kind === 'ok' ? tone.data.timeline?.[0]?.data : null;
    if (tonePts && tonePts.length) {
      const avgs = foldSeries(tonePts, days, 'avg');
      volumeData = volumeData.map((d, i) => ({ ...d, tone: avgs[i] }));
      drawTimeline();
    }
    restingNotice(topic);
  }

  // ── event wiring ──────────────────────────────────────────────────────────
  function triggerSearch() {
    const topic = searchInput.value.trim() || DEFAULT_TOPIC;
    const days  = parseInt(winSel.value, 10);
    const lang  = langSel.value;
    isDefaultTopic = false;
    currentTopic = topic; currentDays = days; currentLang = lang;
    kwFilter = null; lastFetch = 0; updateStale();
    persist(); renderPins();
    ctx.emit('topic', topic);
    allArticles = []; volumeData = []; countryFilter = null;
    volumeSource = ''; tlStatus = '';
    brushStart = null; brushEnd = null;
    clearTimers();
    applyFilters(); drawTimeline();
    searchSeq++;
    doSearch(topic, days, lang, searchSeq);
  }

  searchBtn.addEventListener('click', triggerSearch);
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') triggerSearch(); });
  winSel.addEventListener('change', triggerSearch);
  langSel.addEventListener('change', triggerSearch);

  // ── initial load ──────────────────────────────────────────────────────────
  const initTopic = currentTopic || DEFAULT_TOPIC;
  searchInput.value = initTopic;
  currentTopic = currentTopic || initTopic;
  renderPins();
  ctx.emit('topic', initTopic);
  renderList([]);
  drawTimeline();
  searchSeq++;
  doSearch(initTopic, currentDays, currentLang, searchSeq);
}
