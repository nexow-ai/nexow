import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ScreenTabs from '~/components/header/ScreenTabs.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { trimTabName, useScreenTabLabels } from '~/composables/ui-chrome/useTabLabels'
import * as tabIconImageModule from '~/utils/ui/tabIconImage'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useOverlayContextMenu } from '~/composables/ui-chrome/useOverlayContextMenu'

const { shareLiveScreen, phone } = vi.hoisted(() => ({
  shareLiveScreen: vi.fn(),
  phone: {
    isPhone: { value: false },
    orientation: { value: 'landscape' as const },
    viewportRevision: { value: 0 }
  }
}))
mockNuxtImport('useShareHost', () => () => ({
  shareLiveScreen,
  shareLiveWorkspace: vi.fn(),
  shareCanvasWidget: vi.fn(),
  share: vi.fn(),
  close: vi.fn(),
  open: { value: false },
  request: { value: null },
  originIsMine: () => false
}))
mockNuxtImport('usePhoneLayout', () => () => phone)

// ScreenTabs reads the shared useDashboards store. With a fresh in-memory
// IndexedDB and no localStorage, the store boots to Screen 1–3 in Workspace 1.
describe('ScreenTabs', () => {
  beforeEach(() => {
    shareLiveScreen.mockReset()
    phone.isPhone.value = false
    useScreenTabLabels().mode.value = 'auto'
    useScreenTabLabels().trim.value = 'off'
  })

  it('hides the screen title on a phone and keeps the letter', async () => {
    phone.isPhone.value = true
    const wrapper = await mountSuspended(ScreenTabs)
    expect(wrapper.find('span.block.truncate').exists()).toBe(false)
    expect(wrapper.text()).toMatch(/S/)
  })

  // Every tab's menu carries the strip-wide label mode (the strip has no chrome
  // of its own to right-click). The rows are exclusive checkboxes, so a pick
  // keeps the menu open and the strip is seen changing under it.
  describe('tab labels mode', () => {
    // Menus teleport to <body>, and every strip still mounted from an earlier
    // test answers the same shared open key — so scope to the newest backdrop,
    // the one this test's own mount appended last.
    function menuButton(label: string) {
      const menus = document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]')
      const menu = menus[menus.length - 1]
      return Array.from(menu?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label)
    }

    it('switches the strip between icons only and names from the tab menu', async () => {
      const wrapper = await mountSuspended(ScreenTabs)
      expect(wrapper.find('span.block.truncate').exists()).toBe(true)

      await wrapper.findAll('div[draggable="true"]')[0]!.trigger('contextmenu')
      menuButton('Tab labels')!.click()
      await nextTick()
      expect(menuButton('Fit automatically')).toBeTruthy()
      expect(menuButton('Icon and name')).toBeTruthy()

      menuButton('Icon only')!.click()
      await nextTick()
      await nextTick()
      expect(useScreenTabLabels().mode.value).toBe('icons')
      // Applied from the very first (unmeasured) frame — a strip persisted as
      // icons-only must not flash its titles before the header measures.
      expect(wrapper.find('span.block.truncate').exists()).toBe(false)
      expect(wrapper.text()).toMatch(/S/)
      // The pick is a checkbox: the menu and its flyout stay up.
      expect(menuButton('Icon and name')).toBeTruthy()

      menuButton('Icon and name')!.click()
      await nextTick()
      await nextTick()
      expect(useScreenTabLabels().mode.value).toBe('names')
      expect(wrapper.find('span.block.truncate').exists()).toBe(true)
    })

    // The third shape: a tab can also be the name WITHOUT the letter/emoji box,
    // which is the one combination the older two-way choice couldn't express.
    it('drops the letter in name-only mode', async () => {
      const wrapper = await mountSuspended(ScreenTabs)
      // Scoped to a live tab: the hidden measuring mirrors carry letter spans
      // of their own, and the compact one keeps its letter in every mode.
      const firstTab = () => wrapper.findAll('div[draggable="true"]')[0]!
      expect(firstTab().find('span.uppercase').exists()).toBe(true)

      await firstTab().trigger('contextmenu')
      menuButton('Tab labels')!.click()
      await nextTick()

      menuButton('Name only')!.click()
      await nextTick()
      await nextTick()
      expect(useScreenTabLabels().mode.value).toBe('titles')
      expect(firstTab().find('span.uppercase').exists()).toBe(false)
      expect(firstTab().find('span.block.truncate').exists()).toBe(true)
    })

    // Shortening is not a fifth shape: it rides along with whichever of them
    // draws a title, so it is a toggle of its own in the same flyout.
    it('cuts long names to a fixed length while the tab still answers with the whole one', async () => {
      const { dashboards, updateDashboard } = useDashboards()
      const target = dashboards.value[0]!
      const original = target.name
      updateDashboard(target.id, { name: 'Quarterly revenue' })

      const wrapper = await mountSuspended(ScreenTabs)
      const firstTab = () => wrapper.findAll('div[draggable="true"]')[0]!
      expect(firstTab().text()).toContain('Quarterly revenue')

      await firstTab().trigger('contextmenu')
      menuButton('Tab labels')!.click()
      await nextTick()
      menuButton('Trim to 8 letters')!.click()
      await nextTick()
      await nextTick()

      expect(useScreenTabLabels().trim.value).toBe('8')
      expect(firstTab().text()).toContain('Quarterl…')
      expect(firstTab().text()).not.toContain('Quarterly revenue')
      // The cut is cosmetic — the screen keeps its name, and the tab still
      // announces it in full.
      expect(dashboards.value.find(d => d.id === target.id)?.name).toBe('Quarterly revenue')
      expect(firstTab().find('div[aria-label]').attributes('aria-label')).toBe('Quarterly revenue')

      updateDashboard(target.id, { name: original })
    })

    it('cuts at either length, leaves short names alone and never splits an emoji', () => {
      expect(trimTabName('Screen 1', '8')).toBe('Screen 1')
      expect(trimTabName('Screen 1', '4')).toBe('Scre…')
      expect(trimTabName('Quarterly revenue', 'off')).toBe('Quarterly revenue')
      expect(trimTabName('Sales 2026 🚀 review', '8')).toBe('Sales 20…')
      // The cut lands exactly on the rocket, which spans two UTF-16 units: a
      // plain slice(0, 4) would keep half of it and print a replacement box.
      expect(trimTabName('Q1 🚀 revenue', '4')).toBe('Q1 🚀…')
    })
  })

  // Resting on another screen's tab shows that screen's picture (useScreenPictures).
  describe('hover preview', () => {
    const PICTURE = 'data:image/jpeg;base64,c2hvdA=='
    const previews = (w: Awaited<ReturnType<typeof mountSuspended>>) =>
      w.findAllComponents({ name: 'UPopover' }).filter((p: { props: (key: string) => unknown }) => p.props('mode') === 'hover')
    const shown = () => document.body.querySelectorAll('[data-testid="screen-tab-preview"]').length

    function pictureAll() {
      const { dashboards } = useDashboards()
      useWidgetThumbnails().thumbnails.value = Object.fromEntries(
        dashboards.value.map((d) => [`screen:${d.id}`, PICTURE])
      )
    }

    beforeEach(() => {
      useWidgetThumbnails().thumbnails.value = {}
      // An earlier case may leave a tab menu open on the shared key, and a menu suppresses
      // the preview.
      useOverlayContextMenu().openKey.value = null
    })

    it('opens on another screen\'s tab, showing its picture and name', async () => {
      pictureAll()
      const wrapper = await mountSuspended(ScreenTabs)
      const { dashboards, activeId } = useDashboards()
      const other = dashboards.value.findIndex((d) => d.id !== activeId.value)
      const before = shown()

      previews(wrapper)[other]!.vm.$emit('update:open', true)
      await nextTick()
      expect(previews(wrapper)[other]!.props('open')).toBe(true)
      await vi.waitFor(() => expect(shown()).toBe(before + 1))
      const card = [...document.body.querySelectorAll('[data-testid="screen-tab-preview"]')].at(-1)!
      expect(card.querySelector('img')!.getAttribute('src')).toBe(PICTURE)
      expect(card.textContent).toContain(dashboards.value[other]!.name)
    })

    it('never opens on the screen you are on, or for a screen with no picture yet', async () => {
      const wrapper = await mountSuspended(ScreenTabs)
      const { dashboards, activeId } = useDashboards()
      const active = dashboards.value.findIndex((d) => d.id === activeId.value)
      const other = dashboards.value.findIndex((d) => d.id !== activeId.value)

      previews(wrapper)[other]!.vm.$emit('update:open', true)
      await nextTick()
      expect(previews(wrapper)[other]!.props('open')).toBe(false)

      pictureAll()
      previews(wrapper)[active]!.vm.$emit('update:open', true)
      await nextTick()
      expect(previews(wrapper)[active]!.props('open')).toBe(false)
    })

    // A drag owns the strip: no card may open over the tabs being reordered.
    it('stays shut while a tab is being dragged', async () => {
      pictureAll()
      const wrapper = await mountSuspended(ScreenTabs)
      const { dashboards, activeId } = useDashboards()
      const other = dashboards.value.findIndex((d) => d.id !== activeId.value)

      await wrapper.findAll('div[draggable="true"]')[other]!.trigger('dragstart', { dataTransfer: { setData: () => {}, effectAllowed: '' } })
      previews(wrapper)[other]!.vm.$emit('update:open', true)
      await nextTick()
      expect(previews(wrapper)[other]!.props('open')).toBe(false)
      await wrapper.findAll('div[draggable="true"]')[other]!.trigger('dragend')
    })
  })

  it('renders a tab per dashboard and shows its name', async () => {
    const wrapper = await mountSuspended(ScreenTabs)
    // Each tab shows its screen name; the default store has three screens.
    expect(wrapper.text()).toContain('Screen 1')
    expect(wrapper.text()).toContain('Screen 2')
    expect(wrapper.text()).toContain('Screen 3')
  })

  // Themes → Layout → Header tabs: workspaces. Same strip, the other list.
  it('carries the workspaces when the theme swaps them into the header', async () => {
    const { workspaces, activeWorkspaceId, addWorkspace, removeWorkspace, setActiveWorkspace } = useDashboards()
    const first = activeWorkspaceId.value
    const extra = addWorkspace()
    setActiveWorkspace(first)

    const wrapper = await mountSuspended(ScreenTabs, { props: { kind: 'workspace' } })
    const tabs = wrapper.findAll('div[draggable="true"]')
    expect(tabs.length).toBe(workspaces.value.length)
    expect(wrapper.text()).toContain(extra.name)
    expect(wrapper.find('button[aria-label="Add workspace"]').exists()).toBe(true)

    await tabs[workspaces.value.findIndex((w) => w.id === extra.id)]!.find('div.cursor-pointer').trigger('click')
    expect(activeWorkspaceId.value).toBe(extra.id)

    setActiveWorkspace(first)
    removeWorkspace(extra.id)
  })

  it('clicking the add (+) button adds a screen', async () => {
    const { dashboards } = useDashboards()
    const before = dashboards.value.length

    const wrapper = await mountSuspended(ScreenTabs)
    const addBtn = wrapper.find('button[aria-label="Add screen"]')
    expect(addBtn.exists()).toBe(true)

    await addBtn.trigger('click')

    expect(dashboards.value.length).toBe(before + 1)
  })

  it('offers the chat emoji picker on the rename popover', async () => {
    const wrapper = await mountSuspended(ScreenTabs)
    await wrapper.find('span.block.truncate').trigger('dblclick')
    await nextTick()

    await vi.waitFor(() => {
      const el = document.body.querySelector('button[aria-label="Pick emoji"]')
      if (!el) throw new Error('emoji picker missing from screen rename')
      return el
    })
  })

  it('saves a picked emoji on the screen icon, not in the name', async () => {
    const pickerStub = {
      props: ['stickers', 'side', 'align', 'open'],
      emits: ['select', 'update:open'],
      template: `<div :data-stickers="String(stickers)">
        <slot />
        <button type="button" class="test-pick-emoji" @click="$emit('select', '🗼', 'emoji')">🗼</button>
      </div>`
    }
    const { dashboards } = useDashboards()
    const firstId = dashboards.value[0]!.id
    const wrapper = await mountSuspended(ScreenTabs, {
      global: { stubs: { AccountMessagesEmojiPicker: pickerStub } }
    })
    await wrapper.find('span.block.truncate').trigger('dblclick')
    await nextTick()

    const pick = await vi.waitFor(() => {
      const el = document.body.querySelector('.test-pick-emoji') as HTMLButtonElement | null
      if (!el) throw new Error('emoji pick stub missing')
      return el
    })
    pick.click()
    await nextTick()

    const save = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Save'
    )
    expect(save).toBeTruthy()
    save!.click()
    await nextTick()

    const saved = dashboards.value.find((d) => d.id === firstId)
    expect(saved?.icon).toBe('🗼')
    expect(saved?.name).not.toContain('🗼')
  })

  it('wears a picked connection logo, and prints the logo rather than its token', async () => {
    const token = 'logo:binance/binance-icon.png'
    const pickerStub = {
      props: ['stickers', 'logos', 'side', 'align', 'open'],
      emits: ['select', 'update:open'],
      template: `<div :data-logos="String(logos)">
        <slot />
        <button type="button" class="test-pick-logo" @click="$emit('select', '${token}', 'logo')">B</button>
      </div>`
    }
    const { dashboards, updateDashboard } = useDashboards()
    const firstId = dashboards.value[0]!.id
    const wrapper = await mountSuspended(ScreenTabs, {
      global: { stubs: { AccountMessagesEmojiPicker: pickerStub } }
    })
    await wrapper.find('span.block.truncate').trigger('dblclick')
    await nextTick()

    // Popovers from earlier tests are still in <body> (and re-render with this
    // mount's stub), so take the newest — the one this mount just appended.
    const pick = await vi.waitFor(() => {
      const all = document.body.querySelectorAll<HTMLButtonElement>('.test-pick-logo')
      const el = all[all.length - 1]
      if (!el) throw new Error('logo pick stub missing')
      return el
    })
    // The icon picker asks for the token, not the picture: the bundler's hashed
    // URL would stop resolving the next time the app is built.
    expect(pick.parentElement?.getAttribute('data-logos')).toBe('icon')
    pick.click()
    await nextTick()

    // The letter box around the picker, and the row that box sits in.
    const box = pick.parentElement!.parentElement!
    // A token is not something you can sensibly type over, so the letter field
    // gives way to the logo itself (clicking it puts the letter back).
    // (The upload key's hidden file input stays; only the letter field gives way.)
    expect(box.querySelector('input:not([type="file"])')).toBeNull()
    expect(box.querySelector('button[aria-label="Remove the logo"] img')).toBeTruthy()

    const save = box.parentElement!.querySelector('button[aria-label="Save"]') as HTMLButtonElement
    save.click()
    await nextTick()

    expect(dashboards.value.find((d) => d.id === firstId)?.icon).toBe(token)
    // Every place the strip draws a letter draws this instead — the one that
    // forgot would print "logo:binance/binance-icon.png" across its tab.
    await vi.waitFor(() => {
      expect(wrapper.find('img[src]').exists()).toBe(true)
    })
    expect(wrapper.text()).not.toContain('logo:')

    updateDashboard(firstId, { icon: undefined })
  })

  it('wears an uploaded image as the tab icon, kept small in the icon itself', async () => {
    const upload = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA='
    const shrink = vi.spyOn(tabIconImageModule, 'imageFileToTabIcon').mockResolvedValue(upload)
    const { dashboards, updateDashboard } = useDashboards()
    const firstId = dashboards.value[0]!.id
    const wrapper = await mountSuspended(ScreenTabs)
    await wrapper.find('span.block.truncate').trigger('dblclick')
    await nextTick()

    // Popovers from earlier tests are still in <body>; take the newest.
    const button = await vi.waitFor(() => {
      const all = document.body.querySelectorAll<HTMLButtonElement>('button[aria-label="Upload image"]')
      const el = all[all.length - 1]
      if (!el) throw new Error('upload button missing from screen rename')
      return el
    })
    const input = button.nextElementSibling as HTMLInputElement
    expect(input.type).toBe('file')
    expect(input.accept).toBe('image/*')
    const file = new File(['x'], 'me.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input.dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(shrink).toHaveBeenCalledWith(file))
    await nextTick()

    // The picture takes the letter box over, like a picked logo.
    const box = button.parentElement!
    await vi.waitFor(() => expect(box.querySelector('button[aria-label="Remove the logo"] img')?.getAttribute('src')).toBe(upload))

    const save = box.parentElement!.querySelector('button[aria-label="Save"]') as HTMLButtonElement
    save.click()
    await nextTick()

    expect(dashboards.value.find((d) => d.id === firstId)?.icon).toBe(upload)
    await vi.waitFor(() => expect(wrapper.find(`img[src="${upload}"]`).exists()).toBe(true))
    expect(wrapper.text()).not.toContain('data:image')

    shrink.mockRestore()
    updateDashboard(firstId, { icon: undefined })
  })

  it('renames a dashboard via the rename popover', async () => {
    const { dashboards } = useDashboards()
    const wrapper = await mountSuspended(ScreenTabs)

    const firstId = dashboards.value[0]!.id
    const tabLabel = wrapper.find('span.block.truncate')
    await tabLabel.trigger('dblclick')
    await nextTick()

    const input = await vi.waitFor(() => {
      const el = document.body.querySelector(
        'input[placeholder="Screen name"]'
      ) as HTMLInputElement | null
      if (!el) throw new Error('rename input not open')
      return el
    })
    input.value = 'Renamed'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()

    const renamed = dashboards.value.find((d) => d.id === firstId)
    expect(renamed?.name).toBe('Renamed')
  })

  // Double-click to rename lands on the name with all of it selected, so typing
  // replaces it — not on the letter box, and not as a bare caret after the text.
  it('opens the rename popover with the whole name selected', async () => {
    const { dashboards } = useDashboards()
    const wrapper = await mountSuspended(ScreenTabs)

    const name = dashboards.value[0]!.name
    await wrapper.find('span.block.truncate').trigger('dblclick')
    await nextTick()

    await vi.waitFor(() => {
      // The newest match: popovers earlier tests left open stay in <body>.
      const all = document.body.querySelectorAll<HTMLInputElement>('input[placeholder="Screen name"]')
      const input = all[all.length - 1]
      if (!input) throw new Error('rename input not open')
      expect(document.activeElement).toBe(input)
      expect(input.value).toBe(name)
      expect(input.selectionStart).toBe(0)
      expect(input.selectionEnd).toBe(name.length)
    })
    wrapper.unmount()
  })

  it('opens rename from the tab context menu', async () => {
    const { dashboards } = useDashboards()
    const wrapper = await mountSuspended(ScreenTabs)

    const target = dashboards.value[0]!
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[0]!.trigger('contextmenu')

    const renameBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Rename')
    )
    expect(renameBtn).toBeTruthy()
    renameBtn!.click()
    await nextTick()

    const input = document.body.querySelector(
      'input[placeholder="Screen name"]'
    ) as HTMLInputElement
    expect(input).toBeTruthy()
    input.value = 'From menu'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()

    expect(dashboards.value.find((d) => d.id === target.id)?.name).toBe('From menu')
  })

  it('shows a close button only on empty screens', async () => {
    const { dashboards, addWidget, addBoardElement } = useDashboards()
    const withWidget = dashboards.value[0]!
    const withBoard = dashboards.value[1]!
    const empty = dashboards.value[2]!
    addWidget(withWidget.id)
    addBoardElement({ kind: 'note' }, withBoard.id)

    const wrapper = await mountSuspended(ScreenTabs)

    const closeEmpty = wrapper.find(`button[aria-label="Close ${empty.name}"]`)
    expect(closeEmpty.exists()).toBe(true)
    expect(wrapper.find(`button[aria-label="Close ${withWidget.name}"]`).exists()).toBe(false)
    expect(wrapper.find(`button[aria-label="Close ${withBoard.name}"]`).exists()).toBe(false)
  })

  it('closes an empty screen immediately from the tab X', async () => {
    const { dashboards } = useDashboards()
    const empty = dashboards.value[dashboards.value.length - 1]!
    const id = empty.id

    const wrapper = await mountSuspended(ScreenTabs)
    const closeBtn = wrapper.find(`button[aria-label="Close ${empty.name}"]`)
    expect(closeBtn.exists()).toBe(true)
    await closeBtn.trigger('click')

    await vi.waitFor(() => {
      expect(dashboards.value.some((d) => d.id === id)).toBe(false)
    })
    expect(document.body.textContent).not.toContain('Close screen?')
  })

  it('hides the tab X when only one screen remains', async () => {
    const { dashboards, removeDashboard } = useDashboards()
    while (dashboards.value.length > 1) {
      removeDashboard(dashboards.value[dashboards.value.length - 1]!.id)
    }
    const last = dashboards.value[0]!

    const wrapper = await mountSuspended(ScreenTabs)
    expect(wrapper.find(`button[aria-label="Close ${last.name}"]`).exists()).toBe(false)
  })

  it('opens the confirm modal when removing (via the tab menu) a screen that holds widgets', async () => {
    const { dashboards, addDashboard, addWidget } = useDashboards()
    // Need >1 screen so the menu's Close item is enabled, and a widget so
    // removal triggers the confirmation flow instead of an immediate delete.
    addDashboard()
    const target = dashboards.value[dashboards.value.length - 1]!
    addWidget(target.id)
    expect(target.widgets.length).toBeGreaterThan(0)

    const wrapper = await mountSuspended(ScreenTabs)

    // Removal now lives in the tab's right-click menu. Open it on the target tab.
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[tabs.length - 1]!.trigger('contextmenu')

    // The teleported menu renders each item as a button labelled with its text;
    // click the "Close <name>" one to request closure.
    const removeBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(`Close ${target.name}`)
    )
    expect(removeBtn).toBeTruthy()
    removeBtn!.click()
    await nextTick()

    // With widgets present, the destructive ConfirmModal opens.
    expect(document.body.textContent).toContain('Close screen?')
  })

  // "Publish" on a screen tab must open THE marketplace/community dialog
  // (ShareAssetModal via the host) — same path widgets and workspaces use.
  // The old "Share publicly…" create door is gone so screens don't open a
  // different modal under a publish-shaped label.
  it('publishes a screen through the marketplace host, not the public-profile modal', async () => {
    const { dashboards, addWidget } = useDashboards()
    const target = dashboards.value[0]!
    addWidget(target.id)

    const wrapper = await mountSuspended(ScreenTabs)
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[0]!.trigger('contextmenu')

    const labels = Array.from(document.body.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
    expect(labels).toContain('Publish')
    expect(labels.some((l) => l.includes('Share publicly'))).toBe(false)

    const publishBtn = Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.trim() === 'Publish'
    )
    expect(publishBtn).toBeTruthy()
    publishBtn!.click()
    await nextTick()

    expect(shareLiveScreen).toHaveBeenCalledWith(expect.objectContaining({ id: target.id }))
    // Choosing Publish must not open the public-profile modal.
    expect(document.body.textContent).not.toContain('Publish this screen')
  })

  // Three kinds of "sharing" now live on one menu, and the whole reason the
  // live-collaboration feature is called "Collaborate" rather than "Share" is
  // that these labels have to be tellable apart at a glance.
  it('offers live collaboration under a label that cannot be confused with publishing', async () => {
    const { dashboards, addWidget } = useDashboards()
    addWidget(dashboards.value[0]!.id)

    const wrapper = await mountSuspended(ScreenTabs)
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[0]!.trigger('contextmenu')

    const labels = Array.from(document.body.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
    expect(labels).toContain('Collaborate live…')
    expect(labels).toContain('Publish')
  })

  it('opens the collaborate dialog for a free account instead of disabling the item', async () => {
    // A disabled menu item answers nothing. The dialog it opens shows the
    // feature and routes to the plans, so the click always goes somewhere.
    const wrapper = await mountSuspended(ScreenTabs)
    const tabs = wrapper.findAll('div[draggable="true"]')
    await tabs[0]!.trigger('contextmenu')

    const collabBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Collaborate live…'
    )
    expect(collabBtn).toBeTruthy()
    expect(collabBtn!.hasAttribute('disabled')).toBe(false)
    collabBtn!.click()
    await nextTick()
    await nextTick()

    expect(document.body.textContent).toContain('Collaborate on')
  })
})
