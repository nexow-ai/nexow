// The Monitor panel shell: its two tabs and when each body may exist. Overview (the live
// sampler) and Backends (the widget-backend fleet, Mission Control's heir) are both
// v-if'd on the open flag AND the tab, and Backends is signed-in only — signed out, the
// tab strip is hidden and the panel is the Overview, without forgetting a
// `?monitor=backends` that arrived before the session did.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockComponent, mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { DOMWrapper } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const auth = vi.hoisted(() => ({
  user: { value: null as { sub: string } | null },
  session: { value: null as { access_token: string } | null }
}))
mockNuxtImport('useSupabaseUser', () => () => auth.user)
mockNuxtImport('useSupabaseSession', () => () => auth.session)

mockComponent('MonitorBody', { template: '<div class="overview-stub" />' })
mockComponent('MonitorBackendsTab', { template: '<div class="backends-stub" />' })

import MonitorPanel from '~/components/monitor/MonitorPanel.vue'
import { MONITOR_TABS, useMonitorPanel } from '~/composables/ui-chrome/useMonitorPanel'

const EN = JSON.parse(readFileSync(join(process.cwd(), 'i18n/locales/en/monitor.json'), 'utf8')).monitor.tabs as Record<string, string>

/** A tab button by its label — skipping SegmentedControl's aria-hidden mirror row. */
function tab(w: { findAll: (selector: string) => DOMWrapper<Element>[] }, label: string) {
  return w.findAll('button')
    .filter((b) => !b.element.closest('[aria-hidden="true"]'))
    .find((b) => (b.attributes('aria-label') ?? b.text()).trim() === label)
}

beforeEach(() => {
  auth.user.value = null
  auth.session.value = null
  useMonitorPanel().monitorOpen.value = true
  useMonitorPanel().monitorTab.value = 'overview'
})

describe('MonitorPanel tabs', () => {
  it('has exactly two tabs: Overview and Backends', () => {
    expect([...MONITOR_TABS]).toEqual(['overview', 'backends'])
  })

  it('signed in: shows both tabs and switches the body', async () => {
    auth.user.value = { sub: 'me' }
    const w = await mountSuspended(MonitorPanel)
    expect(tab(w, EN.overview!)).toBeTruthy()
    const backends = tab(w, EN.backends!)
    expect(backends).toBeTruthy()
    expect(w.find('.overview-stub').exists()).toBe(true)
    expect(w.find('.backends-stub').exists()).toBe(false)

    await backends!.trigger('click')
    expect(useMonitorPanel().monitorTab.value).toBe('backends')
    expect(w.find('.backends-stub').exists()).toBe(true)
    expect(w.find('.overview-stub').exists()).toBe(false)

    await tab(w, EN.overview!)!.trigger('click')
    expect(useMonitorPanel().monitorTab.value).toBe('overview')
    expect(w.find('.overview-stub').exists()).toBe(true)
  })

  it('signed out: no tab strip, and a remembered Backends choice shows the Overview', async () => {
    useMonitorPanel().monitorTab.value = 'backends'
    const w = await mountSuspended(MonitorPanel)
    expect(tab(w, EN.backends!)).toBeUndefined()
    expect(w.find('.overview-stub').exists()).toBe(true)
    expect(w.find('.backends-stub').exists()).toBe(false)
    // The choice is kept for when the session lands.
    expect(useMonitorPanel().monitorTab.value).toBe('backends')
  })

  it('a session (before its claims) is enough to open Backends', async () => {
    auth.session.value = { access_token: 't' }
    useMonitorPanel().monitorTab.value = 'backends'
    const w = await mountSuspended(MonitorPanel)
    expect(w.find('.backends-stub').exists()).toBe(true)
  })

  it('mounts no body while the panel is closed', async () => {
    auth.user.value = { sub: 'me' }
    useMonitorPanel().monitorOpen.value = false
    useMonitorPanel().monitorTab.value = 'backends'
    const w = await mountSuspended(MonitorPanel)
    expect(w.find('.overview-stub').exists()).toBe(false)
    expect(w.find('.backends-stub').exists()).toBe(false)
  })
})
