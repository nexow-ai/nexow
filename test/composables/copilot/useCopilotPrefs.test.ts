// The Copilot composer's persisted controls. What matters here is not the toggles
// themselves but the BLOB CONTRACT around them: the prefs are written to one
// localStorage key, re-read on boot, and re-read again on an account switch or when
// another device changes them (reloadCopilotPrefs). Every one of those paths runs
// through hydratePrefs, so a blob written by an older build (`toolsEnabled: false`)
// or by a hostile/garbled writer has to land as a usable object rather than as a
// half-applied one — that is the regression this file guards.
//
// The composable keeps a module-level `_initialized` latch (the localStorage read +
// the persisting watch happen exactly once), so each case re-imports the module with
// vi.resetModules and normalises the SHARED useState back to defaults through
// reloadCopilotPrefs before seeding storage.

import { describe, it, expect, vi } from 'vitest'
import { nextTick } from 'vue'
import type { CopilotPrefs } from '~/composables/copilot/useCopilotPrefs'

const STORAGE_KEY = 'nexow-copilot-prefs'

const DEFAULTS: CopilotPrefs = {
  connectorsEnabled: true,
  widgetsEnabled: true,
  webSearch: true,
  tradingEnabled: true,
  appEnabled: true,
  reasoningLevel: 'balanced',
  controlsOpen: false
}

/**
 * Re-import the composable with a fresh `_initialized` latch, after resetting the
 * shared useState to defaults and (optionally) seeding the saved blob.
 *
 * `saved` is written as a RAW string so a case can hand it malformed JSON — the
 * corrupt-blob path is one of the branches under test.
 */
async function freshPrefs(saved?: string) {
  vi.resetModules()
  localStorage.clear()
  const mod = await import('~/composables/copilot/useCopilotPrefs')
  // useState survives vi.resetModules (it lives on the Nuxt payload, not the module),
  // so wipe the previous case's value through the composable's own reset path.
  mod.reloadCopilotPrefs()
  // A watch from a previous import may still be attached to that shared state and
  // rewrite defaults into storage on the reload above — clear again before seeding.
  localStorage.clear()
  if (saved !== undefined) localStorage.setItem(STORAGE_KEY, saved)
  return { ...mod.useCopilotPrefs(), reload: mod.reloadCopilotPrefs }
}

function readSaved(): Partial<CopilotPrefs> {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<CopilotPrefs>
}

describe('useCopilotPrefs defaults and toggles', () => {
  it('opens with every tool group on, Balanced reasoning and the controls row collapsed', async () => {
    const { prefs } = await freshPrefs()
    expect(prefs.value).toEqual(DEFAULTS)
  })

  it('toggle flips exactly one group and leaves the rest alone', async () => {
    const { prefs, toggle } = await freshPrefs()

    toggle('tradingEnabled')
    expect(prefs.value.tradingEnabled).toBe(false)
    expect(prefs.value).toEqual({ ...DEFAULTS, tradingEnabled: false })

    toggle('tradingEnabled')
    expect(prefs.value.tradingEnabled).toBe(true)
  })

  it('toggles the connections and widgets groups independently', async () => {
    const { prefs, toggle } = await freshPrefs()
    toggle('connectorsEnabled')
    expect(prefs.value.connectorsEnabled).toBe(false)
    expect(prefs.value.widgetsEnabled).toBe(true)
    toggle('widgetsEnabled')
    expect(prefs.value.connectorsEnabled).toBe(false)
    expect(prefs.value.widgetsEnabled).toBe(false)
  })

  it('moves the reasoning dial without disturbing the tool groups', async () => {
    const { prefs, setReasoning, toggle } = await freshPrefs()
    toggle('webSearch')
    setReasoning('deep')
    expect(prefs.value.reasoningLevel).toBe('deep')
    expect(prefs.value.webSearch).toBe(false)
    setReasoning('fast')
    expect(prefs.value.reasoningLevel).toBe('fast')
  })

  it('toggleControlsOpen flips the composer config row', async () => {
    const { prefs, toggleControlsOpen } = await freshPrefs()
    toggleControlsOpen()
    expect(prefs.value.controlsOpen).toBe(true)
    toggleControlsOpen()
    expect(prefs.value.controlsOpen).toBe(false)
  })
})

describe('useCopilotPrefs persistence', () => {
  it('writes the whole blob back to localStorage after a change', async () => {
    const { toggle, setReasoning } = await freshPrefs()
    // A prior import's watch may already have flushed defaults; the contract
    // under test is that a change rewrites the WHOLE blob, not that storage
    // starts empty.
    toggle('webSearch')
    setReasoning('deep')
    await nextTick()

    expect(readSaved()).toEqual({ ...DEFAULTS, webSearch: false, reasoningLevel: 'deep' })
  })

  it('restores a saved blob on the next boot', async () => {
    const { prefs } = await freshPrefs(
      JSON.stringify({ ...DEFAULTS, tradingEnabled: false, reasoningLevel: 'fast', controlsOpen: true })
    )
    expect(prefs.value).toEqual({ ...DEFAULTS, tradingEnabled: false, reasoningLevel: 'fast', controlsOpen: true })
  })

  it('fills missing keys from the defaults instead of leaving them undefined', async () => {
    const { prefs } = await freshPrefs(JSON.stringify({ webSearch: false }))
    expect(prefs.value).toEqual({ ...DEFAULTS, webSearch: false })
  })

  it('keeps the defaults when the saved blob is corrupt', async () => {
    const { prefs } = await freshPrefs('{not json')
    expect(prefs.value).toEqual(DEFAULTS)
  })
})

// The migration that makes the split real: an older build persisted ONE
// `toolsEnabled` switch. Reading such a blob has to turn both of today's groups off,
// or a user who deliberately disabled tools comes back with them silently armed.
describe('useCopilotPrefs legacy toolsEnabled migration', () => {
  it('maps a legacy off switch onto both tool groups', async () => {
    const { prefs } = await freshPrefs(JSON.stringify({ toolsEnabled: false, webSearch: true }))
    expect(prefs.value.connectorsEnabled).toBe(false)
    expect(prefs.value.widgetsEnabled).toBe(false)
    // Unrelated switches are untouched by the migration.
    expect(prefs.value.webSearch).toBe(true)
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })

  it('leaves a legacy ON switch on the modern defaults', async () => {
    const { prefs } = await freshPrefs(JSON.stringify({ toolsEnabled: true }))
    expect(prefs.value.connectorsEnabled).toBe(true)
    expect(prefs.value.widgetsEnabled).toBe(true)
  })

  it('lets an explicit modern key win over the legacy switch', async () => {
    const { prefs } = await freshPrefs(
      JSON.stringify({ toolsEnabled: false, connectorsEnabled: true })
    )
    expect(prefs.value.connectorsEnabled).toBe(true)
    expect(prefs.value.widgetsEnabled).toBe(false)
  })

  it('falls back to Balanced on an unknown reasoning level', async () => {
    const { prefs } = await freshPrefs(JSON.stringify({ reasoningLevel: 'ludicrous' }))
    expect(prefs.value.reasoningLevel).toBe('balanced')
  })
})

// reloadCopilotPrefs is the account-switch / remote-settings path. It must upgrade a
// remote legacy blob exactly as a locally-saved one, and it must be able to RESET —
// a signed-out wipe leaves no blob and the next account must not inherit the last
// one's tool scope.
describe('reloadCopilotPrefs', () => {
  it('re-reads a blob another device wrote, migrating it on arrival', async () => {
    const { prefs, reload } = await freshPrefs()
    expect(prefs.value.connectorsEnabled).toBe(true)

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ toolsEnabled: false, reasoningLevel: 'deep' }))
    reload()

    expect(prefs.value.connectorsEnabled).toBe(false)
    expect(prefs.value.widgetsEnabled).toBe(false)
    expect(prefs.value.reasoningLevel).toBe('deep')
  })

  it('returns to the defaults when the blob is gone (logout wipe / new account)', async () => {
    const { prefs, toggle, reload } = await freshPrefs()
    toggle('widgetsEnabled')
    toggle('tradingEnabled')
    expect(prefs.value.widgetsEnabled).toBe(false)

    localStorage.removeItem(STORAGE_KEY)
    reload()

    expect(prefs.value).toEqual(DEFAULTS)
  })

  it('returns to the defaults when the remote blob is corrupt', async () => {
    const { prefs, toggle, reload } = await freshPrefs()
    toggle('connectorsEnabled')

    localStorage.setItem(STORAGE_KEY, '{"connectorsEnabled":')
    reload()

    expect(prefs.value).toEqual(DEFAULTS)
  })
})
