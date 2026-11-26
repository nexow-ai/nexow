// HTML artifact → Nexow widget.
//
// A Claude artifact (or any self-contained HTML page: an inline <style>, markup, inline
// <script>s) cannot be embedded as-is: claude.ai serves artifacts with
// `frame-ancestors` limited to claude.ai, and a Nexow widget is an ES module with a
// `render(ctx)` export running in a sandbox that forbids nested frames. So instead of
// framing the page, this turns it into a widget whose render() replays the document
// inside ctx.mount:
//   - head <style>s and same-allowlist stylesheets go into the sandbox document's head
//     (CSS aimed at html/body still applies: the sandbox frame is the widget's own);
//   - <body> attributes and children go into the mount;
//   - every <script> runs again, in document order, external ones awaited — inline
//     scripts are allowed by the sandbox CSP, external ones load from its CDN allowlist;
//   - DOMContentLoaded and load are dispatched once the scripts have run, for pages that
//     wait for them;
//   - localStorage / sessionStorage, which throw in the sandbox, are shimmed with a store
//     persisted through ctx.setState, so an artifact that saves a counter keeps it.
//
// Pure string-in / string-out so the same conversion serves the MCP connector (server)
// and a paste in the app.

/** True when `code` is an HTML document or fragment rather than a widget module. */
export function looksLikeHtml(code: string): boolean {
  const head = code.trimStart().slice(0, 500).toLowerCase()
  if (/^(import|export)\s/.test(head)) return false
  return head.startsWith('<!doctype html') || head.startsWith('<html') || /^<(head|body|main|div|section|style|script|svg|canvas)[\s>]/.test(head)
}

/** The page title, for the widget's name when the caller has none. */
export function htmlTitle(html: string): string | null {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = m?.[1]?.replace(/\s+/g, ' ').trim()
  return title ? title.slice(0, 80) : null
}

/** The widget entry module (index.js) that renders `html`. */
export function htmlToWidgetCode(html: string): string {
  // JSON-encoded, then `<` escaped so a "</script>" inside the page can never close
  // anything should the module itself ever be inlined into HTML.
  const literal = JSON.stringify(html).replace(/</g, '\\u003c')
  return `// nexow:mobile-ready
// nexow:html-artifact — a self-contained HTML page (e.g. a Claude artifact) replayed
// inside the widget. Edit the HTML below; the replay code under it is generic.
const HTML = ${literal};

export async function render(ctx) {
  shimStorage(ctx);
  const doc = new DOMParser().parseFromString(HTML, 'text/html');
  const mount = ctx.mount;
  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;overflow:auto;';

  for (const el of doc.head.querySelectorAll('style, link[rel~="stylesheet"]')) {
    document.head.appendChild(document.importNode(el, true));
  }
  if (doc.title) document.title = doc.title;
  for (const attr of doc.body.attributes) {
    if (attr.name === 'class') document.body.classList.add(...attr.value.split(/\\s+/).filter(Boolean));
    else if (attr.name === 'style') document.body.style.cssText += ';' + attr.value;
    else if (!/^on/i.test(attr.name)) document.body.setAttribute(attr.name, attr.value);
  }

  const headScripts = [...doc.head.querySelectorAll('script')];
  for (const node of [...doc.body.childNodes]) mount.appendChild(document.importNode(node, true));
  // Imported <script>s are inert: replace each with a live copy, in document order.
  const order = [...headScripts.map((s) => ({ src: s, inBody: null })), ...[...mount.querySelectorAll('script')].map((s) => ({ src: s, inBody: s }))];
  for (const { src, inBody } of order) {
    const live = document.createElement('script');
    for (const attr of src.attributes) live.setAttribute(attr.name, attr.value);
    live.textContent = src.textContent;
    const done = live.src ? new Promise((resolve) => { live.onload = live.onerror = resolve; }) : null;
    if (inBody) inBody.replaceWith(live);
    else document.head.appendChild(live);
    if (done) await done;
  }

  document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true }));
  window.dispatchEvent(new Event('load'));
}

function shimStorage(ctx) {
  const saved = (ctx.state && typeof ctx.state.__storage === 'object' && ctx.state.__storage) || {};
  const make = (persist) => {
    const data = new Map(Object.entries(persist ? saved : {}));
    const flush = () => { if (persist) ctx.setState({ __storage: Object.fromEntries(data) }); };
    return {
      get length() { return data.size; },
      key: (i) => [...data.keys()][i] ?? null,
      getItem: (k) => (data.has(String(k)) ? data.get(String(k)) : null),
      setItem: (k, v) => { data.set(String(k), String(v)); flush(); },
      removeItem: (k) => { data.delete(String(k)); flush(); },
      clear: () => { data.clear(); flush(); }
    };
  };
  for (const [name, persist] of [['localStorage', true], ['sessionStorage', false]]) {
    let works = false;
    try { works = !!window[name] && (window[name].getItem('__probe'), true); } catch (e) { works = false; }
    if (works) continue;
    try { Object.defineProperty(window, name, { value: make(persist), configurable: true }); } catch (e) {}
  }
}
`
}
