// Onboarding state machine: the robot's terminal interview, then the guided tour.
//
// `seen` is persisted (and replicates with the account settings — see
// SETTINGS_DOC_KEYS), so the flow fires once per account, not once per device.
// It only greets genuinely NEW accounts: the signup paths in AuthModal call
// markNewAccount(), and OnboardingTour.vue starts it once the workspace is ready.
// Existing users are never interrupted — but anyone can replay it from
// Settings → General (restart()).
//
// `answers` is persisted too: a replayed tour greets you by name, and the finale
// can show what it applied. The answers are also written straight through to real
// app state as they're given (see useOnboardingApply) — this is a record of the
// conversation, not the source of truth for the profile.

import {
  emptyAnswers,
  isOnboardingAnswers,
  type OnboardingAnswers
} from '~/onboarding/script'
import { TOUR_STOPS } from '~/onboarding/script'
import {
  usePersistedBooleanState,
  usePersistedJsonState
} from '~/composables/ui-chrome/usePersistedState'

/** idle → terminal (the interview) → tour (the walkthrough) → finale → idle. */
export type OnboardingPhase = 'idle' | 'terminal' | 'tour' | 'finale'

export function useOnboarding() {
  const seen = usePersistedBooleanState('nexow-onboarding-seen')
  const answers = usePersistedJsonState<OnboardingAnswers>(
    'nexow-onboarding-answers',
    emptyAnswers,
    isOnboardingAnswers
  )
  const phase = useState<OnboardingPhase>('nexow-onboarding-phase', () => 'idle')
  const stepIndex = useState('nexow-onboarding-step', () => 0)
  // Transient "this session just created an account" marker — survives the
  // wall → hydrating → ready swap, deliberately not persisted.
  const pendingNewAccount = useState('nexow-onboarding-pending', () => false)

  const active = computed(() => phase.value !== 'idle')
  const stop = computed(() => TOUR_STOPS[stepIndex.value] ?? null)

  /** Called by the signup flows (email sign-up, OAuth claim-username) right after
   *  the account is created. Unconditional on purpose: `seen` here still reflects
   *  whichever account was loaded BEFORE this one rehydrates (stale, or another
   *  account entirely if one was already signed in), so it is not a trustworthy
   *  gate at this point — OnboardingTour.vue re-checks the freshly-rehydrated
   *  `seen` once bootState reaches 'ready' for the new account, which is the
   *  correct place to skip an already-onboarded account. */
  function markNewAccount() {
    pendingNewAccount.value = true
  }

  /** Open the interview. `show()` is kept as the legacy alias. */
  function start() {
    stepIndex.value = 0
    phase.value = 'terminal'
  }
  const show = start

  /** Replay on demand (Settings → General). The answers are KEPT: the button
   *  promises "the tour", so someone the robot already interviewed goes straight
   *  to the walkthrough, greeted by name — being re-asked for a name it already
   *  knows read as a bug. Only an account with no recorded interview (cleared
   *  storage, imported profile) meets the terminal first. */
  function restart() {
    if (answers.value.name) beginTour()
    else start()
  }

  /** The interview is over — walk them around the app. */
  function beginTour() {
    stepIndex.value = 0
    phase.value = 'tour'
  }

  function nextStop() {
    if (stepIndex.value >= TOUR_STOPS.length - 1) phase.value = 'finale'
    else stepIndex.value += 1
  }

  function prevStop() {
    if (stepIndex.value > 0) stepIndex.value -= 1
  }

  /** Merge one answer as it's given (the persistence watch is shallow — replace). */
  function setAnswer<K extends keyof OnboardingAnswers>(key: K, value: OnboardingAnswers[K]) {
    answers.value = { ...answers.value, [key]: value }
  }

  /** Record what the user picked at a tour stop that asks something. These steer
   *  the starter widget the send-off offers (see useOnboardingStarter). */
  function setPick(stopId: string, choice: string) {
    answers.value = {
      ...answers.value,
      picks: { ...(answers.value.picks ?? {}), [stopId]: choice }
    }
  }

  /** Close and remember — never auto-show again for this account. Used by every
   *  exit path (finish, Skip, Esc), so "seen" can't be missed. */
  function dismiss() {
    seen.value = true
    pendingNewAccount.value = false
    phase.value = 'idle'
  }
  const finish = dismiss

  return {
    seen,
    answers,
    phase,
    stepIndex,
    stop,
    active,
    pendingNewAccount,
    markNewAccount,
    start,
    show,
    restart,
    beginTour,
    nextStop,
    prevStop,
    setAnswer,
    setPick,
    dismiss,
    finish
  }
}
