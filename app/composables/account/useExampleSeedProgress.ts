// The shared, app-wide state of an "Add screens" run (see ~/onboarding/exampleSeedProgress
// for the model). One useState so the three places that care agree: the seeder that
// drives it (useStarterPack), the canvas that draws the loader and the skeletons
// (DashboardSeedProgress), and the widget boxes that report they have mounted.
import {
  beginSeed,
  endSeed,
  idleSeedProgress,
  markSeedWidgetMounted,
  settleSeedWorkspace,
  type ExampleSeedProgress
} from '~/onboarding/exampleSeedProgress'
import type { PlannedWorkspace } from '~/onboarding/templateCategories'

export function useExampleSeedProgress() {
  const progress = useState<ExampleSeedProgress>('nexow-example-seed-progress', idleSeedProgress)

  return {
    progress,
    begin: (plan: readonly PlannedWorkspace[]) => { progress.value = beginSeed(plan) },
    settleWorkspace: (planned: PlannedWorkspace, boards: readonly { widgets: readonly { id: string }[] }[]) => {
      progress.value = settleSeedWorkspace(progress.value, planned, boards)
    },
    /** Called by every widget box on mount; a no-op unless that widget was waiting. */
    markMounted: (widgetId: string) => {
      if (!progress.value.pendingWidgetIds.length) return
      const next = markSeedWidgetMounted(progress.value, widgetId)
      if (next !== progress.value) progress.value = next
    },
    end: () => { progress.value = endSeed(progress.value) }
  }
}
