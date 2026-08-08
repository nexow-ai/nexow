// The landing pad for a link whose site refuses to be framed.
//
// A large share of the real web (news, search, banks, most SaaS) sends
// X-Frame-Options: DENY or a restrictive frame-ancestors, so ctx.embed.web()
// resolves to a refusal panel. When a link click has just played a 700ms
// animation across the canvas, ending on "this site blocks browser embeds" is a
// worse outcome than not animating at all — so useSiteLaunch preflights
// /api/embeds/web/check and, when the answer is no, builds THIS module instead:
// a card that shows what the link was and offers the one thing that does work.
//
// Deliberately NOT an embed. It never calls ctx.embed.web, so it never touches
// the web-embed plan gate — a blocked site costs nothing and is available to
// everyone. Mirrors embedWidget.ts's shape (inlined payload + a round-trip
// reader) so the two are recognisable the same way.

import { siteHost } from './embedTarget'
import { embedWidgetTitle } from './embedWidget'

export interface SitePreviewWidgetInput {
  url: string
  title?: string
}

/** The `const site = {…};` line sitePreviewWidgetCode writes, on its own line. */
const SITE_PAYLOAD_RE = /^ {2}const site = (\{.*\});$/m

function payload(input: SitePreviewWidgetInput): Required<SitePreviewWidgetInput> {
  return {
    url: input.url,
    title: (input.title ?? '').trim() || embedWidgetTitle(input.url)
  }
}

/**
 * The URL and title of a widget that is EXACTLY this preview card — or null.
 * Same round-trip test as readEmbedWidget: re-generate and compare, so only code
 * this module could have produced is ever reduced back to a URL.
 */
export function readSitePreviewWidget(code: string | null | undefined): SitePreviewWidgetInput | null {
  if (!code) return null
  const raw = SITE_PAYLOAD_RE.exec(code)?.[1]
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { url, title } = parsed as { url?: unknown; title?: unknown }
  if (typeof url !== 'string' || typeof title !== 'string') return null
  const input: SitePreviewWidgetInput = { url, title }
  return sitePreviewWidgetCode(input) === code ? input : null
}

export function sitePreviewWidgetCode(input: SitePreviewWidgetInput): string {
  const site = payload(input)
  const host = siteHost(site.url)
  let origin = ''
  try {
    origin = new URL(site.url).origin
  } catch {
    origin = ''
  }

  // The layout deliberately matches SiteLaunchFly's landed card (mark + host row,
  // then a body): the flyer hands off to this, and a mismatch would read as a
  // flicker at exactly the moment the motion is supposed to resolve.
  return `export async function render(ctx) {
  const { mount, theme } = ctx;
  const site = ${JSON.stringify(site)};
  const host = ${JSON.stringify(host)};
  const icon = ${JSON.stringify(origin ? `${origin}/favicon.ico` : '')};
  const colors = (theme && theme.colors) ? theme.colors : {};
  const text = colors.text || '#171717';
  const line = colors.grid || 'rgba(148,163,184,.28)';

  mount.innerHTML = '';
  mount.style.cssText = 'width:100%;height:100%;overflow:hidden;';

  const card = document.createElement('div');
  card.style.cssText = 'box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;gap:10px;padding:14px;overflow:hidden;background:' + (colors.background || '#ffffff') + ';border:1px solid ' + line + ';border-radius:10px;font:13px/1.45 ui-sans-serif,system-ui,sans-serif;color:' + text + ';';

  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
  if (icon) {
    const img = document.createElement('img');
    // ctx.image() is required: a raw external favicon is blocked by the sandbox CSP.
    img.src = ctx.image(icon);
    img.alt = '';
    img.width = 16; img.height = 16;
    img.style.cssText = 'width:16px;height:16px;border-radius:4px;flex:none;';
    img.onerror = function(){ img.remove(); };
    head.appendChild(img);
  }
  const hostEl = document.createElement('span');
  hostEl.textContent = host;
  hostEl.style.cssText = 'font-size:12px;opacity:.65;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  head.appendChild(hostEl);

  const title = document.createElement('div');
  title.textContent = site.title;
  title.style.cssText = 'font-size:15px;font-weight:600;line-height:1.3;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;';

  const note = document.createElement('p');
  note.textContent = host + " doesn't allow being shown inside another page.";
  note.style.cssText = 'margin:0;font-size:12px;opacity:.6;';

  const spacer = document.createElement('div');
  spacer.style.cssText = 'flex:1 1 auto;min-height:0;';

  // A widget cannot window.open (no allow-popups), so this anchor carries
  // data-nexow-open="tab": the sandbox reports the click with alt=true and the
  // host opens a real browser tab. Without the attribute the host would try to
  // open this very site as a widget again.
  const open = document.createElement('a');
  open.href = site.url;
  open.textContent = 'Open site \\u2197';
  open.setAttribute('data-nexow-open', 'tab');
  open.setAttribute('rel', 'noopener noreferrer');
  open.style.cssText = 'align-self:flex-start;padding:6px 12px;border-radius:8px;border:1px solid ' + line + ';font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;color:' + (colors.accent || '#2563eb') + ';';

  card.appendChild(head);
  card.appendChild(title);
  card.appendChild(note);
  card.appendChild(spacer);
  card.appendChild(open);
  mount.appendChild(card);
}
`
}
