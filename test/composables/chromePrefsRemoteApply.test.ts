// The other half of chromeSettings.e2e.test.ts.
//
// That suite proves a preference REACHES the second device. This one proves it takes
// effect there without a reload — the third leg of live sync, and the one that fails
// silently: the doc lands, the localStorage mirror is rewritten, and the in-memory
// singleton that actually renders keeps the old value because nobody re-read it.
//
// Nothing is stubbed on the apply side. The applier under test is the REAL one the
// boot plugin registers (app/plugins/supabase-auth.client.ts), reached the real way —
// applyRemoteRows() with rows shaped exactly as a delta pull delivers them — and the
// assertions read the live composables the chrome renders from.

import { describe, it, expect, beforeEach } from 'vitest'
import type { DocRow } from '~/sync/docTypes'
import { applyRemoteRows } from '~/sync/replicator'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { useDock, useDockVisibility } from '~/composables/ui-chrome/useDock'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'
import { useWorkspaceRail } from '~/composables/ui-chrome/useWorkspaceRail'
import { useToolbarPosition } from '~/composables/ui-chrome/useToolbarPosition'
import { isSettingsDocKey } from '~/sync/docTypes'

let clock = 0

/** A settings row as the delta pull hands it over: `{ v: <the localStorage string> }`,
 *  written by another device (foreign origin — our own would only bump the watermark). */
function settingsRow(key: string, value: string): DocRow {
  clock += 1
  return {
    collection: 'settings',
    docId: key,
    data: { v: value },
    deleted: false,
    origin: 'peer-dev:1',
    updatedAt: new Date(Date.parse('2026-07-29T00:00:00.000Z') + clock * 1000).toISOString()
  }
}

beforeEach(() => {
  __resetDocCache()
  __resetOutbox()
  localStorage.clear()
  // Seed the singletons with known non-default values so a passing assertion can only
  // mean "the remote apply moved it", never "it happened to already be that".
  useState('nexow-dock-size').value = 'sm'
  useState('nexow-dock-items').value = {}
  useState('nexow-dock-pos').value = 1
  useState('nexow-dock-autohide').value = true
  useState('nexow-dock-visible').value = true
  useState('nexow-panels-switcher').value = true
  useState('nexow-panels-overlay').value = false
  useState('nexow-panels-resizable').value = true
  useState('nexow-panels-same-size').value = false
  useState('nexow-workspace-rail-autohide').value = false
  useState('nexow-toolbar-edge').value = 'right'
  useState('nexow-toolbar-pos').value = 0.5
})

describe('a peer\'s chrome preference takes effect live', () => {
  it('rewrites the dock from one batch of remote docs', () => {
    const dock = useDock()
    const { dockVisible } = useDockVisibility()

    applyRemoteRows([
      settingsRow('nexow-dock-size', 'xl'),
      settingsRow('nexow-dock-autohide', 'false'),
      settingsRow('nexow-dock-visible', 'false'),
      settingsRow('nexow-dock-pos', '0.25'),
      settingsRow('nexow-dock-items', JSON.stringify({ library: true, messages: false }))
    ])

    expect(dock.size.value).toBe('xl')
    expect(dock.autoHide.value).toBe(false)
    expect(dockVisible.value).toBe(false)
    expect(dock.pos.value).toBeCloseTo(0.25)
    // Per-item overrides: an explicit true for an opt-in item, false for a default one.
    expect(dock.isItemVisible('library')).toBe(true)
    expect(dock.isItemVisible('messages')).toBe(false)
  })

  it('applies panel behaviour and the rail auto-hide (Settings → General)', () => {
    const panels = usePanelBehavior()
    const rail = useWorkspaceRail()

    applyRemoteRows([
      settingsRow('nexow-panels-switcher', 'false'),
      settingsRow('nexow-panels-overlay', 'true'),
      settingsRow('nexow-panels-resizable', 'false'),
      settingsRow('nexow-panels-same-size', 'true'),
      settingsRow('nexow-workspace-rail-autohide', 'true')
    ])

    expect(panels.panelSwitcher.value).toBe(false)
    expect(panels.panelOverlay.value).toBe(true)
    expect(panels.panelResizable.value).toBe(false)
    expect(panels.panelSameSize.value).toBe(true)
    expect(rail.railAutoHide.value).toBe(true)
  })

  it('leaves the toolbar tray position alone — it is device-local geometry', () => {
    const tray = useToolbarPosition()
    // Seed a device-local spot a peer must not yank.
    tray.edge.value = 'right'
    tray.pos.value = 0.5
    localStorage.setItem('nexow-toolbar-pos', JSON.stringify({ edge: 'right', pos: 0.5 }))

    expect(isSettingsDocKey('nexow-toolbar-pos')).toBe(false)
    applyRemoteRows([settingsRow('nexow-toolbar-pos', JSON.stringify({ edge: 'bottom', pos: 0.2 }))])

    expect(tray.edge.value).toBe('right')
    expect(tray.pos.value).toBeCloseTo(0.5)
    expect(JSON.parse(localStorage.getItem('nexow-toolbar-pos') ?? '{}')).toEqual({
      edge: 'right',
      pos: 0.5
    })
  })

  it('leaves the dock alone when the batch carries no dock key', () => {
    const dock = useDock()
    applyRemoteRows([settingsRow('nexow-panels-overlay', 'true')])
    // The prefix test is what keeps one settings doc from reloading every subsystem.
    expect(dock.size.value).toBe('sm')
    expect(dock.pos.value).toBe(1)
  })

  it('a tombstoned preference falls back to its default rather than sticking', () => {
    const dock = useDock()
    applyRemoteRows([settingsRow('nexow-dock-size', 'xl')])
    expect(dock.size.value).toBe('xl')

    clock += 1
    applyRemoteRows([
      {
        collection: 'settings',
        docId: 'nexow-dock-size',
        data: null,
        deleted: true,
        origin: 'peer-dev:1',
        updatedAt: new Date(Date.parse('2026-07-29T00:00:00.000Z') + clock * 1000).toISOString()
      }
    ])
    expect(localStorage.getItem('nexow-dock-size')).toBeNull()
    expect(dock.size.value).toBe('sm')
  })
})
