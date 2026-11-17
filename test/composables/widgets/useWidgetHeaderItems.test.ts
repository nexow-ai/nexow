import { beforeEach, describe, expect, it } from 'vitest'
import {
  WIDGET_HEADER_ITEMS,
  useWidgetHeaderItems
} from '~/composables/widgets/useWidgetHeaderItems'

describe('tile header item', () => {
  beforeEach(() => {
    useWidgetHeaderItems().showAll()
  })

  // The restored button joins the same customization menu as the other header
  // controls, including the shared "Show all" reset.
  it('can hide the tile control and restore it with the rest of the header', () => {
    const items = useWidgetHeaderItems()
    expect(WIDGET_HEADER_ITEMS.some(item => item.id === 'tile')).toBe(true)
    expect(items.isVisible('tile')).toBe(true)

    items.toggle('tile')
    expect(items.isVisible('tile')).toBe(false)
    expect(items.anyHidden.value).toBe(true)

    items.showAll()
    expect(items.isVisible('tile')).toBe(true)
    expect(items.anyHidden.value).toBe(false)
  })

  it('translates tile controls and their customization row in every shipped locale', () => {
    const widgetLocales = import.meta.glob<{
      widget: { collapseToTile: string, openTile: string, headerItems: Record<string, string> }
    }>('../../../i18n/locales/*/widget.json', { eager: true, import: 'default' })

    for (const [path, locale] of Object.entries(widgetLocales)) {
      expect(locale.widget.collapseToTile, path).toBeTruthy()
      expect(locale.widget.openTile, path).toBeTruthy()
      expect(locale.widget.headerItems.tile, path).toBeTruthy()
    }
  })
})
