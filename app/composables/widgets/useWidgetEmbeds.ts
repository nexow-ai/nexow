// Which live widgets are currently showing a host-level embed, and of what.
//
// ctx.embed.web()/media() do not render inside the sandbox: the host resolves the
// request and lays a real <iframe> over the sandboxed one, which it hides (see
// Runtime.vue). So for any widget in this map two things are true at once:
//
//   * its captured thumbnail is meaningless — the rasterizer runs INSIDE the
//     sandbox and photographs the hidden document, i.e. a white rectangle;
//   * we know exactly what it IS showing, which is what the panel wants anyway.
//
// The runtime writes here as the embed resolves and clears on teardown, so the
// widgets panel can show the site instead of a blank capture without reading any
// widget's code (an archived entry has no runtime — that path parses the code
// instead, see ~/utils/dashboard/embedTarget).

import type { EmbeddedMedia } from '~/widgets/embedMedia'

export function useWidgetEmbeds() {
  // widget id → the URL its host embed is pointing at. Camera embeds carry the
  // `device:camera` pseudo-URL, which is not a site, so they are left out: a
  // camera widget has no preview to show and falls back to its glyph.
  const embeds = useState<Record<string, string>>('nexow-widget-embeds', () => ({}))

  /** Record (or clear) what a widget's host embed is showing. */
  function setWidgetEmbed(widgetId: string, media: EmbeddedMedia | null): void {
    const url = media && media.kind !== 'camera' && media.kind !== 'pc' ? media.url : null
    if (embeds.value[widgetId] === url) return
    if (!url) {
      if (!(widgetId in embeds.value)) return
      const next = { ...embeds.value }
      delete next[widgetId]
      embeds.value = next
      return
    }
    embeds.value = { ...embeds.value, [widgetId]: url }
  }

  /** The site a live widget is embedding, or undefined when it embeds nothing. */
  function embedUrlFor(widgetId: string): string | undefined {
    return embeds.value[widgetId]
  }

  return { embeds, setWidgetEmbed, embedUrlFor }
}
