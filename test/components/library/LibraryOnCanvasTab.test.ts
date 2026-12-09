// The On canvas tree: worksheet → screen → widget. Four things here are load-bearing:
//
//   * EMPTY SCREENS ARE LISTED. They look like dead rows but they are the only drop
//     target for moving a widget onto a screen that has nothing on it yet.
//   * ONE WORKSHEET MEANS NO WORKSHEET LEVEL. A single-workspace user should never
//     see a fold that can only ever contain everything.
//   * LOCATING A HIDDEN WIDGET UNHIDES IT FIRST — otherwise the jump lands on
//     nothing and reads as a broken button.
//   * A HEADER DROP CLEARS THE DRAG BY HAND. The move unmounts the dragged row, so
//     its own @dragend never fires and the canvas preview would stay stuck.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import LibraryOnCanvasTab from '~/components/library/LibraryOnCanvasTab.vue'

const MIME = 'application/x-nexow-widget'

const { store } = vi.hoisted(() => ({
  store: {
    workspaces: [] as unknown[],
    activeWorkspaceId: 'ws1',
    drop: null as unknown,
    thumbnail: null as string | null,
    embeds: {} as Record<string, string>,
    kinds: {} as Record<string, string>,
    saveToLibrary: vi.fn(async () => true),
    setActiveWorkspace: vi.fn(),
    addWidget: vi.fn(),
    updateWidget: vi.fn(),
    renameWorkspace: vi.fn(),
    renameDashboard: vi.fn(),
    focusWidget: vi.fn(),
    toggleWidgetHidden: vi.fn(),
    moveWidgetToScreen: vi.fn(),
    startDrag: vi.fn(),
    endLibraryDrag: vi.fn(),
    readDrop: vi.fn(() => store.drop)
  }
}))

mockNuxtImport('useDashboards', () => () => ({
  workspaces: ref(store.workspaces),
  activeWorkspaceId: ref(store.activeWorkspaceId),
  activeDashboard: ref({ id: 'd1' }),
  activeScreenIdFor: (wsId: string) => `${wsId}-active`,
  highlightWidgetId: ref<string | null>(null),
  setActiveWorkspace: store.setActiveWorkspace,
  addWidget: store.addWidget,
  updateWidget: store.updateWidget,
  renameWorkspace: store.renameWorkspace,
  renameDashboard: store.renameDashboard,
  focusWidget: store.focusWidget,
  toggleWidgetHidden: store.toggleWidgetHidden,
  moveWidgetToScreen: store.moveWidgetToScreen
}))
mockNuxtImport('useWidgetDnD', () => () => ({
  mime: MIME,
  startDrag: store.startDrag,
  endLibraryDrag: store.endLibraryDrag,
  readDrop: store.readDrop
}))
mockNuxtImport('useWidgetThumbnails', () => () => ({
  thumbnailFor: () => store.thumbnail,
  // The rows show the chosen icon before the captured preview (pictureFor).
  pictureFor: () => store.thumbnail,
  isFresh: () => false
}))
// Which widgets are showing a host-level embed right now (the runtime fills this
// in for real — see useWidgetEmbeds).
mockNuxtImport('useWidgetEmbeds', () => () => ({
  embedUrlFor: (id: string) => store.embeds[id]
}))

// What each widget holds (the runtime fills this in for mounted widgets).
mockNuxtImport('useWidgetContentKinds', () => () => ({
  kindOf: (id: string) => store.kinds[id]
}))
mockNuxtImport('useSaveCanvasWidget', () => () => ({
  saveToLibrary: store.saveToLibrary,
  savingWidgetId: ref<string | null>(null)
}))

const widget = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, title: id.toUpperCase(), fx: 0, fy: 0, fw: 1, fh: 1, ...over })

const dash = (id: string, name: string, widgets: unknown[] = []) => ({ id, name, widgets })

/** A DragEvent carrying (or not carrying) the widget mime type. */
function dragEvent(hasMime = true) {
  return {
    dataTransfer: { types: hasMime ? [MIME] : ['text/plain'], dropEffect: '' },
    preventDefault: vi.fn()
  }
}

beforeEach(() => {
  store.workspaces = [{
    id: 'ws1',
    name: 'Desk',
    dashboards: [dash('d1', 'Markets', [widget('w1')])]
  }]
  store.activeWorkspaceId = 'ws1'
  store.drop = { kind: 'open', id: 'w1' }
  store.thumbnail = null
  store.embeds = {}
  store.kinds = {}
  vi.clearAllMocks()
})

const mount = () => mountSuspended(LibraryOnCanvasTab)
const rows = (w: Awaited<ReturnType<typeof mount>>) => w.findAllComponents({ name: 'LibraryRow' })

/** Two worksheets, so the worksheet level renders. */
function twoWorkspaces() {
  store.workspaces = [
    { id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets', [widget('w1')]), dash('d2', 'Empty')] },
    { id: 'ws2', name: 'Research', dashboards: [dash('d3', 'Notes', [widget('w2'), widget('w3')])] }
  ]
}

/** The first card's ⋯ menu (install, save to library, hide / show). */
type MenuHost = { findAllComponents: (q: { name: string }) => Array<{ find: (s: string) => { exists: () => boolean }, props: (k: string) => unknown }> }
const menuItems = (w: MenuHost) => ((w.findAllComponents({ name: 'UDropdownMenu' }).find(m => m.find('[data-testid="on-canvas-more"]').exists())?.props('items') ?? []) as Array<Array<{ label: string; onSelect?: () => void }>>).flat()
const pick = (w: MenuHost, label: string) => menuItems(w).find(i => i.label === label)!.onSelect!()

describe('LibraryOnCanvasTab', () => {
  describe('with nothing on the canvas', () => {
    it('welcomes instead of showing an empty tree', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets')] }]
      const wrapper = await mount()

      expect(wrapper.text()).toContain('Widgets on your canvas')
      expect(rows(wrapper)).toHaveLength(0)
    })

    it('adds a widget to the active screen', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets')] }]
      const wrapper = await mount()
      await wrapper.findAll('button').find(b => b.text().includes('Add widget'))!.trigger('click')

      expect(store.addWidget).toHaveBeenCalledWith('d1')
    })
  })

  describe('the tree', () => {
    // A fold that can only ever hold everything is pure noise.
    it('skips the worksheet level when there is only one', async () => {
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Desk"]').exists()).toBe(false)
      expect(wrapper.find('button[aria-label="Markets"]').exists()).toBe(true)
    })

    it('shows the worksheet level once there are two', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Desk"]').exists()).toBe(true)
      expect(wrapper.find('button[aria-label="Research"]').exists()).toBe(true)
    })

    // Grouped widgets belong to the Groups tab; listing them twice would make the
    // counts disagree with each other.
    it('leaves grouped widgets out of the tree and its counts', async () => {
      store.workspaces = [{
        id: 'ws1',
        name: 'Desk',
        dashboards: [dash('d1', 'Markets', [widget('w1'), widget('w2', { groupId: 'g1' })])]
      }]
      const wrapper = await mount()

      expect(rows(wrapper).map(r => r.props('title'))).toEqual(['W1'])
    })

    it('counts widgets per worksheet across its screens', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      // Research holds two widgets on one screen.
      const research = wrapper.findAll('section')[1]!
      expect(research.text()).toContain('2')
    })

    // Empty screens are the drop target for "move this widget somewhere blank".
    it('keeps empty screens listed', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Empty"]').exists()).toBe(true)
    })

    it('marks which worksheet is active', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      expect(wrapper.findAll('[title="Active worksheet"]')).toHaveLength(1)
    })
  })

  describe('collapsing', () => {
    // Opening the panel on a busy account should not dump every worksheet's
    // widgets at once — only the one you are working in.
    it('starts with the non-active worksheets collapsed', async () => {
      twoWorkspaces()
      store.activeWorkspaceId = 'ws1'
      const wrapper = await mount()

      expect(wrapper.find('button[aria-label="Desk"]').attributes('aria-expanded')).toBe('true')
      expect(wrapper.find('button[aria-label="Research"]').attributes('aria-expanded')).toBe('false')
      expect(rows(wrapper).map(r => r.props('title'))).toEqual(['W1'])
    })

    it('expands a collapsed worksheet on click', async () => {
      twoWorkspaces()
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Research"]').trigger('click')

      expect(rows(wrapper).map(r => r.props('title'))).toEqual(['W1', 'W2', 'W3'])
    })

    it('screens start open and fold on click', async () => {
      const wrapper = await mount()
      const screen = wrapper.find('button[aria-label="Markets"]')

      expect(screen.attributes('aria-expanded')).toBe('true')
      await screen.trigger('click')
      expect(rows(wrapper)).toHaveLength(0)
      expect(wrapper.find('button[aria-label="Markets"]').attributes('aria-expanded')).toBe('false')
    })
  })

  describe('widget actions', () => {
    it('renames a widget against its own screen', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      rows(wrapper)[0]!.vm.$emit('rename', 'Renamed')
      expect(store.updateWidget).toHaveBeenCalledWith('d1', 'w1', { title: 'Renamed' })
    })

    it('goes to the widget from anywhere on its card', async () => {
      const wrapper = await mount()
      await wrapper.find('[data-testid="library-phone-card"]').trigger('click')
      expect(store.focusWidget).toHaveBeenCalledWith('d1', 'w1')
    })

    it('jumps to a widget on the screen it lives on', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Locate widget"]').trigger('click')

      expect(store.focusWidget).toHaveBeenCalledWith('d1', 'w1')
      expect(store.setActiveWorkspace).not.toHaveBeenCalled()
    })

    // focusWidget only knows screens inside the active workspace, so a cross-
    // worksheet jump has to switch worksheet FIRST or it lands nowhere.
    it('switches worksheet before jumping to a widget on another one', async () => {
      twoWorkspaces()
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Research"]').trigger('click')

      await wrapper.findAll('button[aria-label="Locate widget"]').at(-1)!.trigger('click')

      expect(store.setActiveWorkspace).toHaveBeenCalledWith('ws2')
      expect(store.focusWidget).toHaveBeenCalledWith('d3', 'w3')
    })

    // Jumping to a hidden widget would highlight something invisible.
    it('unhides a hidden widget before jumping to it', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets', [widget('w1', { hidden: true })])] }]
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Locate widget"]').trigger('click')

      expect(store.toggleWidgetHidden).toHaveBeenCalledWith('d1', 'w1')
      expect(store.focusWidget).toHaveBeenCalledWith('d1', 'w1')
    })

    it('hides a visible widget', async () => {
      const wrapper = await mount()
      pick(wrapper as never, 'Hide widget')

      expect(store.toggleWidgetHidden).toHaveBeenCalledWith('d1', 'w1')
    })

    // A hidden widget's eye stays visible without hover — it is the only way back.
    it('labels and pins the eye for a hidden widget', async () => {
      store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets', [widget('w1', { hidden: true })])] }]
      const wrapper = await mount()

      expect(menuItems(wrapper as never).map(i => i.label)).toContain('Show widget')
      expect(wrapper.find('.opacity-50').exists()).toBe(true)
    })

    // A widget showing a host embed has a blank capture by construction: the site
    // is painted over the sandbox, and the capture is taken inside it. The row
    // wears the site's mark and opens the site rather than that white rectangle.
    it('shows the site instead of a blank capture for an embedded page', async () => {
      store.thumbnail = 'data:image/png;base64,blank'
      store.embeds = { w1: 'https://www.bloomberg.com/markets' }
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('thumbnail')).toBeUndefined()
      expect(wrapper.findComponent({ name: 'LibrarySiteIcon' }).exists()).toBe(true)
    })

    it('keeps the capture of a widget that renders its own DOM', async () => {
      store.thumbnail = 'data:image/png;base64,x'
      const wrapper = await mount()

      expect(rows(wrapper)[0]!.props('thumbnail')).toBe('data:image/png;base64,x')
      expect(wrapper.findComponent({ name: 'LibrarySiteIcon' }).exists()).toBe(false)
    })

    it('starts a canvas drag carrying the widget id and title', async () => {
      const wrapper = await mount()
      const evt = dragEvent()

      rows(wrapper)[0]!.vm.$emit('dragstart', evt)
      expect(store.startDrag).toHaveBeenCalledWith(evt, 'open', 'w1', 'W1')
    })
  })

  describe('renaming headers', () => {
    it('renames a screen inline', async () => {
      const wrapper = await mount()
      // Header labels come before the rows they head; the rows carry their own.
      const label = wrapper.findAllComponents({ name: 'UiEditableLabel' })[0]!

      label.vm.$emit('update:modelValue', 'Renamed')
      expect(store.renameDashboard).toHaveBeenCalledWith('d1', 'Renamed')
    })

    it('renames a worksheet inline', async () => {
      twoWorkspaces()
      const wrapper = await mount()
      const label = wrapper.findAllComponents({ name: 'UiEditableLabel' })[0]!

      label.vm.$emit('update:modelValue', 'Renamed')
      expect(store.renameWorkspace).toHaveBeenCalledWith('ws1', 'Renamed')
    })

    // The pencil starts an edit; it must not also toggle the fold underneath.
    it('the pencil starts an edit without folding the section', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Rename screen"]').trigger('click')

      expect(rows(wrapper)).toHaveLength(1)
    })

    // Clicking the resting label is the cheap way to fold; once it is an input,
    // the same click has to stay in the field.
    it('clicking a resting label folds the section', async () => {
      const wrapper = await mount()
      const span = wrapper.findAll('span.cursor-pointer').at(-1)!

      await span.trigger('click')
      expect(rows(wrapper)).toHaveLength(0)
    })

    it('clicking a label being edited does not fold the section', async () => {
      const wrapper = await mount()
      await wrapper.find('button[aria-label="Rename screen"]').trigger('click')
      await wrapper.vm.$nextTick()

      await wrapper.findAll('span.cursor-pointer').at(-1)!.trigger('click')
      expect(rows(wrapper)).toHaveLength(1)
    })
  })

  describe('dropping onto a header', () => {
    it('moves a dragged widget onto the screen it was dropped on', async () => {
      twoWorkspaces()
      const wrapper = await mount()
      const header = wrapper.findAll('.group\\/schead')[1]!

      await header.trigger('drop', dragEvent())
      expect(store.moveWidgetToScreen).toHaveBeenCalledWith('w1', 'd2')
    })

    // The move unmounts the dragged row so its @dragend never fires; without this
    // the canvas keeps rendering a drop preview forever.
    it('clears the drag state by hand on drop', async () => {
      const wrapper = await mount()
      await wrapper.find('.group\\/schead').trigger('drop', dragEvent())

      expect(store.endLibraryDrag).toHaveBeenCalled()
    })

    // A worksheet header has no screen of its own — it routes to whichever screen
    // that worksheet was last on.
    it('routes a worksheet-header drop to that worksheet\'s active screen', async () => {
      twoWorkspaces()
      const wrapper = await mount()

      await wrapper.findAll('.group\\/wshead')[1]!.trigger('drop', dragEvent())
      expect(store.moveWidgetToScreen).toHaveBeenCalledWith('w1', 'ws2-active')
    })

    // Library rows (never-placed widgets) drop onto the canvas, not onto a screen
    // header — moving one would move a widget that isn't there.
    it('ignores a drop that is not an open widget', async () => {
      store.drop = { kind: 'library', id: 'lib1' }
      const wrapper = await mount()

      await wrapper.find('.group\\/schead').trigger('drop', dragEvent())
      expect(store.moveWidgetToScreen).not.toHaveBeenCalled()
      expect(store.endLibraryDrag).toHaveBeenCalled()
    })

    it('highlights the header a widget is over', async () => {
      const wrapper = await mount()
      const header = wrapper.find('.group\\/schead')

      await header.trigger('dragover', dragEvent())
      expect(header.classes()).toContain('bg-primary/10')

      await header.trigger('dragleave')
      expect(wrapper.find('.group\\/schead').classes()).not.toContain('bg-primary/10')
    })

    // Dragging a file or a text selection over the panel must not light it up as
    // a drop target.
    it('ignores a drag carrying anything else', async () => {
      const wrapper = await mount()
      const header = wrapper.find('.group\\/schead')

      await header.trigger('dragover', dragEvent(false))
      expect(header.classes()).not.toContain('bg-primary/10')
    })
  })

  // A widget on the canvas can be kept as a saved card without opening the Library.
  describe('saving to the library', () => {
    const offersSave = (w: Awaited<ReturnType<typeof mount>>) => menuItems(w as never).some(i => i.label === 'Save to library')

    it('saves the widget with its title', async () => {
      store.kinds = { w1: 'code' }
      const wrapper = await mount()
      pick(wrapper as never, 'Save to library')

      expect(store.saveToLibrary).toHaveBeenCalledWith('w1', 'W1')
    })

    // A widget on another screen isn't mounted, so its kind is unknown: still offered.
    it('offers it when the kind is not known yet', async () => {
      const wrapper = await mount()
      expect(offersSave(wrapper)).toBe(true)
    })

    it('is not offered for a website, phone or other starter', async () => {
      store.kinds = { w1: 'website' }
      const wrapper = await mount()
      expect(offersSave(wrapper)).toBe(false)
    })
  })
})

describe('LibraryOnCanvasTab search', () => {
  it('keeps only matching widgets and says so when nothing matches', async () => {
    store.workspaces = [{ id: 'ws1', name: 'Desk', dashboards: [dash('d1', 'Markets', [widget('w1'), widget('w2', { title: 'Weather' })])] }]
    const wrapper = await mount()
    await wrapper.find('input[data-testid="on-canvas-search"]').setValue('weath')
    expect(wrapper.text()).toContain('Weather')
    expect(wrapper.text()).not.toContain('W1')
    await wrapper.find('input[data-testid="on-canvas-search"]').setValue('zzz')
    expect(wrapper.find('[data-testid="on-canvas-no-results"]').exists()).toBe(true)
  })

  it('switches the cards to tiles', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.lib-phone, [data-layout="phone"]').exists() || wrapper.html().includes('lib-phone')).toBe(true)
    await wrapper.find('[data-testid="on-canvas-display-tile"]').trigger('click')
    expect(wrapper.find('[data-testid="on-canvas-display-tile"]').attributes('aria-pressed')).toBe('true')
    await wrapper.find('[data-testid="on-canvas-display-row"]').trigger('click')
    expect(wrapper.find('[data-testid="on-canvas-display-row"]').attributes('aria-pressed')).toBe('true')
  })
})
