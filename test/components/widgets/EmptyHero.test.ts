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
import type { VueWrapper } from '@vue/test-utils'
import EmptyHero from '~/components/widgets/EmptyHero.vue'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetDraft } from '~/composables/widgets/useWidgetDraft'
import { getWidgetRecord } from '~/widgets/db'
import { setPremiumTier } from '~/billing/premiumTier'
import { openEmbedFormFor } from '~/utils/dashboard/embedWidget'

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

function typeUrl(wrapper: VueWrapper, value: string) {
  const input = wrapper.find('input[type="url"]')
  ;(input.element as HTMLInputElement).value = value
  input.trigger('input')
}

function clickButton(wrapper: VueWrapper, label: string) {
  const btn = wrapper.findAll('button').find((b) => b.text().trim() === label)
  if (!btn) throw new Error(`no "${label}" button`)
  return btn.trigger('click')
}

let wrapper: VueWrapper | null = null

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

  it('takes a widget with a conversation but no build back to its chat', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId, resume: true } })
    expect(wrapper.find('[data-testid="empty-hero-cta"]').text()).toBe('Back to the conversation')
    await wrapper.find('[data-testid="empty-hero-cta"]').trigger('click')
    expect(wrapper.emitted('create-prompt')).toHaveLength(1)
  })

  it('opens straight on the URL form for a widget the add palette\'s Website chip made', async () => {
    const widgetId = makeEmptyWidget()
    openEmbedFormFor.add(widgetId)
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })
    expect(wrapper.find('input[type="url"]').exists()).toBe(true)
    // Once: the next mount of the same widget is the ordinary tile grid.
    expect(openEmbedFormFor.has(widgetId)).toBe(false)
  })

  it('lists past web sessions: Locate one still on a canvas, Reopen a closed one into this widget', async () => {
    const openId = makeEmptyWidget()
    const widgetId = makeEmptyWidget()
    const calls: Array<Record<string, unknown>> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      if (url === '/api/embeds/web/sessions') calls.push(body)
      const answer = body.op === 'list'
        ? { sessions: [
            { widgetId: openId, startUrl: 'https://open.example.com/', lastUrl: null, title: 'Still open', updatedAt: new Date().toISOString() },
            { widgetId: 'closed-1', startUrl: 'https://mail.example.com/', lastUrl: 'https://mail.example.com/inbox', title: 'Inbox', updatedAt: new Date().toISOString() }
          ] }
        : body.op === 'reopen' ? { moved: true } : {}
      return { ok: true, status: 200, statusText: 'OK', json: async () => answer }
    }))
    try {
      openEmbedFormFor.add(widgetId)
      wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })
      for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 20))

      const rows = wrapper.findAll('[data-testid="web-history"] li')
      expect(rows.map((r) => r.find('button').text())).toEqual(['Locate', 'Reopen'])

      await rows[1]!.find('button').trigger('click')
      for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 20))
      // The closed widget's browser (its sign-ins) moves to THIS widget before it opens…
      expect(calls).toContainEqual({ op: 'reopen', from: 'closed-1', to: widgetId })
      // …and this widget becomes that site, resuming server-side at the last page.
      const rec = await getWidgetRecord(widgetId)
      expect(rec?.versions.at(-1)?.code).toContain('https://mail.example.com/')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('offers Spreadsheet and Document (no chat prompt), and enables Phone and Insert PC', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    expect(wrapper.text()).toContain('Add media')
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'Use an existing widget')).toBe(false)
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'App')).toBe(false)
    expect(wrapper.find('input[type="file"]').attributes('accept')).toContain('application/pdf')
    expect(wrapper.find('input[type="file"]').attributes('accept')).toContain('.mp3')

    // Both open their editor on a blank file instead of drafting a chat prompt.
    const labels = wrapper.findAll('button').map((b) => b.text().trim())
    expect(labels).toContain('Spreadsheet')
    expect(labels).toContain('Document')
    expect(useWidgetDraft(() => widgetId).draft.value).toBe('')

    const phone = wrapper.findAll('button').find((b) => b.text().includes('Add a phone'))
    const pc = wrapper.findAll('button').find((b) => b.text().includes('Insert PC'))
    expect(phone?.attributes('disabled')).toBeUndefined()
    expect(pc?.attributes('disabled')).toBeUndefined()
    await phone?.trigger('click')
    expect(wrapper.emitted('create-prompt')).toBeUndefined()
  })

  it('keeps the blank widget quiet — no rolled ambient chart behind the tiles', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })
    expect(wrapper.text()).toContain('Build anything you imagine!')
    expect(wrapper.findComponent({ name: 'AmbientChartScene' }).exists()).toBe(false)
    expect(wrapper.find('.ambient-scene').exists()).toBe(false)
  })

  it('fills in https for a bare host and applies the widget', async () => {
    const widgetId = makeEmptyWidget()
    wrapper = await mountSuspended(EmptyHero, { props: { widgetId } })

    await clickButton(wrapper, 'Insert website')
    typeUrl(wrapper, 'example.com')
    await clickButton(wrapper, 'Add website')

    // confirmEmbedForm's own work (applyStarterCode → IndexedDB) runs past the
    // click handler's microtask, so the record shows up after the DOM update.
    const record = await vi.waitFor(async () => {
      const r = await getWidgetRecord(widgetId)
      if (!r?.versions.length) throw new Error('not written yet')
      return r
    })
    const active = record.versions.find((v) => v.id === record.activeVersionId)
    // The bare host, promoted to https and then run through `new URL()` by the
    // embed gate — hence the trailing slash, same normalisation the removed
    // dialog's own test asserted on.
    expect(active?.code).toContain('"https://example.com/"')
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
    expect(wrapper.text()).toContain('Lite')

    await clickButton(wrapper, 'See plans')
    expect(account.openAccountTab).toHaveBeenCalledWith('plans')
    expect(await getWidgetRecord(widgetId)).toBeFalsy()
  })
})
