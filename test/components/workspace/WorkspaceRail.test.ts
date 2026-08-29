// WorkspaceRail rename popover: the letter box is a 1–2 char icon AND the same
// emoji catalogue the DM chat uses. The picker component is already covered;
// this file only checks the wiring — the trigger lives in the letter box, a
// pick writes the draft icon, and Save persists it on the workspace.

import { describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import WorkspaceRail from '~/components/workspace/WorkspaceRail.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'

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

  it('hides stickers — a rail icon is one glyph, not chat art', async () => {
    const wrapper = await mount()
    await openEditor(wrapper)

    expect(document.body.querySelector('[data-stickers="false"]')).not.toBeNull()
  })
})
