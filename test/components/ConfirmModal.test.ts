import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import ConfirmModal from '~/components/ui/ConfirmModal.vue'

// @nuxt/ui's UModal teleports its panel (title/description/footer) to
// document.body, so we assert against the body and drive the footer buttons
// by querying the teleported DOM rather than the component wrapper.

/** Find a teleported button in the document body by its visible text. */
function findButtonByText(text: string): HTMLButtonElement | undefined {
  const buttons = Array.from(document.body.querySelectorAll('button'))
  return buttons.find((b) => b.textContent?.trim().includes(text)) as
    | HTMLButtonElement
    | undefined
}

describe('ConfirmModal', () => {
  // Clean teleported content between tests so leftover panels don't leak.
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('renders title and description when open', async () => {
    await mountSuspended(ConfirmModal, {
      props: {
        open: true,
        title: 'Close screen?',
        description: 'This permanently deletes everything.'
      }
    })
    expect(document.body.textContent).toContain('Close screen?')
    expect(document.body.textContent).toContain('This permanently deletes everything.')
  })

  it('uses default labels (Cancel / Confirm)', async () => {
    await mountSuspended(ConfirmModal, { props: { open: true, title: 'X' } })
    expect(findButtonByText('Cancel')).toBeTruthy()
    expect(findButtonByText('Confirm')).toBeTruthy()
  })

  it('honours custom confirm/cancel labels', async () => {
    await mountSuspended(ConfirmModal, {
      props: {
        open: true,
        title: 'X',
        confirmLabel: 'Close screen',
        cancelLabel: 'Keep it'
      }
    })
    expect(findButtonByText('Close screen')).toBeTruthy()
    expect(findButtonByText('Keep it')).toBeTruthy()
  })

  it('clicking confirm emits "confirm" and "update:open" false', async () => {
    const wrapper = await mountSuspended(ConfirmModal, {
      props: { open: true, title: 'X', confirmLabel: 'Delete' }
    })
    const confirmBtn = findButtonByText('Delete')
    expect(confirmBtn).toBeTruthy()
    confirmBtn!.click()
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('confirm')).toHaveLength(1)
    const updates = wrapper.emitted('update:open')
    expect(updates).toBeTruthy()
    // The last update:open emitted must be `false` (modal closing).
    expect(updates!.at(-1)).toEqual([false])
  })

  it('clicking cancel emits "update:open" false but not "confirm"', async () => {
    const wrapper = await mountSuspended(ConfirmModal, {
      props: { open: true, title: 'X', cancelLabel: 'Cancel' }
    })
    const cancelBtn = findButtonByText('Cancel')
    expect(cancelBtn).toBeTruthy()
    cancelBtn!.click()
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('confirm')).toBeFalsy()
    const updates = wrapper.emitted('update:open')
    expect(updates).toBeTruthy()
    expect(updates!.at(-1)).toEqual([false])
  })

  it('mounts without throwing when open', async () => {
    await expect(
      mountSuspended(ConfirmModal, { props: { open: true, title: 'X' } })
    ).resolves.toBeTruthy()
  })
})
