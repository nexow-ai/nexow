// usePanelInfoMenu — the right-click "what is this panel?" card on the top-level
// side panels.
//
// What this protects, all of it from the source's own comment:
//  - a panel's <aside> handler and its <UiPanelInfoMenu> are TWO separate calls with
//    the same id, and they must land on one shared slice of state — otherwise the
//    handler opens a menu the component never renders;
//  - the id is namespaced (`panel-info:<id>`), so a panel can never collide with the
//    widget / canvas / tab menus that share the same app-wide overlay state;
//  - because that state is shared, opening any other menu closes this one — only one
//    context menu is ever on screen;
//  - the id is a MaybeRefOrGetter because PanelInfoMenu.vue passes `() => props.panelId`;
//    a captured value would leave the card wired to the previous panel;
//  - the card opens AT the pointer, clamped back inside the viewport so a right-click
//    near the edge doesn't open it off-screen.

import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import { usePanelInfoMenu } from '~/composables/ui-chrome/usePanelInfoMenu'
import { useOverlayContextMenu } from '~/composables/ui-chrome/useOverlayContextMenu'
import { useWidgetContextMenu } from '~/composables/widgets/useWidgetContextMenu'

/** What the panel's <aside @contextmenu> hands the composable. */
function rightClick(clientX: number, clientY: number): MouseEvent {
  return { clientX, clientY } as unknown as MouseEvent
}

describe('usePanelInfoMenu', () => {
  beforeEach(async () => {
    await mountSuspended({ template: '<div />' })
    useOverlayContextMenu().close()
  })

  it('opens the card at the pointer under a namespaced key', () => {
    const menu = usePanelInfoMenu('library')

    menu.onContextMenu(rightClick(12, 34))

    expect(menu.open.value).toBe(true)
    expect(menu.x.value).toBe(12)
    expect(menu.y.value).toBe(34)
    // Namespaced so `library` the panel and `library` anything-else can't collide.
    expect(useOverlayContextMenu().openKey.value).toBe('panel-info:library')
  })

  it('keeps the card on screen when the panel is right-clicked near the edge', () => {
    const menu = usePanelInfoMenu('settings')

    menu.onContextMenu(rightClick(window.innerWidth + 500, window.innerHeight + 500))

    expect(menu.x.value).toBe(window.innerWidth - 184)
    expect(menu.y.value).toBe(window.innerHeight - 96)
  })

  it('shares one slice between the <aside> handler and the menu component', () => {
    // CommunityPanel.vue calls usePanelInfoMenu('community') for @contextmenu;
    // PanelInfoMenu.vue calls it again for the overlay it renders.
    const onPanel = usePanelInfoMenu('community')
    const inMenu = usePanelInfoMenu('community')

    onPanel.onContextMenu(rightClick(40, 50))

    expect(inMenu.open.value).toBe(true)
    expect(inMenu.x.value).toBe(40)
    expect(inMenu.y.value).toBe(50)

    // Closing from the rendered menu (its v-model writes false) closes the panel's.
    inMenu.open.value = false
    expect(onPanel.open.value).toBe(false)
  })

  it('never leaves two panel cards open at once', () => {
    const library = usePanelInfoMenu('library')
    const copilotMenu = usePanelInfoMenu('copilot')

    library.onContextMenu(rightClick(1, 1))
    copilotMenu.onContextMenu(rightClick(2, 2))

    expect(library.open.value).toBe(false)
    expect(copilotMenu.open.value).toBe(true)
  })

  it('gives way to any other overlay menu, and takes it back', () => {
    const panel = usePanelInfoMenu('copilot')
    const widget = useWidgetContextMenu('w-1')

    panel.onContextMenu(rightClick(5, 5))
    expect(panel.open.value).toBe(true)

    // An inner section that does NOT .stop its own right-click still wins.
    widget.show(6, 6)
    expect(panel.open.value).toBe(false)
    expect(widget.open.value).toBe(true)

    panel.onContextMenu(rightClick(7, 7))
    expect(widget.open.value).toBe(false)
    expect(panel.open.value).toBe(true)
  })

  it('close() only closes its own card', () => {
    const marketplace = usePanelInfoMenu('marketplace')
    const settings = usePanelInfoMenu('settings')

    marketplace.onContextMenu(rightClick(3, 3))

    settings.close()
    expect(marketplace.open.value).toBe(true)

    marketplace.close()
    expect(marketplace.open.value).toBe(false)
    expect(useOverlayContextMenu().openKey.value).toBeNull()
  })

  it('follows a reactive panel id, the way PanelInfoMenu passes its prop', () => {
    const panelId = ref('copilot')
    const menu = usePanelInfoMenu(() => panelId.value)

    menu.onContextMenu(rightClick(8, 9))
    expect(menu.open.value).toBe(true)

    // The same component is reused for another panel: it must stop claiming the
    // card that belongs to the old id.
    panelId.value = 'settings'
    expect(menu.open.value).toBe(false)
    expect(useOverlayContextMenu().openKey.value).toBe('panel-info:copilot')

    menu.onContextMenu(rightClick(10, 11))
    expect(useOverlayContextMenu().openKey.value).toBe('panel-info:settings')
    expect(menu.open.value).toBe(true)
  })
})
