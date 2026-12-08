import type { Dashboard } from '~/composables/widgets/useDashboards'

export const CLOSE_MOTION_MS = 180

export function waitForCloseMotion(): Promise<void> {
  if (
    !import.meta.client
    || (typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  ) {
    return Promise.resolve()
  }
  return new Promise(resolve => window.setTimeout(resolve, CLOSE_MOTION_MS))
}

/**
 * Close a screen without throwing away useful work.
 *
 * The screen is captured before its layout is removed. Empty screens produce no
 * library entry (saveScreen returns null), while runnable widgets and whiteboard
 * content are saved as one reusable screen.
 */
export function useScreenClose() {
  const closingScreenIds = useState<string[]>('nexow-closing-screen-ids', () => [])
  const { removeDashboard } = useDashboards()
  const { saveScreen } = useScreenLibrary()

  function isScreenClosing(id: string): boolean {
    return closingScreenIds.value.includes(id)
  }

  async function closeScreen(dashboard: Dashboard, opts: { assertCurrent?: () => void } = {}): Promise<boolean> {
    if (isScreenClosing(dashboard.id)) return false
    closingScreenIds.value.push(dashboard.id)

    try {
      opts.assertCurrent?.()
      await Promise.all([saveScreen(dashboard, { ...opts, resumeSources: true }), waitForCloseMotion()])
      // Saving/animation may outlast the confirmed turn or its account. A safe
      // completed backup can stay, but a stale close must never remove a screen.
      opts.assertCurrent?.()
      removeDashboard(dashboard.id)
      return true
    } catch (err) {
      console.warn('[nexow] could not save screen before close', err)
      return false
    } finally {
      closingScreenIds.value = closingScreenIds.value.filter(id => id !== dashboard.id)
    }
  }

  return { closeScreen, isScreenClosing }
}
