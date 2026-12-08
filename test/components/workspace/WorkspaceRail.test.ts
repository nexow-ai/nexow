// WorkspaceRail rename popover: the letter box is a 1–2 char icon AND the same
// emoji catalogue the DM chat uses. The picker component is already covered;
// this file only checks the wiring — the trigger lives in the letter box, a
// pick writes the draft icon, and Save persists it on the workspace.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import WorkspaceRail from '~/components/workspace/WorkspaceRail.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useScreenTabLabels, useWorkspaceTabLabels } from '~/composables/ui-chrome/useTabLabels'

const pickerStub = {
  props: ['stickers', 'side', 'align', 'open'],
  emits: ['select', 'update:open'],
  template: `<div :data-stickers="String(stickers)">
    <slot />
    <button type="button" class="test-pick-emoji" @click="$emit('select', '📈', 'emoji')">📈</button>
  </div>`
}

function mount(): Promise<VueWrapper> {
  return mountSuspended(WorkspaceRail, {
    global: { stubs: { AccountMessagesEmojiPicker: pickerStub } }
  }) as Promise<VueWrapper>
}

async function openEditor(wrapper: VueWrapper) {
  const square = wrapper.find('button.chrome-tab-rail')
  expect(square.exists()).toBe(true)
  await square.trigger('dblclick')
  await nextTick()

  return vi.waitFor(() => {
    const input = document.body.querySelector(
      'input[aria-label="Icon letter"]'
    ) as HTMLInputElement | null
    if (!input) throw new Error('letter box not open')
    return input
  })
}

describe('WorkspaceRail letter box', () => {
  it('offers the chat emoji picker inside the letter box and saves the pick', async () => {
    const { workspaces, activeWorkspaceId } = useDashboards()
    const wrapper = await mount()
    const iconInput = await openEditor(wrapper)

    const trigger = document.body.querySelector(
      'button[aria-label="Pick emoji"]'
    )
    expect(trigger).not.toBeNull()

    const pick = document.body.querySelector('.test-pick-emoji') as HTMLButtonElement | null
    expect(pick).not.toBeNull()
    pick!.click()
    await nextTick()

    expect(iconInput.value).toBe('📈')

    const save = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === 'Save'
    )
    expect(save).toBeTruthy()
    save!.click()
    await nextTick()

    const ws = workspaces.value.find((w) => w.id === activeWorkspaceId.value)
    expect(ws?.icon).toBe('📈')
  })

  it('wears a picked connection logo, and hands the letter box back when cleared', async () => {
    const token = 'logo:binance/binance-icon.png'
    const logoStub = {
      props: ['stickers', 'logos', 'side', 'align', 'open'],
      emits: ['select', 'update:open'],
      template: `<div :data-logos="String(logos)">
        <slot />
        <button type="button" class="test-pick-logo" @click="$emit('select', '${token}', 'logo')">B</button>
      </div>`
    }
    // Rails from earlier tests are still mounted and re-render with this mount's
    // stub, so every lookup takes the newest match — the one just appended.
    const newest = <T extends Element>(sel: string): T => {
      const all = document.body.querySelectorAll<T>(sel)
      const el = all[all.length - 1]
      if (!el) throw new Error(`${sel} missing`)
      return el
    }
    const { workspaces, activeWorkspaceId, updateWorkspace } = useDashboards()
    const wrapper = await mountSuspended(WorkspaceRail, {
      global: { stubs: { AccountMessagesEmojiPicker: logoStub } }
    }) as VueWrapper

    await wrapper.find('button.chrome-tab-rail').trigger('dblclick')
    await nextTick()
    const pick = await vi.waitFor(() => newest<HTMLButtonElement>('.test-pick-logo'))
    // An icon surface stores the token; only a composer sends the picture.
    expect(pick.parentElement?.getAttribute('data-logos')).toBe('icon')

    pick.click()
    await nextTick()

    // The token is not something you can sensibly type over, so the logo takes
    // the letter field's place.
    const box = pick.parentElement!.parentElement!
    // (The upload key's hidden file input stays; only the letter field gives way.)
    expect(box.querySelector('input:not([type="file"])')).toBeNull()
    expect(box.querySelector('button[aria-label="Remove the logo"] img')).toBeTruthy()

    box.parentElement!.querySelector<HTMLButtonElement>('button[aria-label="Save"]')!.click()
    await nextTick()

    const ws = workspaces.value.find((w) => w.id === activeWorkspaceId.value)
    expect(ws?.icon).toBe(token)
    await vi.waitFor(() => {
      expect(wrapper.find('button.chrome-tab-rail img').exists()).toBe(true)
    })
    expect(wrapper.text()).not.toContain('logo:')

    // Clearing gives the letter back — and drops the override, so the square
    // follows the workspace name again rather than freezing its first letter.
    await wrapper.find('button.chrome-tab-rail').trigger('dblclick')
    await nextTick()
    const clear = await vi.waitFor(() => newest<HTMLButtonElement>('button[aria-label="Remove the logo"]'))
    // The click takes the button itself out of the DOM, so hold its box first.
    const cleared = clear.parentElement!
    clear.click()
    await nextTick()
    expect(cleared.querySelector('input[aria-label="Icon letter"]')).not.toBeNull()

    cleared.parentElement!
      .querySelector<HTMLButtonElement>('button[aria-label="Save"]')!.click()
    await nextTick()
    expect(workspaces.value.find((w) => w.id === activeWorkspaceId.value)?.icon).toBeUndefined()

    updateWorkspace(ws!.id, { icon: undefined })
  })

  it('hides stickers — a rail icon is one glyph, not chat art', async () => {
    const wrapper = await mount()
    await openEditor(wrapper)

    expect(document.body.querySelector('[data-stickers="false"]')).not.toBeNull()
  })
})

// The same "Tab labels" flyout the screen tabs carry, over the rail's own pref:
// the squares can print the workspace name beside the letter, and the rail then
// widens to hold it. 'auto' (the default) is the narrow, letters-only rail.
describe('WorkspaceRail tab labels', () => {
  beforeEach(() => {
    useWorkspaceTabLabels().mode.value = 'auto'
    useWorkspaceTabLabels().trim.value = 'off'
  })

  // Menus teleport to <body>, and every rail still mounted from an earlier test
  // answers the same shared open key — so scope to the newest backdrop.
  function menuButton(label: string) {
    const menus = document.body.querySelectorAll('div.fixed.inset-0.z-\\[100\\]')
    const menu = menus[menus.length - 1]
    return Array.from(menu?.querySelectorAll('button') ?? []).find(
      (b) => b.textContent?.trim() === label
    )
  }

  async function openLabelsFlyout(wrapper: VueWrapper) {
    await wrapper.find('button.chrome-tab-rail').trigger('contextmenu')
    menuButton('Tab labels')!.click()
    await nextTick()
  }

  it('leaves the rail at letters only until a name mode is picked', async () => {
    const wrapper = await mount()
    expect(wrapper.find('.chrome-tab-rail__name').exists()).toBe(false)

    await openLabelsFlyout(wrapper)
    menuButton('Icon and name')!.click()
    await nextTick()
    await nextTick()

    expect(useWorkspaceTabLabels().mode.value).toBe('names')
    const square = wrapper.find('button.chrome-tab-rail')
    expect(square.find('.chrome-tab-rail__letter').exists()).toBe(true)
    expect(square.find('.chrome-tab-rail__name').text()).toBe('Workspace 1')
  })

  // The rail's 'auto' IS the letters-only rail, so a trim there would have
  // nothing to cut — the rows say so rather than doing nothing when clicked.
  it('offers the trims only once a name is drawn', async () => {
    const wrapper = await mount()
    await openLabelsFlyout(wrapper)
    expect(menuButton('Trim to 4 letters')!.disabled).toBe(true)

    menuButton('Icon and name')!.click()
    await nextTick()
    await nextTick()

    expect(menuButton('Trim to 4 letters')!.disabled).toBe(false)
  })

  it('drops the letter in the name-only mode', async () => {
    const wrapper = await mount()
    await openLabelsFlyout(wrapper)
    menuButton('Name only')!.click()
    await nextTick()
    await nextTick()

    expect(useWorkspaceTabLabels().mode.value).toBe('titles')
    const square = wrapper.find('button.chrome-tab-rail')
    expect(square.find('.chrome-tab-rail__letter').exists()).toBe(false)
    expect(square.find('.chrome-tab-rail__name').exists()).toBe(true)
  })

  it('cuts a drawn name to the chosen length, and the square still answers with the whole one', async () => {
    const { workspaces, updateWorkspace } = useDashboards()
    const target = workspaces.value[0]!
    const original = target.name
    updateWorkspace(target.id, { name: 'Quarterly revenue' })
    useWorkspaceTabLabels().mode.value = 'names'

    const wrapper = await mount()
    const name = () => wrapper.find('button.chrome-tab-rail .chrome-tab-rail__name')
    expect(name().text()).toBe('Quarterly revenue')

    await openLabelsFlyout(wrapper)
    menuButton('Trim to 4 letters')!.click()
    await nextTick()
    await nextTick()

    expect(useWorkspaceTabLabels().trim.value).toBe('4')
    expect(name().text()).toBe('Quar…')
    // The cut is cosmetic: the workspace keeps its name, and the square still
    // announces it in full.
    expect(workspaces.value.find(w => w.id === target.id)?.name).toBe('Quarterly revenue')
    expect(wrapper.find('button.chrome-tab-rail').attributes('aria-label')).toBe('Quarterly revenue')

    updateWorkspace(target.id, { name: original })
  })

  // Its own pref, not the screen strip's — the two live under opposite
  // constraints, and one right-click should not reshape the other row.
  it('keeps the screen tabs out of it', async () => {
    useScreenTabLabels().mode.value = 'auto'

    const wrapper = await mount()
    await openLabelsFlyout(wrapper)
    menuButton('Icon only')!.click()
    await nextTick()

    expect(useWorkspaceTabLabels().mode.value).toBe('icons')
    expect(useScreenTabLabels().mode.value).toBe('auto')
  })

  // Double-click to rename lands on the name with all of it selected, so typing
  // replaces it — not on the letter box, and not as a bare caret after the text.
  it('opens the rename popover with the whole name selected', async () => {
    const wrapper = await mount()
    const name = wrapper.find('button.chrome-tab-rail').attributes('aria-label')!
    await openEditor(wrapper)

    await vi.waitFor(() => {
      // The newest match: popovers earlier tests left open stay in <body>.
      const all = document.body.querySelectorAll<HTMLInputElement>('input[placeholder="Workspace name"]')
      const input = all[all.length - 1]
      if (!input) throw new Error('rename input not open')
      expect(document.activeElement).toBe(input)
      expect(input.value).toBe(name)
      expect(input.selectionStart).toBe(0)
      expect(input.selectionEnd).toBe(name.length)
    })
    wrapper.unmount()
  })
})

// Themes → Layout → Header tabs: workspaces moves the screens into the rail.
describe('WorkspaceRail carrying the screens', () => {
  it('lists the active workspace\'s screens and switches screen on click', async () => {
    const { dashboards, activeId } = useDashboards()
    const wrapper = await mountSuspended(WorkspaceRail, { props: { kind: 'screen' } }) as VueWrapper

    const squares = wrapper.findAll('button.chrome-tab-rail')
    expect(squares.map((s) => s.attributes('aria-label'))).toEqual(dashboards.value.map((d) => d.name))
    expect(wrapper.find('button[aria-label="Add screen"]').exists()).toBe(true)

    const target = dashboards.value.findIndex((d) => d.id !== activeId.value)
    await squares[target]!.trigger('click')
    expect(activeId.value).toBe(dashboards.value[target]!.id)
  })
})
