// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  classifyLocalKey,
  pickLocal,
  pickEphemeralLocal,
  domainHashes,
  widgetHashes
} from '~/sync/domains'
import type { BackupBundle } from '~/backup'

function bundle(over: Partial<BackupBundle> = {}): BackupBundle {
  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt: 0,
    includesSecrets: false,
    local: {},
    widgets: { widgets: [], logs: [], library: [], links: [], state: [], groups: [], usage: [] },
    connections: [],
    secrets: [],
    ...over
  } as BackupBundle
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const widget = (id: string, code = 'x'): any => ({ widgetId: id, name: id, versions: [{ code }] })

describe('classifyLocalKey', () => {
  it('classifies the layout tree', () => {
    expect(classifyLocalKey('nexow:workspaces:v1')).toBe('layout')
    expect(classifyLocalKey('nexow:dashboards:v2')).toBe('layout')
    expect(classifyLocalKey('nexow-workspaces')).toBe('layout')
  })
  it('classifies user settings (incl. prefixes + direct flags)', () => {
    for (const k of [
      'nexow-theme',
      'nexow-appearance',
      'nexow-appearance-themes',
      'nexow-settings',
      'nexow-locale',
      'nexow-shortcut-overrides',
      'nexow-toolbar-hidden',
      'nexow-toolbar-offset',
      'nexow-panels-width',
      'nexow-ai-model',
      'nexow-workspace-rail-open',
      'nexow:polygon-direct'
    ]) {
      expect(classifyLocalKey(k)).toBe('settings')
    }
  })
  it('treats everything else as ephemeral device chrome', () => {
    for (const k of [
      'nexow-account-open',
      'nexow-library-dragging',
      'nexow-widget-selection',
      'nexow-splash',
      'nexow-welcome-seen',
      'nexow-inbox-seen',
      'nexow-undo-len',
      'nexow:widgetsActive'
    ]) {
      expect(classifyLocalKey(k)).toBe('ephemeral')
    }
  })
})

describe('pickLocal / pickEphemeralLocal', () => {
  const local = {
    'nexow:workspaces:v1': 'L',
    'nexow-theme': 'dark',
    'nexow-account-open': '1'
  }
  it('splits the local map by domain', () => {
    expect(pickLocal(local, 'layout')).toEqual({ 'nexow:workspaces:v1': 'L' })
    expect(pickLocal(local, 'settings')).toEqual({ 'nexow-theme': 'dark' })
    expect(pickEphemeralLocal(local)).toEqual({ 'nexow-account-open': '1' })
  })
})

describe('domainHashes', () => {
  it('is stable for identical content', () => {
    expect(domainHashes(bundle({ widgets: { widgets: [widget('a')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } })))
      .toEqual(domainHashes(bundle({ widgets: { widgets: [widget('a')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } })))
  })

  it('a widget edit changes ONLY the widgets domain', () => {
    const a = domainHashes(bundle({ widgets: { widgets: [widget('a', 'v1')], logs: [], library: [], links: [], state: [], groups: [], usage: [] }, local: { 'nexow-theme': 'dark' } }))
    const b = domainHashes(bundle({ widgets: { widgets: [widget('a', 'v2')], logs: [], library: [], links: [], state: [], groups: [], usage: [] }, local: { 'nexow-theme': 'dark' } }))
    expect(b.widgets).not.toBe(a.widgets)
    expect(b.layout).toBe(a.layout)
    expect(b.settings).toBe(a.settings)
    expect(b.connections).toBe(a.connections)
  })

  it('a settings edit changes ONLY the settings domain', () => {
    const a = domainHashes(bundle({ local: { 'nexow-theme': 'dark', 'nexow:workspaces:v1': 'L' } }))
    const b = domainHashes(bundle({ local: { 'nexow-theme': 'light', 'nexow:workspaces:v1': 'L' } }))
    expect(b.settings).not.toBe(a.settings)
    expect(b.layout).toBe(a.layout)
  })

  it('an EPHEMERAL edit changes NOTHING (excluded from every domain)', () => {
    const a = domainHashes(bundle({ local: { 'nexow-account-open': '0' } }))
    const b = domainHashes(bundle({ local: { 'nexow-account-open': '1' } }))
    expect(b).toEqual(a)
  })

  it('widget telemetry churn (logs/usage/state) does NOT change the widgets domain', () => {
    const base = { widgets: [widget('a')], logs: [], library: [], links: [], state: [], groups: [], usage: [] }
    const churned = { widgets: [widget('a')], logs: [{ x: 1 }], state: [{ widgetId: 'a', state: { t: 1 } }], usage: [{ id: 'u' }], library: [], links: [], groups: [] }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(domainHashes(bundle({ widgets: churned as any })).widgets)
      .toBe(domainHashes(bundle({ widgets: base as any })).widgets)
  })
})

describe('widgetHashes', () => {
  it('keys by widgetId and reflects per-widget edits', () => {
    const h1 = widgetHashes(bundle({ widgets: { widgets: [widget('a', 'v1'), widget('b')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } }))
    const h2 = widgetHashes(bundle({ widgets: { widgets: [widget('a', 'v2'), widget('b')], logs: [], library: [], links: [], state: [], groups: [], usage: [] } }))
    expect(Object.keys(h1).sort()).toEqual(['a', 'b'])
    expect(h2.a).not.toBe(h1.a)
    expect(h2.b).toBe(h1.b)
  })
})
