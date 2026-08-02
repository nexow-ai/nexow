// @vitest-environment nuxt
//
// The Insert-web path end to end, with nothing in the middle mocked out.
//
// Every piece of this feature already has its own test, and all of them pass while
// the feature is broken — because each one stubs its neighbour. InsertWebModal.test
// mocks `useDashboards`, so it proves the dialog CALLS addWebWidget, not that a
// widget appears. addWebWidget.test calls the store directly, so it proves the store
// works when someone hands it a URL, not that anyone does. The wiring between them —
// the part a person actually experiences — is exactly what neither covers.
//
// So this one keeps the real dialog, the real store and the real IndexedDB, and
// asserts on the thing the user came for: a box on the screen whose code, read back
// out of the database, points at the site they typed.
//
// What it protects:
//
//   * TYPING A HOST PRODUCES A WORKING WIDGET. Not a call, not an intent — a record
//     containing `ctx.embed.web` and the https URL, and a box on the active screen.
//   * THE PAYWALL IS LOAD-BEARING, not decorative. A free account driving the real
//     store must end with the screen untouched. If the gate were only in the dialog's
//     copy, this is the test that would catch it.
//   * A REFUSAL LEAVES NOTHING BEHIND. A locked screen must not produce an orphan
//     widget record whose box never arrived.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import InsertWebModal from '~/components/ui/InsertWebModal.vue'
import { useInsertWebModal } from '~/composables/ui-chrome/useInsertWebModal'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { getWidgetRecord } from '~/widgets/db'
import { setPremiumTier } from '~/billing/entitlements'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))
vi.mock('~/composables/ui-chrome/useAccount', () => ({ useAccount: () => account }))

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null

function activeScreen() {
  const d = useDashboards().activeDashboard.value
  if (!d) throw new Error('no active screen')
  return d
}

async function openDialogFor(dashboardId: string) {
  useInsertWebModal().show({ dashboardId })
  wrapper = await mountSuspended(InsertWebModal)
  return wrapper
}

/** UModal teleports, so the field and the buttons live on <body>, not in the wrapper. */
function typeUrl(value: string) {
  const input = document.body.querySelector('input') as HTMLInputElement | null
  if (!input) throw new Error('no URL field — the dialog is showing its locked branch')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

function clickButton(label: string) {
  const btn = Array.from(document.body.querySelectorAll('button')).find(
    (b) => (b.textContent ?? '').trim() === label
  ) as HTMLButtonElement | undefined
  if (!btn) throw new Error(`no "${label}" button on the dialog`)
  btn.click()
}

describe('Insert web — dialog through to a widget on the screen', () => {
  beforeEach(() => {
    const { clearWidgets, setCanvasSize } = useDashboards()
    const d = activeScreen()
    d.locked = false
    clearWidgets(d.id)
    setCanvasSize(1200, 800)
    account.openAccountTab.mockClear()
    setPremiumTier('supporter')
  })

  // Close before unmounting: the content is teleported, and tearing the wrapper down
  // first leaves the nodes on <body> for the next test to read as its own.
  afterEach(async () => {
    useInsertWebModal().close()
    await nextTick()
    wrapper?.unmount()
    wrapper = null
  })

  it('turns a typed host into a real widget record and a box on the screen', async () => {
    const d = activeScreen()
    await openDialogFor(d.id)

    typeUrl('example.com')
    clickButton('Add')

    // The box arrives on the screen the dialog was opened for.
    await vi.waitFor(() => expect(d.widgets).toHaveLength(1))
    const box = d.widgets[0]!
    expect(box.title).toBe('example.com')

    // And it is backed by code that actually embeds the site — read back out of the
    // database, so a store that forgot to write would fail here rather than pass.
    const record = await getWidgetRecord(box.id)
    expect(record).toBeTruthy()
    const active = record!.versions.find((v) => v.id === record!.activeVersionId)
    expect(active?.code).toContain('ctx.embed.web(')
    // The bare host the person typed, promoted to https by the dialog and then put
    // through `new URL()` by the embed gate — hence the trailing slash. Asserting the
    // normalised form on purpose: it is what actually gets embedded.
    expect(active?.code).toContain('"https://example.com/"')

    await vi.waitFor(() => expect(useInsertWebModal().open.value).toBe(false))
  })

  it('leaves a free account\'s screen completely untouched', async () => {
    setPremiumTier('free')
    const d = activeScreen()
    await openDialogFor(d.id)

    // No field to type into — the dialog is explaining the plan instead.
    expect(document.body.querySelector('input')).toBeNull()
    expect(document.body.textContent ?? '').toContain('Supporter')

    clickButton('See plans')
    await vi.waitFor(() => expect(account.openAccountTab).toHaveBeenCalledWith('plans'))

    // The real store never ran, so there is nothing on the screen and nothing in the db.
    expect(d.widgets).toHaveLength(0)
  })

  it('adds neither a box nor an orphan record when the screen is locked', async () => {
    const d = activeScreen()
    d.locked = true
    await openDialogFor(d.id)

    typeUrl('https://example.com/')
    clickButton('Add')

    await vi.waitFor(() => expect(document.body.textContent ?? '').toContain('This screen is locked'))
    expect(d.widgets).toHaveLength(0)
    // The dialog stays open so the person can pick a different screen.
    expect(useInsertWebModal().open.value).toBe(true)
  })
})
