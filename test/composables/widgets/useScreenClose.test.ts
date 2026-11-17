import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useScreenClose } from '~/composables/widgets/useScreenClose'
import type { Dashboard } from '~/widgets/dashboards/types'

const calls = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }))
mockNuxtImport('useScreenLibrary', () => () => ({ saveScreen: calls.save }))
mockNuxtImport('useDashboards', () => () => ({ removeDashboard: calls.remove }))

const screen: Dashboard = { id: 'guarded-close', name: 'Saved screen', widgets: [] }

beforeEach(() => {
  calls.save.mockReset()
  calls.remove.mockReset()
})

describe('useScreenClose scoped actions', () => {
  it('keeps the screen after a completed backup when the confirmed action became stale', async () => {
    let finish!: () => void
    calls.save.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    let current = true
    const api = useScreenClose()
    const pending = api.closeScreen(screen, { assertCurrent: () => { if (!current) throw new Error('cancelled') } })
    expect(api.isScreenClosing(screen.id)).toBe(true)
    // The backup may have crossed its safe persistence boundary already. Its
    // completion is not permission for a cancelled action to remove the screen.
    current = false
    finish()
    expect(await pending).toBe(false)
    expect(calls.remove).not.toHaveBeenCalled()
    expect(api.isScreenClosing(screen.id)).toBe(false)
  })

  it('keeps the existing manual caller API and closes after a successful backup', async () => {
    calls.save.mockResolvedValueOnce(null)
    expect(await useScreenClose().closeScreen(screen)).toBe(true)
    expect(calls.remove).toHaveBeenCalledWith(screen.id)
    expect(calls.save).toHaveBeenCalledOnce()
  })
})
