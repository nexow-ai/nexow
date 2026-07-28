// "Open board on dashboard": turn a board's saved links into canvas widgets, so
// reels pulled in from TikTok/Instagram/YouTube live next to your charts instead
// of only inside the Community panel.
//
// Each widget is a deterministic template — `export async function render(ctx)`,
// no AI, no eval — following app/bots/monitorWidgets.ts. The player itself is
// NOT drawn by the widget: sandboxed widget code cannot frame a third party
// (the sandbox sets connect-src 'none' and the providers refuse foreign
// origins). It calls ctx.embed.media(), which asks the HOST to render a trusted
// player over the widget — the same path ctx.embed gives generated widgets.
//
// This is a DOM-free leaf: it only assembles strings. The code runs later inside
// the sandboxed iframe.

import { tryResolveMediaEmbed } from '~/widgets/embedMedia'
import type { ProfileBoardItem } from '~/types/boards'

/** One generated widget: layout title, render(ctx) source, provenance prompt. */
export interface BoardWidgetSpec {
  title: string
  code: string
  prompt: string
}

/** Each player is a real third-party iframe. Same ceiling as live board widgets
 *  — a screen with fifty of them would be unusable, not impressive. */
export const MAX_BOARD_SCREEN_WIDGETS = 12

interface LinkConfig {
  url: string
  title: string
  provider: string
  author: string
}

function short(value: string | null | undefined, max = 80): string {
  const text = (value ?? '').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Card fallback for a link with no provider player: never leave an empty box. */
const CARD_CODE = `
  const mount = ctx.mount;
  const _c = (ctx.theme && ctx.theme.colors) || {};
  const wrap = document.createElement('div');
  wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;justify-content:center;height:100%;padding:14px;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;color:' + (_c.text || '#e5e5e5') + ';background:' + (_c.background || '#0a0a0a');
  const kicker = document.createElement('div');
  kicker.style.cssText = 'font-size:10px;text-transform:uppercase;letter-spacing:.06em;opacity:.6';
  kicker.textContent = CFG.provider + (CFG.author ? ' · ' + CFG.author : '');
  const heading = document.createElement('div');
  heading.style.cssText = 'font-size:14px;font-weight:600;line-height:1.35';
  heading.textContent = CFG.title;
  const link = document.createElement('div');
  link.style.cssText = 'font-size:11px;opacity:.5;word-break:break-all';
  link.textContent = CFG.url;
  wrap.appendChild(kicker); wrap.appendChild(heading); wrap.appendChild(link);
  mount.appendChild(wrap);
`

function playerCode(cfg: LinkConfig): string {
  return `export async function render(ctx) {
  const CFG = ${JSON.stringify(cfg)};
  try {
    // The host validates the URL and renders the provider's own player over
    // this widget. Widget code never frames a third party itself.
    await ctx.embed.media({ url: CFG.url, title: CFG.title });
    return;
  } catch (err) {
    // Provider refused, or the link stopped being embeddable — show the card
    // rather than an empty box.
  }
${CARD_CODE}
}
`
}

function linkConfig(item: ProfileBoardItem): LinkConfig | null {
  const url = item.url?.trim()
  if (!url) return null
  // Prefer the resolved URL throughout: a vm.tiktok.com short link carries no
  // video id, so the player can only be built from the canonical one — and it
  // is the better label too when the page gave us no title.
  const resolved = item.meta?.canonicalUrl?.trim() || url
  return {
    url: resolved,
    title: short(item.meta?.title) || short(resolved, 60),
    provider: item.meta?.provider || 'web',
    author: short(item.meta?.authorName, 40)
  }
}

/**
 * Build one widget per saved link on a board, playable ones first — a screen
 * you can actually watch beats a screen of link cards.
 *
 * Returns at most MAX_BOARD_SCREEN_WIDGETS specs; the caller is expected to say
 * so when the board held more (silent truncation reads as "covered everything").
 */
export function buildBoardScreen(items: ProfileBoardItem[]): BoardWidgetSpec[] {
  const links = items.filter((item) => item.kind === 'link' && item.url)
  const playable = links.filter((item) =>
    tryResolveMediaEmbed(item.url, { fallbackUrl: item.meta?.canonicalUrl ?? null })
  )
  const rest = links.filter((item) => !playable.includes(item))

  return [...playable, ...rest]
    .slice(0, MAX_BOARD_SCREEN_WIDGETS)
    .map((item) => linkConfig(item))
    .filter((cfg): cfg is LinkConfig => !!cfg)
    .map((cfg) => ({
      title: cfg.title || cfg.provider,
      code: playerCode(cfg),
      prompt: `Saved ${cfg.provider} link: ${cfg.url}`
    }))
}
