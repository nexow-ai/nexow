// The "Insert web page" dialog — the one place a person ASKS for a web element, and
// so the one place the paywall has to be a sentence rather than a refusal.
//
// What this protects:
//
//   * A FREE ACCOUNT STILL GETS THE DIALOG. Hiding it would make the feature
//     undiscoverable; showing a URL field that then fails would be worse. It shows
//     what the feature is, what it costs, and a button that goes there.
//   * A BARE HOST WORKS. "example.com" is what people type; https is what the embed
//     gate requires. Filling it in is the difference between a feature that works and
//     one that argues about prefixes.
//   * A LOCKED SCREEN SAYS SO IN THE DIALOG rather than closing as if it had worked.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import InsertWebModal from '~/components/ui/InsertWebModal.vue'
import { useInsertWebModal } from '~/composables/ui-chrome/useInsertWebModal'
import { setPremiumTier } from '~/billing/entitlements'

const dash = vi.hoisted(() => ({ addWebWidget: vi.fn(async (_input: unknown, _id?: string) => 'w-1' as string | null) }))
const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))

vi.mock('~/composables/widgets/useDashboards', () => ({
  useDashboards: () => dash
}))

vi.mock('~/composables/ui-chrome/useAccount', () => ({
  useAccount: () => account
}))

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null

async function openDialog() {
  const { show } = useInsertWebModal()
  show({ dashboardId: 'd1' })
  wrapper = await mountSuspended(InsertWebModal)
  return wrapper
}

/** UModal teleports its content, so search the document rather than the wrapper. */
function body(): string {
  return document.body.textContent ?? ''
}

function buttonNamed(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === label
  ) as HTMLButtonElement | undefined
}

describe('InsertWebModal', () => {
  beforeEach(() => {
    dash.addWebWidget.mockClear()
    dash.addWebWidget.mockResolvedValue('w-1')
    account.openAccountTab.mockClear()
    setPremiumTier('supporter')
  })

  // The dialog teleports its content to <body>, and the assertions search there —
  // so each test has to take its own content away again, or the next one reads the
  // last one's DOM. Close first so Vue removes the teleport itself; clearing the
  // body by hand instead would pull the nodes out from under the unmount.
  afterEach(async () => {
    useInsertWebModal().close()
    await nextTick()
    wrapper?.unmount()
    wrapper = null
  })

  it('adds the widget, filling in https for a bare host', async () => {
    await openDialog()
    const input = document.body.querySelector('input') as HTMLInputElement
    expect(input).toBeTruthy()
    input.value = 'example.com'
    input.dispatchEvent(new Event('input'))

    buttonNamed('Add')!.click()
    await vi.waitFor(() => expect(dash.addWebWidget).toHaveBeenCalled())
    expect(dash.addWebWidget).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com' }),
      'd1'
    )
    await vi.waitFor(() => expect(useInsertWebModal().open.value).toBe(false))
  })

  it('says which screen refused it instead of closing on a null answer', async () => {
    dash.addWebWidget.mockResolvedValue(null)
    await openDialog()
    const input = document.body.querySelector('input') as HTMLInputElement
    input.value = 'https://example.com/'
    input.dispatchEvent(new Event('input'))

    buttonNamed('Add')!.click()
    await vi.waitFor(() => expect(body()).toContain('This screen is locked'))
    expect(useInsertWebModal().open.value).toBe(true)
  })

  it('shows a free account the plan instead of a field it cannot use', async () => {
    setPremiumTier('free')
    await openDialog()

    expect(body()).toContain('Supporter')
    expect(document.body.querySelector('input')).toBeNull()
    const plans = buttonNamed('See plans')
    expect(plans).toBeTruthy()

    // A lock that leads somewhere: the button opens the plans page.
    plans!.click()
    await vi.waitFor(() => expect(account.openAccountTab).toHaveBeenCalledWith('plans'))
    expect(dash.addWebWidget).not.toHaveBeenCalled()
  })
})
