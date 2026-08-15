export async function render(ctx) {
  const { colors, dark } = ctx.theme;

  // ── Layout ──────────────────────────────────────────────────────────────────
  ctx.mount.style.cssText = `
    display:flex; flex-direction:column; height:100%; background:${colors.background};
    color:${colors.text}; font-family:sans-serif; overflow:hidden;
  `;

  // Search bar
  const searchBar = document.createElement('div');
  searchBar.style.cssText = `
    display:flex; gap:8px; padding:10px 12px; border-bottom:1px solid ${colors.grid};
    flex-shrink:0; align-items:center;
  `;
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Search world news topic…';
  input.value = ctx.state.query || 'climate';
  input.style.cssText = `
    flex:1; padding:7px 12px; border-radius:6px; border:1px solid ${colors.grid};
    background:${dark ? '#1a1a2e' : '#f4f4f8'}; color:${colors.text};
    font-size:14px; outline:none;
  `;
  const btn = document.createElement('button');
  btn.textContent = 'Search';
  btn.style.cssText = `
    padding:7px 18px; border-radius:6px; border:none; cursor:pointer;
    background:${colors.accent}; color:#fff; font-size:14px; font-weight:600;
  `;
  const timespanSel = document.createElement('select');
  timespanSel.style.cssText = `
    padding:7px 8px; border-radius:6px; border:1px solid ${colors.grid};
    background:${dark ? '#1a1a2e' : '#f4f4f8'}; color:${colors.text};
    font-size:13px; cursor:pointer;
  `;
  [['24h','Last 24h'],['3d','Last 3 days'],['7d','Last 7 days']].forEach(([v,l]) => {
    const o = document.createElement('option'); o.value = v; o.textContent = l;
    if (v === (ctx.state.timespan || '3d')) o.selected = true;
    timespanSel.appendChild(o);
  });
  searchBar.append(input, timespanSel, btn);
  ctx.mount.appendChild(searchBar);

  // Body: map + list
  const body = document.createElement('div');
  body.style.cssText = `display:flex; flex:1; overflow:hidden; min-height:0;`;
  ctx.mount.appendChild(body);

  const mapDiv = document.createElement('div');
  mapDiv.style.cssText = `flex:1.5; min-width:0; height:100%; position:relative;`;
  body.appendChild(mapDiv);

  const listPanel = document.createElement('div');
  listPanel.style.cssText = `
    width:310px; flex-shrink:0; overflow-y:auto; border-left:1px solid ${colors.grid};
    padding:0; display:flex; flex-direction:column;
  `;
  body.appendChild(listPanel);

  const listHeader = document.createElement('div');
  listHeader.style.cssText = `
    padding:8px 12px; font-size:12px; font-weight:700; text-transform:uppercase;
    letter-spacing:.06em; color:${colors.text}; opacity:.5; border-bottom:1px solid ${colors.grid};
    flex-shrink:0;
  `;
  listHeader.textContent = 'Articles';
  listPanel.appendChild(listHeader);

  const listScroll = document.createElement('div');
  listScroll.style.cssText = `flex:1; overflow-y:auto; padding:4px 0;`;
  listPanel.appendChild(listScroll);

  // Status overlay on map
  const statusEl = document.createElement('div');
  statusEl.style.cssText = `
    position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
    font-size:15px; color:${colors.text}; background:${colors.background}cc;
    z-index:9999; pointer-events:none; text-align:center; padding:20px;
  `;
  statusEl.textContent = 'Loading map…';
  mapDiv.appendChild(statusEl);

  // ── Leaflet ──────────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);

  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom, zoomControl: true })
    .setView([20, 10], 2);

  const tiles = L.tileLayer(ctx.map.tileUrl('dataviz'), {
    attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom,
  }).addTo(map);

  ctx.onThemeChange(() => tiles.setUrl(ctx.map.tileUrl('dataviz')));

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => { ro.disconnect(); map.remove(); });

  // Marker cluster
  const mcLink1 = document.createElement('link');
  mcLink1.rel = 'stylesheet';
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet';
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.append(mcLink1, mcLink2);
  await import('https://esm.sh/leaflet.markercluster@1');
  let clusterGroup = null;

  // ── Country centroid table (ISO2 -> [lat,lng]) ───────────────────────────────
  // A compact lookup for GDELT's sourcecountry strings
  const CC = {
    'Afghanistan':[33.93,67.71],'Albania':[41.15,20.17],'Algeria':[28.03,1.66],
    'Angola':[-11.20,17.87],'Argentina':[-38.42,-63.62],'Armenia':[40.07,45.04],
    'Australia':[-25.27,133.78],'Austria':[47.52,14.55],'Azerbaijan':[40.14,47.58],
    'Bahrain':[26.00,50.55],'Bangladesh':[23.68,90.35],'Belarus':[53.71,27.95],
    'Belgium':[50.50,4.47],'Bolivia':[-16.29,-63.59],'Bosnia':[43.92,17.68],
    'Brazil':[-14.24,-51.93],'Bulgaria':[42.73,25.49],'Cambodia':[12.57,104.99],
    'Cameroon':[3.85,11.50],'Canada':[56.13,-106.35],'Chile':[-35.68,-71.54],
    'China':[35.86,104.20],'Colombia':[4.57,-74.30],'Congo':[[-0.23,15.83]],'Croatia':[45.10,15.20],
    'Cuba':[21.52,-77.78],'Czech Republic':[49.82,15.47],'Denmark':[56.26,9.50],
    'Ecuador':[-1.83,-78.18],'Egypt':[26.82,30.80],'Ethiopia':[9.15,40.49],
    'Finland':[61.92,25.75],'France':[46.23,2.21],'Germany':[51.17,10.45],
    'Ghana':[7.95,-1.02],'Greece':[39.07,21.82],'Guatemala':[15.78,-90.23],
    'Honduras':[15.20,-86.24],'Hong Kong':[22.32,114.17],'Hungary':[47.16,19.50],
    'India':[20.59,78.96],'Indonesia':[-0.79,113.92],'Iran':[32.43,53.69],
    'Iraq':[33.22,43.68],'Ireland':[53.41,-8.24],'Israel':[31.05,34.85],
    'Italy':[41.87,12.57],'Japan':[36.20,138.25],'Jordan':[30.59,36.24],
    'Kazakhstan':[48.02,66.92],'Kenya':[-0.02,37.91],'Kuwait':[29.31,47.48],
    'Lebanon':[33.85,35.86],'Libya':[26.34,17.23],'Lithuania':[55.17,23.88],
    'Luxembourg':[49.82,6.13],'Madagascar':[-18.77,46.87],'Malaysia':[4.21,108.03],
    'Mali':[17.57,-3.99],'Mexico':[23.63,-102.55],'Morocco':[31.79,-7.09],
    'Mozambique':[-18.67,35.53],'Myanmar':[21.91,95.96],'Nepal':[28.39,84.12],
    'Netherlands':[52.13,5.29],'New Zealand':[-40.90,174.89],'Nigeria':[9.08,8.68],
    'North Korea':[40.34,127.51],'Norway':[60.47,8.47],'Pakistan':[30.37,69.35],
    'Palestine':[31.95,35.23],'Panama':[8.54,-80.78],'Peru':[-9.19,-75.02],
    'Philippines':[12.88,121.77],'Poland':[51.92,19.15],'Portugal':[39.40,-8.22],
    'Qatar':[25.35,51.18],'Romania':[45.94,24.97],'Russia':[61.52,105.32],
    'Saudi Arabia':[23.89,45.08],'Senegal':[14.50,-14.45],'Serbia':[44.02,21.01],
    'Singapore':[1.35,103.82],'Slovakia':[48.67,19.70],'Somalia':[5.15,46.20],
    'South Africa':[-30.56,22.94],'South Korea':[35.91,127.77],'Spain':[40.46,-3.75],
    'Sri Lanka':[7.87,80.77],'Sudan':[12.86,30.22],'Sweden':[60.13,18.64],
    'Switzerland':[46.82,8.23],'Syria':[34.80,38.99],'Taiwan':[23.70,120.96],
    'Tanzania':[-6.37,34.89],'Thailand':[15.87,100.99],'Tunisia':[33.89,9.54],
    'Turkey':[38.96,35.24],'Uganda':[1.37,32.29],'Ukraine':[48.38,31.17],
    'United Arab Emirates':[23.42,53.85],'United Kingdom':[55.38,-3.44],
    'United States':[37.09,-95.71],'Uruguay':[-32.52,-55.77],'Venezuela':[6.42,-66.59],
    'Vietnam':[14.06,108.28],'Yemen':[15.55,48.52],'Zimbabwe':[-19.02,29.15],
  };

  // ── Parse seendate YYYYMMDDTHHMMSSZ ─────────────────────────────────────────
  function parseDate(s) {
    // "20260815T153000Z"
    try {
      const y=s.slice(0,4),mo=s.slice(4,6),d=s.slice(6,8);
      const h=s.slice(9,11),mi=s.slice(11,13),sec=s.slice(13,15);
      return new Date(`${y}-${mo}-${d}T${h}:${mi}:${sec}Z`);
    } catch { return null; }
  }
  function fmtDate(d) {
    if (!d) return '';
    return d.toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  }

  // ── Fetch & render ───────────────────────────────────────────────────────────
  async function doSearch(query, timespan) {
    if (!query.trim()) return;
    ctx.setState({ query, timespan });
    statusEl.style.display = 'flex';
    statusEl.textContent = `Searching "${query}"…`;
    listScroll.innerHTML = '';
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
    listHeader.textContent = 'Articles';

    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=artlist&format=json&maxrecords=250&timespan=${timespan}&sourcelang=english`;

    const res = await ctx.data.http({ url, cacheSeconds: 3600 });

    if (res.status === 429) {
      statusEl.textContent = 'GDELT is rate-limiting — try again in a few seconds.';
      return;
    }
    if (res.status !== 200 || !res.data) {
      statusEl.textContent = res.text?.slice(0,200) || `Error ${res.status} from GDELT`;
      return;
    }

    const articles = res.data.articles || [];
    if (!articles.length) {
      statusEl.textContent = `No articles found for "${query}"`;
      listHeader.textContent = '0 articles';
      return;
    }

    // Group by country, keep up to 5 articles per country for popup richness
    const byCountry = {};
    for (const art of articles) {
      const key = art.sourcecountry || 'Unknown';
      if (!byCountry[key]) byCountry[key] = [];
      byCountry[key].push(art);
    }

    clusterGroup = L.markerClusterGroup({ maxClusterRadius: 40 });
    let placed = 0;

    for (const [country, arts] of Object.entries(byCountry)) {
      const coord = CC[country];
      if (!coord || !coord[0] && coord[0] !== 0) continue;
      const [lat, lng] = Array.isArray(coord[0]) ? coord[0] : coord;

      // Jitter multiple same-country markers slightly
      const jLat = lat + (Math.random() - 0.5) * 1.5;
      const jLng = lng + (Math.random() - 0.5) * 1.5;

      const top = arts.slice(0, 5);
      const popHtml = top.map(a => {
        const d = parseDate(a.seendate);
        const img = a.socialimage ? `<img src="${ctx.image(a.socialimage)}" style="width:100%;height:80px;object-fit:cover;border-radius:4px;margin-bottom:6px;">` : '';
        return `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid #ccc">
          ${img}
          <a href="${a.url}" target="_blank" style="font-weight:600;font-size:12px;color:#2a7ae2;text-decoration:none;line-height:1.3;display:block;margin-bottom:3px">${a.title}</a>
          <div style="font-size:11px;color:#888">${a.domain} · ${fmtDate(d)}</div>
        </div>`;
      }).join('');

      const marker = L.marker([jLat, jLng]);
      marker.bindPopup(`<div style="max-width:260px;max-height:320px;overflow-y:auto">
        <div style="font-weight:700;margin-bottom:8px;font-size:13px">📰 ${country} — ${arts.length} article${arts.length>1?'s':''}</div>
        ${popHtml}
      </div>`, { maxWidth: 280 });
      clusterGroup.addLayer(marker);
      placed++;
    }

    map.addLayer(clusterGroup);

    if (placed > 0) {
      try { map.fitBounds(clusterGroup.getBounds(), { padding: [30, 30], maxZoom: 5 }); } catch {}
    }

    statusEl.style.display = 'none';
    listHeader.textContent = `${articles.length} article${articles.length>1?'s':''}`;

    // Side list — all articles sorted by date desc
    const sorted = [...articles].sort((a, b) => {
      const da = parseDate(a.seendate), db = parseDate(b.seendate);
      return (db || 0) - (da || 0);
    });

    sorted.forEach(art => {
      const d = parseDate(art.seendate);
      const item = document.createElement('div');
      item.style.cssText = `
        padding:9px 12px; border-bottom:1px solid ${colors.grid}; cursor:pointer;
        transition:background .15s;
      `;
      item.onmouseenter = () => item.style.background = dark ? '#ffffff18' : '#00000010';
      item.onmouseleave = () => item.style.background = '';

      const img = art.socialimage
        ? `<img src="${ctx.image(art.socialimage)}" style="width:48px;height:36px;object-fit:cover;border-radius:4px;flex-shrink:0;" onerror="this.style.display='none'">`
        : `<div style="width:48px;height:36px;background:${colors.grid};border-radius:4px;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:18px;">📰</div>`;

      item.innerHTML = `
        <div style="display:flex;gap:9px;align-items:flex-start">
          ${img}
          <div style="flex:1;min-width:0">
            <div style="font-size:12px;font-weight:600;line-height:1.35;margin-bottom:3px;
              overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;">
              ${art.title}
            </div>
            <div style="font-size:10px;color:${colors.text};opacity:.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
              ${art.domain}${art.sourcecountry ? ' · ' + art.sourcecountry : ''} · ${fmtDate(d)}
            </div>
          </div>
        </div>
      `;
      item.addEventListener('click', () => window.open(art.url, '_blank'));
      listScroll.appendChild(item);
    });
  }

  // ── Wire search triggers ─────────────────────────────────────────────────────
  btn.addEventListener('click', () => doSearch(input.value.trim(), timespanSel.value));
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') doSearch(input.value.trim(), timespanSel.value);
  });
  timespanSel.addEventListener('change', () => {
    if (input.value.trim()) doSearch(input.value.trim(), timespanSel.value);
  });

  // Initial load
  await doSearch(input.value.trim() || 'climate', timespanSel.value);
}
