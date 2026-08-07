// The header's auto-hide preference — the one setting that can make the whole app
// chrome disappear, which is why it carries two rescue hatches on top of ordinary
// persistence:
//
//   * `nexow-reset-header-autohide` — an explicit "un-stick me" flag, consumed on read;
//   * `nexow-header-chrome-recovery-v1` — a marker so the one-time sweep that undid the
//     autohide left on by the old fullscreen control runs at most once, and a user who
//     deliberately turns autohide back on is never overruled again.
//
// Getting the order of those two wrong is how someone ends up with no header and no
// way back, so this file drives each branch from a fresh module instance (the load is
// behind a module-level `_initialized` guard) and checks what lands in storage.

import { describe, it, expect, beforeEach, vi } from 'vitest'

const STORAGE_KEY = 'nexow-header-autohide'
const RECOVERY_KEY = 'nexow-reset-header-autohide'
const STUCK_RECOVERY_KEY = 'nexow-header-chrome-recovery-v1'

/** A fresh module instance, so the client-side load runs again. */
async function freshModule() {
  vi.resetModules()
  return await import('~/composables/ui-chrome/useHeaderChrome')
}

/** Let the persistence watcher (async by default) run. */
function flush() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

beforeEach(() => {
  localStorage.clear()
})

describe('useHeaderChrome', () => {
  it('leaves the header visible on a fresh install, and stamps the one-time marker', async () => {
    const { useHeaderChrome } = await freshModule()
    const { autoHide } = useHeaderChrome()

    expect(autoHide.value).toBe(false)
    // Stamped now, so the sweep below never fires for this browser again.
    expect(localStorage.getItem(STUCK_RECOVERY_KEY)).toBe('1')
  })

  it('restores a saved auto-hide once the one-time sweep has already run', async () => {
    localStorage.setItem(STORAGE_KEY, 'true')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')

    const { useHeaderChrome } = await freshModule()
    expect(useHeaderChrome().autoHide.value).toBe(true)
  })

  it('undoes an autohide left on by the old fullscreen control — but only once', async () => {
    localStorage.setItem(STORAGE_KEY, 'true')

    const first = await freshModule()
    expect(first.useHeaderChrome().autoHide.value).toBe(false)
    expect(localStorage.getItem(STUCK_RECOVERY_KEY)).toBe('1')

    // Someone who genuinely wants autohide must not be overruled a second time.
    // (flush first: the write-back watchers of earlier module instances are still
    // live on the shared state and would otherwise land after this line.)
    await flush()
    localStorage.setItem(STORAGE_KEY, 'true')
    const second = await freshModule()
    expect(second.useHeaderChrome().autoHide.value).toBe(true)
  })

  it('honours the explicit reset flag even after the sweep, and consumes it', async () => {
    localStorage.setItem(STORAGE_KEY, 'true')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')
    localStorage.setItem(RECOVERY_KEY, '1')

    const { useHeaderChrome } = await freshModule()
    expect(useHeaderChrome().autoHide.value).toBe(false)
    // One rescue per flag — otherwise autohide could never be turned on again.
    expect(localStorage.getItem(RECOVERY_KEY)).toBeNull()
  })

  it('ignores a reset flag that is not exactly "1"', async () => {
    localStorage.setItem(STORAGE_KEY, 'true')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')
    localStorage.setItem(RECOVERY_KEY, 'yes')

    const { useHeaderChrome } = await freshModule()
    expect(useHeaderChrome().autoHide.value).toBe(true)
    expect(localStorage.getItem(RECOVERY_KEY)).toBe('yes')
  })

  it('persists a toggle so the choice survives a reload', async () => {
    localStorage.setItem(STORAGE_KEY, 'false')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')

    const { useHeaderChrome } = await freshModule()
    const { autoHide, toggleAutoHide } = useHeaderChrome()

    toggleAutoHide()
    await flush()
    expect(autoHide.value).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true')

    toggleAutoHide()
    await flush()
    expect(autoHide.value).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('false')
  })

  it('setAutoHide writes the value it is given, not a flip', async () => {
    localStorage.setItem(STORAGE_KEY, 'false')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')

    const { useHeaderChrome } = await freshModule()
    const { autoHide, setAutoHide } = useHeaderChrome()

    setAutoHide(true)
    setAutoHide(true)
    await flush()
    expect(autoHide.value).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('true')
  })

  it('reads storage once per session — a later caller never clobbers a live toggle', async () => {
    localStorage.setItem(STORAGE_KEY, 'false')
    localStorage.setItem(STUCK_RECOVERY_KEY, '1')

    const mod = await freshModule()
    const first = mod.useHeaderChrome()
    first.setAutoHide(true)

    // Another device wrote 'false' through the settings applier, say. The second
    // caller (the header's context menu mounting) must not re-import it.
    localStorage.setItem(STORAGE_KEY, 'false')
    expect(mod.useHeaderChrome().autoHide.value).toBe(true)
  })

  it('survives a locked-down storage on both the read and the write', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    try {
      const { useHeaderChrome } = await freshModule()
      const { autoHide, setAutoHide } = useHeaderChrome()
      expect(typeof autoHide.value).toBe('boolean')

      // The write-back watcher is registered OUTSIDE the try, so it still binds and
      // the preference still works in memory.
      setAutoHide(true)
      await flush()
      expect(autoHide.value).toBe(true)
    }
    finally {
      get.mockRestore()
      set.mockRestore()
    }
  })
})
