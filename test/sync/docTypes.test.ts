// @vitest-environment node
// The durable settings-key inventory (ported from the retired domains.test.ts
// classifyLocalKey cases): which localStorage keys replicate as `settings` docs.
// This line is load-bearing in both directions — a genuine preference missing here
// stops following the account; window-scoped chrome added here would yank sibling
// windows around.
import { describe, it, expect } from 'vitest'
import { SETTINGS_DOC_KEYS, isSettingsDocKey } from '~/sync/docTypes'

describe('isSettingsDocKey', () => {
  it('replicates the durable user settings (incl. copilot prefs + default AI models)', () => {
    for (const k of [
      'nexow-locale',
      'nexow-appearance',
      'nexow-appearance-themes',
      'nexow-shortcut-overrides',
      'nexow-panels-hidden',
      'nexow-panel-button-labels',
      'nexow-toolbar-hidden',
      'nexow-toolbar-tray-visible',
      // Legacy pre-ring key only — drains old cloud docs. Live position
      // (nexow-toolbar-pos) is device-local; see the device-local case below.
      'nexow-toolbar-offset',
      'nexow-header-autohide',
      'nexow-resize-neighbors',
      'nexow-widget-chat-prefs',
      'nexow-ai-default-text',
      'nexow-ai-default-image',
      'nexow-ai-default-video',
      'nexow-copilot-prefs',
      'nexow-copilot-crt',
      'nexow-copilot-active',
      'nexow-copilot-tabs',
      'nexow-onboarding-seen',
      'nexow-onboarding-answers',
      'nexow-signup-bonus-seen',
      'nexow-tips-enabled',
      'nexow-url-sync',
      'nexow-ui-zoom'
    ]) {
      expect(isSettingsDocKey(k), k).toBe(true)
      expect(SETTINGS_DOC_KEYS.has(k), k).toBe(true)
    }
  })

  it('replicates the chrome a user CONFIGURES (dock, panel behaviour, rail auto-hide)', () => {
    // These are preferences, not window view state: windowScope.ts documents
    // "overlay/switcher/resizable behaviour" as staying in localStorage AND syncing,
    // and useDock calls its keys per-account. None of them were listed, so every one
    // stopped at the device it was set on.
    for (const k of [
      'nexow-panels-switcher',
      'nexow-panels-overlay',
      'nexow-panels-resizable',
      'nexow-panels-same-size',
      'nexow-workspace-rail-autohide',
      'nexow-dock-items',
      'nexow-dock-pos',
      'nexow-dock-size',
      'nexow-dock-autohide',
      'nexow-dock-visible'
    ]) {
      expect(isSettingsDocKey(k), k).toBe(true)
    }
    // …but the per-window half of each pair stays device-local.
    expect(isSettingsDocKey('nexow-panels-width')).toBe(false)
    expect(isSettingsDocKey('nexow-workspace-rail-open')).toBe(false)
    // Transient dock runtime state must never become a doc.
    for (const k of ['nexow-dock-collapsed', 'nexow-dock-dragging', 'nexow-dock-held', 'nexow-dock-width']) {
      expect(isSettingsDocKey(k), k).toBe(false)
    }
  })

  it('replicates per-theme records and per-venue browser-direct flags by prefix', () => {
    expect(isSettingsDocKey('nexow-appearance-theme-abc123')).toBe(true)
    expect(isSettingsDocKey('nexow:polygon-direct')).toBe(true)
    expect(isSettingsDocKey('nexow:trading-economics-direct')).toBe(true)
  })

  it('keeps window-scoped view state and ephemeral chrome device-local', () => {
    for (const k of [
      // window-scoped (the windowScope lesson)
      'nexow-account-open',
      'nexow-workspace-rail-open',
      'nexow-panels-width',
      'nexow-window-view',
      // toolbar tray edge — phone bottom vs desktop panel border
      'nexow-toolbar-pos',
      // ephemeral chrome / bookkeeping
      'nexow-splash',
      'nexow-library-dragging',
      'nexow-widget-selection',
      'nexow-inbox-seen',
      'nexow-undo-len',
      // device bookkeeping is excluded by prefix everywhere
      'nexow-sync-device',
      'nexow-sync-watermark',
      // layout rides the workspaces/screen collections, not settings docs
      'nexow-workspaces',
      'nexow:workspaces:v1'
    ]) {
      expect(isSettingsDocKey(k), k).toBe(false)
    }
  })

  it('does not misfile secret-bearing or connection keys as settings', () => {
    expect(isSettingsDocKey('nexow-connectors-selected')).toBe(false)
    expect(isSettingsDocKey('nexow-api-key')).toBe(false)
  })
})
