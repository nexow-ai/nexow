
export async function render(ctx) {
  const C = ctx.theme.colors;

  // ── SPARQL presets ──────────────────────────────────────────────────────────
  const PRESETS = [
    {
      id: 'volcanoes',
      label: '🌋 Volcanoes',
      sparql: `SELECT ?item ?itemLabel ?coord ?elevation ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q8072 .
  ?item wdt:P1246 ?gvpId .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P2044 ?elevation }
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 1300`
    },
    {
      id: 'nuclear',
      label: '⚛️ Nuclear Reactors',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?status ?statusLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q11180 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P5817 ?status }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 2000`
    },
    {
      id: 'buildings',
      label: '🏙️ Tall Buildings',
      sparql: `SELECT ?item ?itemLabel ?coord ?height ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q41176 .
  ?item wdt:P2048 ?height .
  ?item wdt:P625 ?coord .
  FILTER(?height >= 200)
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} ORDER BY DESC(?height) LIMIT 500`
    },
    {
      id: 'unesco',
      label: '🏛️ UNESCO Sites',
      sparql: `SELECT ?item ?itemLabel ?coord ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q9259 .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 1200`
    },
    {
      id: 'airports',
      label: '✈️ Airports',
      sparql: `SELECT ?item ?itemLabel ?coord ?iata ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1airports .
  ?item wdt:P238 ?iata .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 3000`
    }
  ];

  // Fix airports query
  PRESETS[4].sparql = `SELECT ?item ?itemLabel ?coord ?iata ?country ?countryLabel ?image WHERE {
  ?item wdt:P31/wdt:P279* wd:Q1248784 .
  ?item wdt:P238 ?iata .
  ?item wdt:P625 ?coord .
  OPTIONAL { ?item wdt:P17 ?country }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
} LIMIT 2000`;

  const SPARQL_URL = 'https://query.wikidata.org/sparql';

  // ── Restore state ───────────────────────────────────────────────────────────
  let activeId = ctx.state.activeId || 'volcanoes';
  let customQueries = ctx.state.customQueries || {};  // id -> edited sparql

  // ── Cache helpers ───────────────────────────────────────────────────────────
  async function loadCache(id) {
    try {
      const v = await ctx.store.get('cache:' + id);
      return v || null;
    } catch { return null; }
  }
  async function saveCache(id, rows, vars) {
    try {
      await ctx.store.put('cache:' + id, { rows, vars, ts: Date.now() });
    } catch {}
  }

  // ── SPARQL runner ───────────────────────────────────────────────────────────
  async function runSparql(sparql) {
    const res = await ctx.data.http({
      url: SPARQL_URL + '?format=json',
      method: 'POST',
      body: sparql,
      headers: { 'Content-Type': 'application/sparql-query', 'Accept': 'application/sparql-results+json' },
      timeoutMs: 28000,
      cacheSeconds: 0
    });
    if (res.status !== 200) {
      // Extract meaningful error text
      const errText = res.text || '';
      const match = errText.match(/(?:ParseException|QueryException|error)[^\n]*/i);
      throw new Error(match ? match[0].trim() : `HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const bindings = res.data?.results?.bindings;
    if (!Array.isArray(bindings)) throw new Error('Unexpected response shape from Wikidata');
    return { bindings, vars: res.data.head?.vars || [] };
  }

  // ── Parse bindings ──────────────────────────────────────────────────────────
  function parseBindings(bindings, vars) {
    return bindings.map(b => {
      const row = {};
      vars.forEach(v => {
        const cell = b[v];
        if (!cell) { row[v] = null; return; }
        if (cell.type === 'uri') row[v] = cell.value;
        else row[v] = cell.value;
      });
      return row;
    });
  }

  // ── Detect mode ─────────────────────────────────────────────────────────────
  function detectMode(rows, vars) {
    const coordField = vars.find(v => rows.some(r => r[v] && r[v].startsWith('Point')));
    if (coordField) return { mode: 'map', coordField, reason: `Found coordinate field "${coordField}" — ${rows.filter(r => r[coordField] && r[coordField].startsWith('Point')).length} of ${rows.length} rows are mappable.` };
    const numField = vars.find(v => v !== 'item' && rows.some(r => r[v] !== null && !isNaN(Number(r[v]))));
    const labelField = vars.find(v => v.endsWith('Label') || v === 'label' || v === 'name');
    if (numField && labelField) return { mode: 'chart', numField, labelField, reason: `No coordinates found. Label field "${labelField}" + numeric field "${numField}" → bar chart.` };
    return { mode: 'table', reason: 'No coordinates or label+number pair found → table.' };
  }

  // ── Thumbnail URL ────────────────────────────────────────────────────────────
  function thumbUrl(imageUri, width = 120) {
    if (!imageUri) return null;
    const file = imageUri.replace('http://commons.wikimedia.org/wiki/Special:FilePath/', '').replace('https://commons.wikimedia.org/wiki/Special:FilePath/', '');
    const name = decodeURIComponent(file).replace(/ /g, '_');
    const hash = md5(name);
    return `https://upload.wikimedia.org/wikipedia/commons/thumb/${hash[0]}/${hash[0]}${hash[1]}/${encodeURIComponent(name)}/${width}px-${encodeURIComponent(name)}`;
  }

  function md5(str) {
    // Simple MD5 for Wikimedia Commons thumbnail path
    function safeAdd(x, y) { const lsw=(x&0xFFFF)+(y&0xFFFF); return (((x>>16)+(y>>16)+(lsw>>16))<<16)|(lsw&0xFFFF); }
    function bitRotateLeft(num, cnt) { return (num<<cnt)|(num>>>(32-cnt)); }
    function md5cmn(q,a,b,x,s,t){return safeAdd(bitRotateLeft(safeAdd(safeAdd(a,q),safeAdd(x,t)),s),b);}
    function md5ff(a,b,c,d,x,s,t){return md5cmn((b&c)|((~b)&d),a,b,x,s,t);}
    function md5gg(a,b,c,d,x,s,t){return md5cmn((b&d)|(c&(~d)),a,b,x,s,t);}
    function md5hh(a,b,c,d,x,s,t){return md5cmn(b^c^d,a,b,x,s,t);}
    function md5ii(a,b,c,d,x,s,t){return md5cmn(c^(b|(~d)),a,b,x,s,t);}
    function rhex(n){let s='';for(let j=0;j<4;j++)s+=('0'+((n>>(j*8+4))&0x0F).toString(16))+('0'+((n>>(j*8))&0x0F).toString(16));return s;}
    function wordsToMd5(M,N){
      let a=1732584193,b=-271733879,c=-1732584194,d=271733878;
      let i;
      for(i=64;i<=N;i+=64){
        let aa=a,bb=b,cc=c,dd=d;
        a=md5ff(a,b,c,d,M[i>>2+(0)],7,-680876936);d=md5ff(d,a,b,c,M[i>>2+1],12,-389564586);c=md5ff(c,d,a,b,M[i>>2+2],17,606105819);b=md5ff(b,c,d,a,M[i>>2+3],22,-1044525330);
        a=md5ff(a,b,c,d,M[i>>2+4],7,-176418897);d=md5ff(d,a,b,c,M[i>>2+5],12,1200080426);c=md5ff(c,d,a,b,M[i>>2+6],17,-1473231341);b=md5ff(b,c,d,a,M[i>>2+7],22,-45705983);
        a=md5ff(a,b,c,d,M[i>>2+8],7,1770035416);d=md5ff(d,a,b,c,M[i>>2+9],12,-1958414417);c=md5ff(c,d,a,b,M[i>>2+10],17,-42063);b=md5ff(b,c,d,a,M[i>>2+11],22,-1990404162);
        a=md5ff(a,b,c,d,M[i>>2+12],7,1804603682);d=md5ff(d,a,b,c,M[i>>2+13],12,-40341101);c=md5ff(c,d,a,b,M[i>>2+14],17,-1502002290);b=md5ff(b,c,d,a,M[i>>2+15],22,1236535329);
        a=md5gg(a,b,c,d,M[i>>2+1],5,-165796510);d=md5gg(d,a,b,c,M[i>>2+6],9,-1069501632);c=md5gg(c,d,a,b,M[i>>2+11],14,643717713);b=md5gg(b,c,d,a,M[i>>2+0],20,-373897302);
        a=md5gg(a,b,c,d,M[i>>2+5],5,-701558691);d=md5gg(d,a,b,c,M[i>>2+10],9,38016083);c=md5gg(c,d,a,b,M[i>>2+15],14,-660478335);b=md5gg(b,c,d,a,M[i>>2+4],20,-405537848);
        a=md5gg(a,b,c,d,M[i>>2+9],5,568446438);d=md5gg(d,a,b,c,M[i>>2+14],9,-1019803690);c=md5gg(c,d,a,b,M[i>>2+3],14,-187363961);b=md5gg(b,c,d,a,M[i>>2+8],20,1163531501);
        a=md5gg(a,b,c,d,M[i>>2+13],5,-1444681467);d=md5gg(d,a,b,c,M[i>>2+2],9,-51403784);c=md5gg(c,d,a,b,M[i>>2+7],14,1735328473);b=md5gg(b,c,d,a,M[i>>2+12],20,-1926607734);
        a=md5hh(a,b,c,d,M[i>>2+5],4,-378558);d=md5hh(d,a,b,c,M[i>>2+8],11,-2022574463);c=md5hh(c,d,a,b,M[i>>2+11],16,1839030562);b=md5hh(b,c,d,a,M[i>>2+14],23,-35309556);
        a=md5hh(a,b,c,d,M[i>>2+1],4,-1530992060);d=md5hh(d,a,b,c,M[i>>2+4],11,1272893353);c=md5hh(c,d,a,b,M[i>>2+7],16,-155497632);b=md5hh(b,c,d,a,M[i>>2+10],23,-1094730640);
        a=md5hh(a,b,c,d,M[i>>2+13],4,681279174);d=md5hh(d,a,b,c,M[i>>2+0],11,-358537222);c=md5hh(c,d,a,b,M[i>>2+3],16,-722521979);b=md5hh(b,c,d,a,M[i>>2+6],23,76029189);
        a=md5hh(a,b,c,d,M[i>>2+9],4,-640364487);d=md5hh(d,a,b,c,M[i>>2+12],11,-421815835);c=md5hh(c,d,a,b,M[i>>2+15],16,530742520);b=md5hh(b,c,d,a,M[i>>2+2],23,-995338651);
        a=md5ii(a,b,c,d,M[i>>2+0],6,-198630844);d=md5ii(d,a,b,c,M[i>>2+7],10,1126891415);c=md5ii(c,d,a,b,M[i>>2+14],15,-1416354905);b=md5ii(b,c,d,a,M[i>>2+5],21,-57434055);
        a=md5ii(a,b,c,d,M[i>>2+12],6,1700485571);d=md5ii(d,a,b,c,M[i>>2+3],10,-1894986606);c=md5ii(c,d,a,b,M[i>>2+10],15,-1051523);b=md5ii(b,c,d,a,M[i>>2+1],21,-2054922799);
        a=md5ii(a,b,c,d,M[i>>2+8],6,1873313359);d=md5ii(d,a,b,c,M[i>>2+15],10,-30611744);c=md5ii(c,d,a,b,M[i>>2+6],15,-1560198380);b=md5ii(b,c,d,a,M[i>>2+13],21,1309151649);
        a=md5ii(a,b,c,d,M[i>>2+4],6,-145523070);d=md5ii(d,a,b,c,M[i>>2+11],10,-1120210379);c=md5ii(c,d,a,b,M[i>>2+2],15,718787259);b=md5ii(b,c,d,a,M[i>>2+9],21,-343485551);
        a=safeAdd(a,aa);b=safeAdd(b,bb);c=safeAdd(c,cc);d=safeAdd(d,dd);
      }
      return [a,b,c,d];
    }
    function utf8Encode(s){
      let out='';
      for(let i=0;i<s.length;i++){
        const c=s.charCodeAt(i);
        if(c<128)out+=String.fromCharCode(c);
        else if(c<2048)out+=String.fromCharCode((c>>6)|192,c&63|128);
        else out+=String.fromCharCode((c>>12)|224,((c>>6)&63)|128,c&63|128);
      }
      return out;
    }
    function str2rstrMD5(s){
      const len8=s.length*8;
      const m=[];
      for(let i=0;i<s.length;i++)m[i>>2]|=s.charCodeAt(i)<<((i%4)*8);
      m[len8>>5]|=0x80<<((len8%32));
      m[(((len8+64)>>>9)<<4)+14]=len8;
      return wordsToMd5(m,len8);
    }
    const words = str2rstrMD5(utf8Encode(str));
    return words.map(rhex).join('');
  }

  // ── Format relative time ─────────────────────────────────────────────────────
  function relTime(ts) {
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff/60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
    return `${Math.floor(diff/86400)}d ago`;
  }

  // ── CSS ──────────────────────────────────────────────────────────────────────
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; }
    #wd-root {
      display: flex; flex-direction: column; height: 100%;
      background: ${C.background}; color: ${C.text}; font-family: system-ui, sans-serif; font-size: 13px;
    }
    #toolbar {
      display: flex; align-items: center; gap: 6px; padding: 8px 10px;
      border-bottom: 1px solid ${C.grid}; flex-wrap: wrap; flex-shrink: 0;
    }
    .preset-btn {
      padding: 5px 10px; border-radius: 6px; border: 1px solid ${C.grid};
      background: transparent; color: ${C.text}; cursor: pointer; font-size: 12px;
      transition: background 0.15s;
    }
    .preset-btn:hover { background: ${C.grid}; }
    .preset-btn.active { background: ${C.accent}22; border-color: ${C.accent}; color: ${C.accent}; font-weight: 600; }
    #edit-btn {
      margin-left: auto; padding: 5px 10px; border-radius: 6px;
      border: 1px solid ${C.grid}; background: transparent; color: ${C.text};
      cursor: pointer; font-size: 12px; white-space: nowrap;
    }
    #edit-btn:hover { background: ${C.grid}; }
    #editor-panel {
      border-bottom: 1px solid ${C.grid}; padding: 10px; flex-shrink: 0; display: none;
    }
    #sparql-editor {
      width: 100%; height: 160px; font-family: monospace; font-size: 12px;
      background: ${C.background}; color: ${C.text}; border: 1px solid ${C.grid};
      border-radius: 6px; padding: 8px; resize: vertical; tab-size: 2;
    }
    #editor-actions { display: flex; gap: 8px; margin-top: 8px; align-items: center; }
    .ed-btn {
      padding: 4px 12px; border-radius: 5px; border: 1px solid ${C.grid};
      cursor: pointer; font-size: 12px; background: transparent; color: ${C.text};
    }
    .ed-btn.primary { background: ${C.accent}; color: #fff; border-color: ${C.accent}; }
    .ed-btn:hover:not(.primary) { background: ${C.grid}; }
    #status-bar {
      padding: 4px 12px; font-size: 11px; border-bottom: 1px solid ${C.grid};
      display: flex; align-items: center; gap: 10px; flex-shrink: 0; min-height: 26px;
    }
    .mode-badge {
      display: inline-block; padding: 1px 7px; border-radius: 10px; font-size: 10px; font-weight: 700;
      background: ${C.accent}22; color: ${C.accent}; border: 1px solid ${C.accent}55;
    }
    .cached-badge {
      display: inline-block; padding: 1px 7px; border-radius: 10px; font-size: 10px;
      background: #f59e0b22; color: #f59e0b; border: 1px solid #f59e0b55; cursor: default;
    }
    .error-banner {
      padding: 6px 12px; background: ${ctx.theme.dark ? '#7f1d1d44' : '#fee2e2'};
      color: ${ctx.theme.dark ? '#fca5a5' : '#991b1b'};
      border-bottom: 1px solid ${ctx.theme.dark ? '#7f1d1d' : '#fecaca'};
      font-size: 11px; flex-shrink: 0; display: none;
    }
    #main-area { display: flex; flex: 1; overflow: hidden; }
    #map-container { flex: 1; min-width: 0; position: relative; }
    #map-div { width: 100%; height: 100%; }
    #table-panel {
      width: 300px; border-left: 1px solid ${C.grid}; display: flex; flex-direction: column;
      overflow: hidden; flex-shrink: 0;
    }
    #table-search {
      padding: 6px 8px; border: none; border-bottom: 1px solid ${C.grid};
      background: ${C.background}; color: ${C.text}; font-size: 12px; flex-shrink: 0;
    }
    #table-search:focus { outline: none; }
    #table-scroll { overflow-y: auto; flex: 1; }
    #data-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    #data-table th {
      position: sticky; top: 0; background: ${C.background};
      padding: 5px 6px; text-align: left; border-bottom: 1px solid ${C.grid};
      font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: ${C.text}88;
      cursor: pointer; user-select: none; white-space: nowrap;
    }
    #data-table th:hover { color: ${C.accent}; }
    #data-table td {
      padding: 5px 6px; border-bottom: 1px solid ${C.grid}22;
      max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    #data-table tr:hover td { background: ${C.grid}33; cursor: pointer; }
    .wd-link { font-size: 9px; vertical-align: super; margin-left: 2px;
      color: ${C.accent}; text-decoration: none; opacity: 0.8; }
    .wd-link:hover { opacity: 1; text-decoration: underline; }
    #chart-panel { flex: 1; overflow: hidden; display: flex; flex-direction: column; }
    #chart-canvas-wrap { flex: 1; overflow-y: auto; padding: 10px; }
    #hover-card {
      position: fixed; z-index: 9999; width: 240px;
      background: ${C.background}; border: 1px solid ${C.grid};
      border-radius: 8px; box-shadow: 0 4px 20px #0004;
      padding: 10px; display: none; pointer-events: none;
      font-size: 12px; line-height: 1.5;
    }
    #hover-card img { width: 100%; border-radius: 5px; margin-bottom: 6px; display: block; }
    #hover-card .hc-title { font-weight: 700; font-size: 13px; margin-bottom: 4px; }
    #hover-card .hc-detail { color: ${C.text}99; font-size: 11px; margin-bottom: 6px; }
    #hover-card .hc-links { display: flex; gap: 8px; }
    #hover-card .hc-links a {
      font-size: 11px; color: ${C.accent}; text-decoration: none;
      border: 1px solid ${C.accent}44; padding: 2px 8px; border-radius: 4px;
    }
    #hover-card .hc-links a:hover { background: ${C.accent}22; }
    .loading-overlay {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      background: ${C.background}bb; backdrop-filter: blur(2px); z-index: 100;
      flex-direction: column; gap: 8px; font-size: 13px; color: ${C.text}99;
    }
    .spinner {
      width: 28px; height: 28px; border: 3px solid ${C.grid};
      border-top-color: ${C.accent}; border-radius: 50%;
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  `;
  document.head.appendChild(style);

  // ── DOM ──────────────────────────────────────────────────────────────────────
  const root = document.createElement('div');
  root.id = 'wd-root';
  ctx.mount.appendChild(root);

  // Toolbar
  const toolbar = document.createElement('div');
  toolbar.id = 'toolbar';
  PRESETS.forEach(p => {
    const btn = document.createElement('button');
    btn.className = 'preset-btn' + (p.id === activeId ? ' active' : '');
    btn.textContent = p.label;
    btn.dataset.id = p.id;
    toolbar.appendChild(btn);
  });
  const editBtn = document.createElement('button');
  editBtn.id = 'edit-btn';
  editBtn.textContent = '{ } Edit SPARQL';
  toolbar.appendChild(editBtn);
  root.appendChild(toolbar);

  // Editor panel
  const editorPanel = document.createElement('div');
  editorPanel.id = 'editor-panel';
  const sparqlEditor = document.createElement('textarea');
  sparqlEditor.id = 'sparql-editor';
  sparqlEditor.spellcheck = false;
  editorPanel.appendChild(sparqlEditor);
  const editorActions = document.createElement('div');
  editorActions.id = 'editor-actions';
  const runBtn = document.createElement('button');
  runBtn.className = 'ed-btn primary'; runBtn.textContent = '▶ Run';
  const resetBtn = document.createElement('button');
  resetBtn.className = 'ed-btn'; resetBtn.textContent = '↺ Reset';
  const editorHint = document.createElement('span');
  editorHint.style.cssText = `font-size:11px;color:${C.text}66;margin-left:4px`;
  editorHint.textContent = 'Ctrl+Enter to run';
  editorActions.append(runBtn, resetBtn, editorHint);
  editorPanel.appendChild(editorActions);
  root.appendChild(editorPanel);

  // Status bar
  const statusBar = document.createElement('div');
  statusBar.id = 'status-bar';
  root.appendChild(statusBar);

  // Error banner
  const errorBanner = document.createElement('div');
  errorBanner.className = 'error-banner';
  root.appendChild(errorBanner);

  // Main area
  const mainArea = document.createElement('div');
  mainArea.id = 'main-area';
  root.appendChild(mainArea);

  // Map container
  const mapContainer = document.createElement('div');
  mapContainer.id = 'map-container';
  const mapDiv = document.createElement('div');
  mapDiv.id = 'map-div';
  mapContainer.appendChild(mapDiv);
  mainArea.appendChild(mapContainer);

  // Table panel
  const tablePanel = document.createElement('div');
  tablePanel.id = 'table-panel';
  const tableSearch = document.createElement('input');
  tableSearch.id = 'table-search';
  tableSearch.placeholder = '🔍 Filter…';
  tablePanel.appendChild(tableSearch);
  const tableScroll = document.createElement('div');
  tableScroll.id = 'table-scroll';
  const dataTable = document.createElement('table');
  dataTable.id = 'data-table';
  tableScroll.appendChild(dataTable);
  tablePanel.appendChild(tableScroll);
  mainArea.appendChild(tablePanel);

  // Chart panel (hidden by default)
  const chartPanel = document.createElement('div');
  chartPanel.id = 'chart-panel';
  chartPanel.style.display = 'none';
  const chartCanvasWrap = document.createElement('div');
  chartCanvasWrap.id = 'chart-canvas-wrap';
  chartPanel.appendChild(chartCanvasWrap);
  mainArea.appendChild(chartPanel);

  // Hover card
  const hoverCard = document.createElement('div');
  hoverCard.id = 'hover-card';
  document.body.appendChild(hoverCard);

  // ── Leaflet ──────────────────────────────────────────────────────────────────
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://esm.sh/leaflet@1.9.4/dist/leaflet.css';
  document.head.appendChild(link);
  const L = (await import('https://esm.sh/leaflet@1.9.4')).default;
  const mc = await import('https://esm.sh/leaflet.markercluster@1');
  const mcLink1 = document.createElement('link');
  mcLink1.rel = 'stylesheet';
  mcLink1.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.css';
  document.head.appendChild(mcLink1);
  const mcLink2 = document.createElement('link');
  mcLink2.rel = 'stylesheet';
  mcLink2.href = 'https://esm.sh/leaflet.markercluster@1/dist/MarkerCluster.Default.css';
  document.head.appendChild(mcLink2);

  L.Icon.Default.mergeOptions({
    iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
    iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
    shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png'
  });

  const map = L.map(mapDiv, { maxZoom: ctx.map.maxZoom }).setView([20, 0], 2);
  L.tileLayer(ctx.map.tileUrl('dataviz'), { attribution: ctx.map.attribution, maxZoom: ctx.map.maxZoom }).addTo(map);

  ctx.onThemeChange(() => {});

  const ro = new ResizeObserver(() => map.invalidateSize());
  ro.observe(ctx.mount);
  ctx.onCleanup(() => ro.disconnect());

  let markerGroup = null;

  // ── Chart.js ─────────────────────────────────────────────────────────────────
  const Chart = (await import('https://esm.sh/chart.js@4/auto')).default;
  let chartInstance = null;

  // ── State ────────────────────────────────────────────────────────────────────
  let currentRows = [];
  let currentVars = [];
  let currentMode = null;
  let sortCol = null;
  let sortAsc = true;
  let filterText = '';
  let isRefreshing = false;

  // ── Status bar rendering ──────────────────────────────────────────────────────
  function setStatus({ mode, reason, rowCount, cached, ts, refreshing }) {
    statusBar.innerHTML = '';
    if (mode) {
      const mb = document.createElement('span');
      mb.className = 'mode-badge';
      mb.textContent = mode.toUpperCase();
      statusBar.appendChild(mb);
    }
    if (rowCount !== undefined) {
      const rc = document.createElement('span');
      rc.style.color = C.text + '99';
      rc.textContent = `${rowCount.toLocaleString()} rows`;
      statusBar.appendChild(rc);
    }
    if (reason) {
      const r = document.createElement('span');
      r.style.cssText = `color:${C.text}66;font-size:10px`;
      r.textContent = reason;
      statusBar.appendChild(r);
    }
    if (cached && ts) {
      const cb = document.createElement('span');
      cb.className = 'cached-badge';
      cb.title = `Cached at ${new Date(ts).toLocaleString()}`;
      cb.textContent = `⚡ cached ${relTime(ts)}`;
      statusBar.appendChild(cb);
    }
    if (refreshing) {
      const sp = document.createElement('span');
      sp.style.cssText = `display:inline-flex;align-items:center;gap:4px;font-size:11px;color:${C.text}66`;
      sp.innerHTML = `<span style="width:10px;height:10px;border:2px solid ${C.grid};border-top-color:${C.accent};border-radius:50%;animation:spin 0.8s linear infinite;display:inline-block"></span> refreshing…`;
      statusBar.appendChild(sp);
    }
  }

  // ── Error banner ──────────────────────────────────────────────────────────────
  function showError(msg) {
    errorBanner.textContent = `⚠ Refresh failed: ${msg}`;
    errorBanner.style.display = 'block';
  }
  function clearError() {
    errorBanner.style.display = 'none';
    errorBanner.textContent = '';
  }

  // ── Loading overlay ───────────────────────────────────────────────────────────
  let loadingOverlay = null;
  function showLoading(container) {
    if (loadingOverlay) loadingOverlay.remove();
    loadingOverlay = document.createElement('div');
    loadingOverlay.className = 'loading-overlay';
    loadingOverlay.innerHTML = `<div class="spinner"></div><div>Running SPARQL…</div>`;
    container.style.position = 'relative';
    container.appendChild(loadingOverlay);
  }
  function hideLoading() {
    if (loadingOverlay) { loadingOverlay.remove(); loadingOverlay = null; }
  }

  // ── Render results ────────────────────────────────────────────────────────────
  function wdUrl(row) {
    const item = row.item;
    if (!item) return null;
    const qid = item.split('/').pop();
    return `https://www.wikidata.org/wiki/${qid}`;
  }
  function wpUrl(row) {
    const label = row.itemLabel;
    if (!label) return null;
    return `https://en.wikipedia.org/wiki/${encodeURIComponent(label.replace(/ /g, '_'))}`;
  }

  function parseCoord(val) {
    if (!val) return null;
    const m = val.match(/Point\(([^ ]+) ([^ )]+)\)/);
    if (!m) return null;
    return { lng: parseFloat(m[1]), lat: parseFloat(m[2]) };
  }

  function getDisplayFields(vars) {
    return vars.filter(v => !v.endsWith('Label') || v === 'itemLabel')
               .filter(v => v !== 'item' && v !== 'image' && v !== 'coord');
  }

  function renderMap(rows, vars, coordField) {
    mapContainer.style.display = '';
    tablePanel.style.display = '';
    chartPanel.style.display = 'none';
    if (chartInstance) { chartInstance.destroy(); chartInstance = null; }

    if (markerGroup) { map.removeLayer(markerGroup); markerGroup = null; }
    markerGroup = L.markerClusterGroup({ chunkedLoading: true });

    const displayVars = getDisplayFields(vars);

    rows.forEach(row => {
      const coord = parseCoord(row[coordField]);
      if (!coord) return;
      const label = row.itemLabel || 'Unknown';
      const qid = row.item ? row.item.split('/').pop() : null;

      let popupHtml = `<div style="min-width:180px;max-width:240px;font-size:12px">`;
      popupHtml += `<div style="font-weight:700;margin-bottom:4px">${label}</div>`;
      if (row.image) {
        const thumb = thumbUrl(row.image, 200);
        if (thumb) {
          popupHtml += `<img src="${ctx.image(thumb)}" style="width:100%;border-radius:4px;margin-bottom:6px" onerror="this.style.display='none'">`;
        }
      }
      displayVars.slice(0, 4).forEach(v => {
        if (row[v] && !row[v].startsWith('http')) {
          const vLabel = vars.includes(v + 'Label') ? row[v + 'Label'] : row[v];
          if (vLabel) popupHtml += `<div style="font-size:11px;color:#888">${v}: ${vLabel}</div>`;
        }
      });
      popupHtml += `<div style="margin-top:6px;display:flex;gap:6px">`;
      if (qid) popupHtml += `<a href="https://www.wikidata.org/wiki/${qid}" target="_blank" style="font-size:10px;color:${C.accent};text-decoration:none;border:1px solid ${C.accent}44;padding:1px 6px;border-radius:3px">Wikidata</a>`;
      if (row.itemLabel) popupHtml += `<a href="https://en.wikipedia.org/wiki/${encodeURIComponent((row.itemLabel||'').replace(/ /g,'_'))}" target="_blank" style="font-size:10px;color:${C.accent};text-decoration:none;border:1px solid ${C.accent}44;padding:1px 6px;border-radius:3px">Wikipedia</a>`;
      popupHtml += `</div></div>`;

      const marker = L.circleMarker([coord.lat, coord.lng], {
        radius: 6, fillColor: C.accent, color: '#fff', weight: 1.5,
        fillOpacity: 0.85
      });
      marker.bindPopup(popupHtml, { maxWidth: 260 });
      markerGroup.addLayer(marker);
    });

    map.addLayer(markerGroup);
    if (markerGroup.getLayers().length > 0) {
      try { map.fitBounds(markerGroup.getBounds(), { padding: [30, 30] }); } catch {}
    }
    renderTable(rows, vars);
  }

  function renderChart(rows, vars, labelField, numField) {
    mapContainer.style.display = 'none';
    tablePanel.style.display = 'none';
    chartPanel.style.display = 'flex';
    if (markerGroup) { map.removeLayer(markerGroup); markerGroup = null; }

    const top = [...rows]
      .filter(r => r[numField] !== null && !isNaN(Number(r[numField])))
      .sort((a, b) => Number(b[numField]) - Number(a[numField]))
      .slice(0, 40);

    const labels = top.map(r => r[labelField] || r.item?.split('/').pop() || '?');
    const data = top.map(r => Number(r[numField]));

    chartCanvasWrap.innerHTML = '';
    const canvas = document.createElement('canvas');
    chartCanvasWrap.appendChild(canvas);

    if (chartInstance) chartInstance.destroy();
    chartInstance = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [{ data, backgroundColor: C.accent + 'cc', borderRadius: 4, label: numField }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        plugins: { legend: { display: false } },
        scales: {
          x: { ticks: { color: C.text + '99' }, grid: { color: C.grid + '44' } },
          y: { ticks: { color: C.text, font: { size: 10 } }, grid: { display: false } }
        }
      }
    });
  }

  function renderTable(rows, vars) {
    const displayVars = getDisplayFields(vars);
    const filtered = rows.filter(r => {
      if (!filterText) return true;
      return displayVars.some(v => (r[v] || '').toString().toLowerCase().includes(filterText));
    });
    let sorted = filtered;
    if (sortCol) {
      sorted = [...filtered].sort((a, b) => {
        const av = a[sortCol] || '', bv = b[sortCol] || '';
        const an = Number(av), bn = Number(bv);
        if (!isNaN(an) && !isNaN(bn)) return sortAsc ? an - bn : bn - an;
        return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }

    dataTable.innerHTML = '';
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    displayVars.forEach(v => {
      const th = document.createElement('th');
      th.textContent = v + (sortCol === v ? (sortAsc ? ' ↑' : ' ↓') : '');
      th.onclick = () => { if (sortCol === v) sortAsc = !sortAsc; else { sortCol = v; sortAsc = true; } renderTable(currentRows, currentVars); };
      hrow.appendChild(th);
    });
    thead.appendChild(hrow);
    dataTable.appendChild(thead);

    const tbody = document.createElement('tbody');
    sorted.slice(0, 500).forEach(row => {
      const tr = document.createElement('tr');
      displayVars.forEach(v => {
        const td = document.createElement('td');
        const val = row[v];
        if (v === 'itemLabel' || v === 'label') {
          const wd = wdUrl(row);
          const wp = wpUrl(row);
          td.innerHTML = `${val || ''}${wd ? `<a class="wd-link" href="${wd}" target="_blank" title="Wikidata">W</a>` : ''}${wp ? `<a class="wd-link" href="${wp}" target="_blank" title="Wikipedia">WP</a>` : ''}`;
        } else if (val && val.startsWith('http')) {
          td.innerHTML = `<a href="${val}" target="_blank" class="wd-link" style="font-size:10px">↗</a>`;
        } else {
          td.textContent = val !== null && val !== undefined ? String(val).slice(0, 80) : '';
        }
        tr.appendChild(td);
      });

      // Hover card
      tr.addEventListener('mouseenter', (e) => showHoverCard(row, e));
      tr.addEventListener('mousemove', (e) => moveHoverCard(e));
      tr.addEventListener('mouseleave', () => hideHoverCard());
      tbody.appendChild(tr);
    });
    dataTable.appendChild(tbody);
  }

  function renderAll(rows, vars) {
    currentRows = rows;
    currentVars = vars;
    const det = detectMode(rows, vars);
    currentMode = det.mode;
    if (det.mode === 'map') {
      renderMap(rows, vars, det.coordField);
    } else if (det.mode === 'chart') {
      renderChart(rows, vars, det.labelField, det.numField);
    } else {
      mapContainer.style.display = 'none';
      tablePanel.style.display = '';
      chartPanel.style.display = 'none';
      renderTable(rows, vars);
    }
    setStatus({ mode: det.mode, reason: det.reason, rowCount: rows.length });
  }

  // ── Hover card ────────────────────────────────────────────────────────────────
  function showHoverCard(row, e) {
    hoverCard.style.display = 'block';
    moveHoverCard(e);
    const label = row.itemLabel || row.item?.split('/').pop() || '?';
    const wd = wdUrl(row);
    const wp = wpUrl(row);
    const detail = Object.entries(row)
      .filter(([k, v]) => k !== 'item' && k !== 'image' && k !== 'coord' && v && !v.startsWith('http') && k !== 'itemLabel')
      .slice(0, 2).map(([k, v]) => `${k}: ${v}`).join(' · ');

    let html = `<div class="hc-title">${label}</div>`;
    if (detail) html += `<div class="hc-detail">${detail}</div>`;
    if (row.image) {
      const thumb = thumbUrl(row.image, 220);
      if (thumb) html += `<img src="${ctx.image(thumb)}" onerror="this.style.display='none'">`;
    }
    html += `<div class="hc-links">`;
    if (wd) html += `<a href="${wd}" target="_blank">Wikidata ↗</a>`;
    if (wp) html += `<a href="${wp}" target="_blank">Wikipedia ↗</a>`;
    html += `</div>`;
    hoverCard.innerHTML = html;
  }
  function moveHoverCard(e) {
    const pad = 14;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + 250 > window.innerWidth) x = e.clientX - 250 - pad;
    if (y + 300 > window.innerHeight) y = e.clientY - 300 - pad;
    hoverCard.style.left = x + 'px';
    hoverCard.style.top = y + 'px';
  }
  function hideHoverCard() { hoverCard.style.display = 'none'; }

  // ── Filter ────────────────────────────────────────────────────────────────────
  tableSearch.addEventListener('input', () => {
    filterText = tableSearch.value.toLowerCase();
    if (currentRows.length) renderTable(currentRows, currentVars);
  });

  // ── Editor toggle ─────────────────────────────────────────────────────────────
  let editorOpen = false;
  editBtn.addEventListener('click', () => {
    editorOpen = !editorOpen;
    editorPanel.style.display = editorOpen ? 'block' : 'none';
    editBtn.textContent = editorOpen ? '✕ Close Editor' : '{ } Edit SPARQL';
    if (editorOpen) {
      const p = PRESETS.find(p => p.id === activeId);
      sparqlEditor.value = customQueries[activeId] || p.sparql;
    }
  });

  sparqlEditor.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); const s = sparqlEditor.selectionStart; sparqlEditor.value = sparqlEditor.value.slice(0,s) + '  ' + sparqlEditor.value.slice(sparqlEditor.selectionEnd); sparqlEditor.selectionStart = sparqlEditor.selectionEnd = s+2; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCustomQuery(); }
  });
  sparqlEditor.addEventListener('input', () => {
    customQueries[activeId] = sparqlEditor.value;
    ctx.setState({ activeId, customQueries });
  });

  resetBtn.addEventListener('click', () => {
    const p = PRESETS.find(p => p.id === activeId);
    sparqlEditor.value = p.sparql;
    delete customQueries[activeId];
    ctx.setState({ activeId, customQueries });
  });

  runBtn.addEventListener('click', runCustomQuery);

  async function runCustomQuery() {
    const sparql = sparqlEditor.value.trim();
    if (!sparql) return;
    customQueries[activeId] = sparql;
    ctx.setState({ activeId, customQueries });
    clearError();
    showLoading(mapContainer.style.display !== 'none' ? mapContainer : mainArea);
    try {
      const { bindings, vars } = await runSparql(sparql);
      hideLoading();
      if (!bindings.length) {
        setStatus({ mode: null, reason: 'Query returned 0 rows.', rowCount: 0 });
        return;
      }
      const rows = parseBindings(bindings, vars);
      await saveCache(activeId, rows, vars);
      renderAll(rows, vars);
    } catch (err) {
      hideLoading();
      showError(err.message);
    }
  }

  // ── Load a preset ─────────────────────────────────────────────────────────────
  async function loadPreset(id, forceRefresh = false) {
    const preset = PRESETS.find(p => p.id === id);
    if (!preset) return;
    activeId = id;
    ctx.setState({ activeId, customQueries });

    toolbar.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', b.dataset.id === id));
    if (editorOpen) sparqlEditor.value = customQueries[id] || preset.sparql;
    clearError();

    // 1. Paint cache immediately if available
    const cached = await loadCache(id);
    if (cached && cached.rows && cached.rows.length) {
      renderAll(cached.rows, cached.vars);
      setStatus({
        mode: detectMode(cached.rows, cached.vars).mode,
        reason: detectMode(cached.rows, cached.vars).reason,
        rowCount: cached.rows.length,
        cached: true,
        ts: cached.ts,
        refreshing: true
      });
    } else {
      // No cache: show loading overlay and wait
      tablePanel.style.display = 'flex';
      mapContainer.style.display = '';
      showLoading(mapContainer);
      setStatus({ mode: null, reason: 'Running SPARQL query…', rowCount: undefined });
    }

    // 2. Background refresh
    const sparql = customQueries[id] || preset.sparql;
    try {
      const { bindings, vars } = await runSparql(sparql);
      hideLoading();
      if (!bindings.length) {
        if (!cached || !cached.rows?.length) {
          setStatus({ mode: null, reason: 'Query returned 0 rows.', rowCount: 0 });
          dataTable.innerHTML = '<tr><td style="padding:20px;color:#999">No results.</td></tr>';
        } else {
          showError('Refresh returned 0 rows — keeping cached data.');
          setStatus({
            mode: detectMode(cached.rows, cached.vars).mode,
            reason: detectMode(cached.rows, cached.vars).reason,
            rowCount: cached.rows.length,
            cached: true,
            ts: cached.ts
          });
        }
        return;
      }
      const rows = parseBindings(bindings, vars);
      await saveCache(id, rows, vars);
      renderAll(rows, vars);
      setStatus({
        mode: detectMode(rows, vars).mode,
        reason: detectMode(rows, vars).reason,
        rowCount: rows.length
      });
    } catch (err) {
      hideLoading();
      if (cached && cached.rows?.length) {
        showError(err.message);
        const det = detectMode(cached.rows, cached.vars);
        setStatus({ mode: det.mode, reason: det.reason, rowCount: cached.rows.length, cached: true, ts: cached.ts });
      } else {
        setStatus({ mode: null, reason: `Error: ${err.message}`, rowCount: 0 });
        dataTable.innerHTML = `<tr><td style="padding:20px;color:#c00">${err.message}</td></tr>`;
      }
    }
  }

  // ── Preset buttons ────────────────────────────────────────────────────────────
  toolbar.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => loadPreset(btn.dataset.id));
  });

  // ── Boot ──────────────────────────────────────────────────────────────────────
  await loadPreset(activeId);

  ctx.onCleanup(() => {
    hoverCard.remove();
    if (chartInstance) chartInstance.destroy();
    style.remove();
  });
}
