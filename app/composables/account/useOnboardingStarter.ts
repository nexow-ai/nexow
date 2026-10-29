// The send-off's payoff: put a real, personalized widget box on the canvas instead
// of dropping the user back on the empty screen they started on.
//
// It deliberately does NOT generate anything by itself. It adds the box and seeds
// the composer's draft with a prompt built from what the user picked at setup (the
// first example category they ticked → that category's idea; "Trading" → a live
// order-flow widget), then focuses it. The user reads a prompt that is already about
// them and presses send — one click from a first widget, on the app's real build
// path, with no AI spend they didn't ask for.
//
// The draft is the existing per-widget composer draft (useWidgetDraft), so this
// needs no new plumbing in the widget surfaces — the box simply opens prefilled.

import { starterSeed } from '~/onboarding/script'
import { normalizeCategoryIds } from '~/onboarding/templateCategories'

export function useOnboardingStarter() {
  const { t } = useI18n({ useScope: 'global' })
  const dashboards = useDashboards()

  /** The localized prompt for this user's answers. Exposed so the finale can show
   *  the user what it's about to write before they commit to it. The first picked
   *  category wins; a record from before the category picker falls back to the old
   *  tour-stop picks (and those to their own defaults). */
  function starterPrompt(picks: Record<string, string> | undefined, categories?: readonly string[]): string {
    const [category] = normalizeCategoryIds(categories)
    if (category) return t(`account.templateCategories.${category}.idea`)
    const { shape, subject } = starterSeed(picks)
    return t(`account.onboarding.starterPrompts.${shape}`, {
      subject: t(`account.onboarding.starterSubjects.${subject}`)
    })
  }

  /**
   * Add the box and prefill its composer. Returns the new widget id, or null when
   * the canvas wouldn't take it (no active screen, or the screen is locked) — the
   * caller just closes quietly in that case rather than claiming it built something.
   */
  function createStarterWidget(
    picks: Record<string, string> | undefined,
    categories?: readonly string[]
  ): string | null {
    const board = dashboards.activeDashboard.value
    if (!board || board.locked) return null

    const widgetId = dashboards.addWidget(board.id)
    if (!widgetId) return null

    dashboards.updateWidget(board.id, widgetId, { title: t('account.onboarding.starterTitle') })
    // Seed the composer. `set` also persists, so the draft survives a reload —
    // the user can come back to it tomorrow and it's still waiting.
    useWidgetDraft(() => widgetId).set(starterPrompt(picks, categories))
    // Open the box straight onto its composer rather than the blank-widget hero.
    // The whole point is that the user READS their own sentence sitting in the
    // input and presses send; landing on "Click to describe your widget" hides the
    // one thing the send-off just promised them.
    useWidgetView().set(widgetId, 'prompt')
    // Scroll/flash the new box so it's obvious where the thing they asked for went.
    dashboards.focusWidget(board.id, widgetId)
    return widgetId
  }

  return { starterPrompt, createStarterWidget }
}
