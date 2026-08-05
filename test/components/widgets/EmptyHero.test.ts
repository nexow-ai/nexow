// @vitest-environment nuxt
//
// The empty-widget hero's "Insert website" tile — the only surviving way to put a
// live website on the canvas now that the toolbar/canvas-menu dialog is gone (see
// the removed InsertWebModal). Everything that dialog protected has to still hold
// here: a bare host works without typing https, only https actually gets embedded,
// and a free account sees what it costs instead of a field it can't use.
//
// Real useDashboards/useWebEmbedAccess throughout — only the account tab (which
// promptUpgrade opens) is mocked, same as the deleted dialog's own suite.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import EmptyHero from '~/components/widgets/EmptyHero.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { getWidgetRecord } from '~/widgets/db'
import { setPremiumTier } from '~/billing/entitlements'

const account = vi.hoisted(() => ({ openAccountTab: vi.fn() }))
vi.mock('~/composables/ui-chrome/useAccount', () => ({ useAccount: () => account }))

function activeScreen() {
  const d = useDashboards().activeDashboard.value
  if (!d) throw new Error('no active screen')
  return d
}

/** A fresh empty widget on the active screen — applyStarterCode's precondition. */
function makeEmptyWidget(): string {
  const { addWidget } = useDashboards()
  const d = activeScreen()
  const id = addWidget(d.id)
  if (!id) throw new Error('addWidget refused')
  return id
}

function typeUrl(wrapper: Awaited<ReturnType<typeof mountSuspended>>, value: string) {
  const input = wrapper.find('input[type="url"]')
  ;(input.element as HTMLInputElement).value = value
  input.trigger('input')
}

function clickButton(wrapper: Awaited<ReturnType<typeof mountSuspended>>, label: string) {
  const btn = wrapper.findAll('button').find((b) => b.text().trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn.trigger('click')
}

let wrapper: Awaited<ReturnType<typeof mountSuspended>> | null = null

describe('EmptyHero — Insert website', () => {
  beforeEach(() => {
    const { clearWidgets, setCanvasSize } = useDashboards()
    const d = activeScreen()
    d.locked = false
    clearWidgets(d.id)
    setCanvasSize(1200, 800)
    account.openAccountTab.mockClear()
    setPremiumTier('supporter')
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('fills in https for a bare host and applies the widget', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Insert website')
    typeUrl(wrapper, 'example.com')
    await clickButton(wrapper, 'Add website')

    const record = await getWidgetRecord(widgetId)
    expect(record).toBeTruthy()
    const active = record!.versions.find((v) => v.id === record!.activeVersionId)
    expect(active?.code).toContain('"https://example.com"')
  })

  it('rejects an explicit http:// URL instead of embedding a page that will fail at render', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Insert website')
    typeUrl(wrapper, 'http://example.com')
    await clickButton(wrapper, 'Add website')

    expect(wrapper.text()).toContain('Enter a valid website address')
    expect(await getWidgetRecord(widgetId)).toBeFalsy()
  })

  it('shows a free account the plan instead of a field it cannot use', async () => {
    setPremiumTier('free')
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Insert website')

    expect(wrapper.find('input[type="url"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Supporter')

    await clickButton(wrapper, 'See plans')
    expect(account.openAccountTab).toHaveBeenCalledWith('plans')
    expect(await getWidgetRecord(widgetId)).toBeFalsy()
  })
})
