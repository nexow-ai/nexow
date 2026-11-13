// How each widget category LOOKS — one icon and one hue per slug, shared by every
// surface that shows a category (marketplace filters + cards, the community filter
// rail + mosaic cards, the publish pickers). Labels come from i18n
// `widget.categories.<slug>`.
//
// Every category wears its own hue so a rail reads at a glance and a selected chip
// lights up in ITS colour rather than all of them in the theme's primary. OKLCH hues
// at one lightness/chroma keep them equally loud; chips mix them with the theme's
// own text and background so they hold in light and dark.
import { normalizeWidgetCategory, type WidgetCategory } from '~/codegen/metaContract'

export interface CategoryStyle {
  icon: string
  hue: number
}

export const CATEGORY_STYLE: Readonly<Record<WidgetCategory, CategoryStyle>> = {
  trading: { icon: 'i-lucide-candlestick-chart', hue: 155 },
  markets: { icon: 'i-lucide-chart-line', hue: 230 },
  news: { icon: 'i-lucide-newspaper', hue: 55 },
  analytics: { icon: 'i-lucide-chart-column', hue: 285 },
  monitoring: { icon: 'i-lucide-activity', hue: 20 },
  productivity: { icon: 'i-lucide-list-todo', hue: 195 },
  data: { icon: 'i-lucide-database', hue: 260 },
  social: { icon: 'i-lucide-users', hue: 330 },
  utilities: { icon: 'i-lucide-wrench', hue: 95 },
  fun: { icon: 'i-lucide-sparkles', hue: 350 },
  other: { icon: 'i-lucide-circle-ellipsis', hue: 250 }
}

/** Style for any stored value — legacy slugs fold onto their catalogue slug. */
export function categoryStyle(raw: unknown): CategoryStyle {
  return CATEGORY_STYLE[normalizeWidgetCategory(raw)]
}

export function categoryIcon(raw: unknown): string {
  return categoryStyle(raw).icon
}

/** i18n key for a category's label (call `t(key, slug)` so a missing key shows the slug). */
export function categoryLabelKey(raw: unknown): string {
  return `widget.categories.${normalizeWidgetCategory(raw)}`
}

/** Inline style that hands a chip its hue (`--chip-hue`). */
export function categoryHueStyle(raw: unknown): Record<string, string> {
  return { '--chip-hue': String(categoryStyle(raw).hue) }
}
