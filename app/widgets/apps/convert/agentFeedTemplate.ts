// The converted agent widget's frontend: a header (name, accent, cadence), a "Run now"
// button that calls the backend's `runNow` route, the recent runs from `recent`, and the
// live signals the backend emits on `agent:<id>`. Same string-template discipline as
// botMonitorTemplate.ts (no AI, no eval; DOM-free leaf that only assembles source), and
// every host capability is guarded — `ctx.backend?.call` does not exist on a sandbox
// that predates app widgets, and the widget must still render its header and live
// signals there.

import { BASE_HELPERS, FONT } from './botMonitorTemplate'

export interface AgentFeedConfig {
  agentId: string
  name: string
  /** Hex accent the radial used; the header dot and the button take it. */
  accent: string
  /** 'manual' | '15m' | '1h' | … — shown under the name. */
  cadence: string
  model: string
}

export function agentRunFeedCode(cfg: AgentFeedConfig): string {
  return `export async function render(ctx) {
  const CFG = ${JSON.stringify(cfg)};
${BASE_HELPERS}
  const ACCENT = CFG.accent || COL.accent;
  const mount = ctx.mount;
  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;box-sizing:border-box;overflow:hidden;';

  const root = el('div', 'width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;border:1px solid ' + COL.grid + ';border-radius:12px;background:' + COL.bg + ';color:' + COL.text + ';font-family:${FONT};overflow:hidden;');

  // ── header ──
  const head = el('div', 'display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid ' + COL.grid + ';flex:none;');
  const dot = el('span', 'width:10px;height:10px;border-radius:9999px;flex:none;background:' + ACCENT + ';box-shadow:0 0 0 3px ' + ACCENT + '22;');
  const titles = el('div', 'display:flex;flex-direction:column;min-width:0;');
  const name = el('div', 'font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', CFG.name);
  const sub = el('div', 'font-size:11px;opacity:.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', (CFG.cadence === 'manual' ? 'runs on demand' : 'every ' + CFG.cadence) + ' · ' + CFG.model);
  titles.appendChild(name); titles.appendChild(sub);
  const btn = el('button', 'margin-left:auto;flex:none;font:inherit;font-size:11px;font-weight:600;padding:5px 10px;border-radius:9999px;border:1px solid ' + ACCENT + ';background:' + ACCENT + '22;color:' + COL.text + ';cursor:pointer;', 'Run now');
  head.appendChild(dot); head.appendChild(titles); head.appendChild(btn);

  // ── status line (last run / in-flight) ──
  const status = el('div', 'font-size:11px;opacity:.7;padding:8px 14px;border-bottom:1px solid ' + COL.grid + ';flex:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', 'No runs yet.');

  // ── list: runs + live signals, newest first ──
  const list = el('div', 'flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:6px;');
  const empty = el('div', 'margin:auto;text-align:center;font-size:12px;opacity:.5;padding:16px;', 'Nothing yet — press Run now, or wait for the schedule.');
  list.appendChild(empty);
  root.appendChild(head); root.appendChild(status); root.appendChild(list);
  mount.appendChild(root);

  const MAX = 50;
  const canCall = !!(ctx.backend && typeof ctx.backend.call === 'function');
  if (!canCall) { btn.disabled = true; btn.style.opacity = '.5'; btn.title = 'This host cannot reach the backend'; }

  function rowFor(item){
    const row = el('div', 'display:flex;flex-direction:column;gap:2px;padding:7px 9px;border:1px solid ' + COL.grid + ';border-radius:9px;flex:none;');
    const top = el('div', 'display:flex;align-items:center;gap:6px;');
    const kind = item.kind === 'signal' ? (item.topic || 'signal') : (item.status === 'error' ? 'failed' : 'run');
    const tone = item.kind === 'signal' ? ACCENT : (item.status === 'error' ? COL.down : COL.up);
    const pill = el('span', 'font-size:10px;font-weight:600;padding:1px 6px;border-radius:9999px;background:' + tone + '22;color:' + tone + ';white-space:nowrap;flex:none;', kind);
    const time = el('span', 'margin-left:auto;font-size:10px;opacity:.5;white-space:nowrap;flex:none;', clockOf(item.at));
    top.appendChild(pill); top.appendChild(time);
    const text = el('div', 'font-size:11px;opacity:.8;white-space:pre-wrap;word-break:break-word;max-height:72px;overflow:hidden;', item.text || '');
    row.appendChild(top); if (text.textContent) row.appendChild(text);
    return row;
  }

  let items = (ctx.state && Array.isArray(ctx.state.items)) ? ctx.state.items.slice(0, MAX) : [];
  function draw(){
    list.innerHTML = '';
    if (!items.length){ list.appendChild(empty); return; }
    for (let i = 0; i < items.length; i++) list.appendChild(rowFor(items[i]));
  }
  function push(item){
    items.unshift(item);
    if (items.length > MAX) items = items.slice(0, MAX);
    saveState({ items: items });
    draw();
  }
  function signalText(p){
    const parts = [];
    for (const k in p){
      if (!Object.prototype.hasOwnProperty.call(p, k) || k === 'topic') continue;
      const v = p[k];
      if (v == null || typeof v === 'object') continue;
      parts.push(k + ' ' + (typeof v === 'number' ? num(v) : v));
      if (parts.length >= 4) break;
    }
    return parts.join('  ·  ');
  }
  function runItem(r){
    return { kind: 'run', at: typeof r.at === 'number' ? r.at : Date.now(), status: r.status || 'ok', text: r.summary || '' };
  }
  draw();

  // Recent runs from the backend's own collection (replaces anything cached locally).
  if (canCall) {
    Promise.resolve(ctx.backend.call('recent')).then(function(res){
      const runs = res && Array.isArray(res.runs) ? res.runs : [];
      if (!runs.length) return;
      const live = items.filter(function(i){ return i.kind === 'signal'; });
      items = live.concat(runs.map(runItem)).sort(function(a, b){ return b.at - a.at; }).slice(0, MAX);
      status.textContent = 'Last run ' + clockOf(runs[0].at) + (runs[0].status === 'error' ? ' — failed' : '');
      saveState({ items: items });
      draw();
    }).catch(function(){});
  }

  let running = false;
  btn.addEventListener('click', function(){
    if (running || !canCall) return;
    running = true;
    btn.disabled = true; btn.textContent = 'Running…';
    status.textContent = 'Running…';
    Promise.resolve(ctx.backend.call('run-now')).then(function(res){
      const r = res && typeof res === 'object' ? res : {};
      const item = runItem(r);
      push(item);
      status.textContent = (item.status === 'error' ? 'Run failed ' : 'Ran ') + clockOf(item.at);
    }).catch(function(err){
      status.textContent = 'Run failed: ' + (err && err.message ? err.message : 'unknown error');
    }).then(function(){
      running = false;
      btn.disabled = false; btn.textContent = 'Run now';
    });
  });

  const off = ctx.on('agent:' + CFG.agentId, function(p){
    if (!p) return;
    push({ kind: 'signal', at: Date.now(), topic: p.topic, text: signalText(p) });
  });
  ctx.onCleanup(off);
}
`
}
