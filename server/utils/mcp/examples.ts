// The reference widgets get_widget_example serves: a handful from the template library
// (starter/templates/), one per kind, all built to the phone-first bar. Bundled as Nitro
// server assets (`widget-examples` in nuxt.config) — only these files, not the whole
// library. Update the list here and the pattern there together; the test checks both.
// Each entry serves the template's LATEST version: the v2s are the ones that call
// ctx.glance.set, which the authoring guide asks every new widget with a headline to do.

export interface WidgetExample {
  slug: string
  title: string
  kind: string
  description: string
  /** Source size, so the model can see what reading it costs. */
  chars: number
  /** The version file under starter/templates/<slug>/. */
  file: string
}

export const WIDGET_EXAMPLES: readonly WidgetExample[] = [
  { slug: "todo", title: "Today's Tasks", kind: "productivity", description: "Today's tasks with priorities: swipe one to finish it, and see what is left at a glance. Publishes a home screen glance.", chars: 58319, file: "v2.js" },
  { slug: "water", title: "Water", kind: "habit tracker", description: "Count today's glasses against a goal, with a streak and a history. Publishes a home screen glance.", chars: 57798, file: "v2.js" },
  { slug: "minesweeper", title: "Minesweeper", kind: "touch game", description: "Minesweeper for thumbs: tap to dig, long-press to flag, three board sizes and best times.", chars: 52526, file: "v1.js" },
  { slug: "stack-3d", title: "Stack", kind: "3D arcade game", description: "One-tap 3D stacking arcade: slice, stack, chain perfect drops and climb the world leaderboard.", chars: 30870, file: "v1.js" },
  { slug: "fx-rates", title: "Currency Converter", kind: "live public data (HTTP API)", description: "Currency converter with the European Central Bank's reference rates. Publishes a home screen glance.", chars: 61872, file: "v2.js" },
  { slug: "trending-coins", title: "Trending Coins", kind: "markets data", description: "The coins everyone is looking up right now, from CoinGecko's trending list. Publishes a home screen glance.", chars: 59015, file: "v2.js" },
]

/** The asset pattern for nuxt.config's serverAssets entry. */
export const WIDGET_EXAMPLES_PATTERN = `{${WIDGET_EXAMPLES.map(e => e.slug).join(',')}}/v*.js`

export async function loadWidgetExample(slug: string): Promise<string | null> {
  const example = WIDGET_EXAMPLES.find(e => e.slug === slug)
  if (!example) return null
  const item = await useStorage('assets:widget-examples').getItem(`${slug}:${example.file}`)
  return item == null ? null : typeof item === 'string' ? item : String(item)
}
