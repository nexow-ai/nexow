// Re-read in-memory singletons from storage after an account switch, without a
// full page reload. importBundle rewrites IndexedDB + localStorage, but every
// useState composable still holds the previous account's values until this runs.

import { cancelWorkspacesPersist } from '~/composables/widgets/useDashboards'
import { reloadPersistedBooleanState, reloadPersistedJsonState, reloadPersistedNullableStringState } from '~/composables/ui-chrome/usePersistedState'
import { reloadToolbarPos } from '~/composables/ui-chrome/useToolbarPosition'
import { reloadDockPrefs } from '~/composables/ui-chrome/useDock'
import { reloadKwamiBlob } from '~/composables/ui-chrome/useKwamiPanel'
import { reloadUiZoom } from '~/composables/settings/useUiZoom'
import { backingStore, clearWindowScopedSession } from '~/utils/persistence/windowScope'
import { resetThumbnailLoad } from '~/composables/widgets/useWidgetThumbnails'
import { emptyAnswers, isOnboardingAnswers } from '~/onboarding/script'
import { revokeCaptureFrame, type ScreenCaptureFrame } from '~/composables/ui-chrome/useScreenCapture'
import { primePostersSoon, resetPosters } from '~/widgets/posters'

/** Bump to remount the workspace tree (widget iframes, canvases). */
export function useWorkspaceSession() {
  const revision = useState('nexow-workspace-session', () => 0)
  function bump() {
    revision.value++
  }
  return { revision, bump }
}

function reloadJsonState(key: string, fallback: Record<string, boolean> = {}) {
  const state = useState<Record<string, boolean>>(key, () => fallback)
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved ? (JSON.parse(saved) as Record<string, boolean>) : fallback
  } catch {
    state.value = fallback
  }
}

function reloadBooleanPref(key: string, fallback = false) {
  const state = useState<boolean>(key, () => fallback)
  try {
    const saved = backingStore(key)?.getItem(key)
    state.value = saved != null ? saved === 'true' : fallback
  } catch {
    state.value = fallback
  }
}

function reloadPanelWidths() {
  const state = useState<Record<string, number>>('nexow-panels-widths', () => ({}))
  try {
    const saved = backingStore('nexow-panels-widths')?.getItem('nexow-panels-widths')
    state.value = saved ? (JSON.parse(saved) as Record<string, number>) : {}
  } catch {
    state.value = {}
  }
}

// The Copilot and the screen recorder are the two heaviest things this module used
// to reach — the assistant drags its tool deps (widget chat → codegen client →
// the whole builder prompt) behind it, and the recorder drags the capture pipeline.
// Both are needed only when an account is actually SWITCHED, which is a rare,
// already-async moment; a static import put megabytes of source in the boot bundle
// for it, because AppWorkspace imports useWorkspaceSession from this same file.
async function copilotModule() {
  return import('~/composables/copilot/useCopilot')
}

async function clearTransientUiState() {
  // A live recording belongs to the account that started it: tear the tracks
  // down (camera/mic included) rather than letting it run on under the new one.
  const { abortScreenRecording } = await import('~/composables/ui-chrome/useScreenRecorder')
  abortScreenRecording()
  useState<string | null>('nexow-highlight-widget', () => null).value = null
  useState<string | null>('nexow-focused-widget', () => null).value = null
  useState<string[]>('nexow-widget-selection', () => []).value = []
  useState<boolean>('nexow-widget-selecting', () => false).value = false
  useState<string | null>('nexow-link-pick-source', () => null).value = null
  useState<string | null>('nexow-link-pick-target', () => null).value = null
  useState<boolean>('nexow-link-pick-dragging', () => false).value = false
  useState<string | null>('overlay-context-menu', () => null).value = null
  // Revoke before dropping the ref: the frame holds a blob URL, and nulling the
  // state alone leaks the whole JPEG for the lifetime of the document.
  const cropSession = useState<ScreenCaptureFrame | null>('nexow-screenshot-crop', () => null)
  revokeCaptureFrame(cropSession.value)
  cropSession.value = null
  useState('nexow-widget-views', () => ({})).value = {}
  useState('nexow-copilot-messages', () => []).value = []
  useState('nexow-copilot-status', () => 'ready').value = 'ready'
  useState('nexow-copilot-pending', () => []).value = []
  useState('nexow-copilot-conversations', () => []).value = []
  useState('nexow:widget-conn-usage', () => ({})).value = {}
  clearPerWidgetState()
}

/**
 * Reset the PER-WIDGET useState entries, whose keys are dynamic (`…-<widgetId>`) and so could
 * never be listed by hand above.
 *
 * This mattered on a reload-free account switch: the outgoing account's conversations, streamed
 * code and drafts stayed in memory, and hydrateWidgetThread deliberately PREFERS a non-empty
 * in-memory thread over the store — so for any colliding widget id the new account would be
 * shown the previous account's conversation. Only clearWidgetGeneration touched these keys, and
 * it is called on widget REMOVAL, which a switch is not.
 *
 * Enumerated from Nuxt's own state payload so a newly-added per-widget key is covered
 * automatically rather than needing to be remembered here.
 */
function clearPerWidgetState(): void {
  const PREFIXES = [
    'nexow-widget-chat-',
    'nexow-widget-generating-',
    'nexow-widget-streamed-',
    'nexow-widget-generror-',
    'nexow-widget-revision-',
    'nexow-widget-phase-',
    'nexow-widget-thinking-',
    'nexow-widget-docreads-',
    'nexow-widget-searches-',
    'nexow-widget-draft-'
  ]
  let keys: string[] = []
  try {
    keys = Object.keys(useNuxtApp().payload.state ?? {})
  } catch {
    return
  }
  for (const raw of keys) {
    // Nuxt namespaces useState keys in the payload with a leading '$s'.
    const key = raw.startsWith('$s') ? raw.slice(2) : raw
    if (!PREFIXES.some((p) => key.startsWith(p))) continue
    // NOT per-widget despite the prefix: the GLOBAL chat-prefs map. Nulling it
    // crashed every mounted PromptChat mid-switch (render error → Vue unmount
    // cascade → zombie widgets); it has its own reload path anyway
    // (reloadWidgetChatPrefs in the auth plugin's settings sweep).
    if (key === 'nexow-widget-chat-prefs') continue
    const state = useState<unknown>(key, () => undefined)
    // Reset to the empty shape for whatever this key holds: arrays → [], strings → '',
    // booleans/numbers → their falsy value, objects → null.
    const current = state.value
    state.value = Array.isArray(current)
      ? []
      : typeof current === 'string'
        ? ''
        : typeof current === 'number'
          ? 0
          : typeof current === 'boolean'
            ? false
            : null
  }
}

/** Reset bot/agent cloud lists so the next open re-fetches for the new user. */
function resetCloudPanels() {
  useState('bots', () => []).value = []
  useState('bots-loaded', () => false).value = false
  useState('bots-loading', () => false).value = false
  useState('agents', () => []).value = []
  useState('agents-loaded', () => false).value = false
  useState('bot-runs', () => []).value = []
  useState('bot-runs-loaded', () => false).value = false
  useState('bot-inbox', () => []).value = []
  useState('bot-inbox-loaded', () => false).value = false
}

/** Adopt the active account's on-disk workspace into every live singleton. */
export async function rehydrateWorkspace(): Promise<void> {
  if (!import.meta.client) return

  // Captured before the first await: the composables below need a Nuxt context, and
  // the dynamic imports at the end of this function cross an await boundary.
  const nuxtApp = useNuxtApp()

  cancelWorkspacesPersist()

  // Fresh account → fresh view: drop this window's open-panels / widths / active-view
  // session state so the reloads below fall back to defaults instead of carrying the
  // previous account's view. (reloadFromStorage resets the active workspace/screen.)
  clearWindowScopedSession()

  useDashboards().reloadFromStorage()
  useAppearance().reloadPrefsFromStorage()
  useApiKey().reloadFromStorage()
  useShortcutConfig().reloadFromStorage()

  reloadJsonState('nexow-panels-hidden')
  reloadPersistedBooleanState('nexow-panel-button-labels', false)
  reloadJsonState('nexow-toolbar-hidden')
  reloadPersistedBooleanState('nexow-toolbar-tray-visible', true)
  reloadToolbarPos()
  reloadDockPrefs()
  reloadBooleanPref('nexow-header-autohide')
  reloadBooleanPref('nexow-workspace-rail-open', true)
  reloadBooleanPref('nexow-workspace-rail-autohide')
  reloadPanelWidths()

  reloadPersistedBooleanState('nexow-panels-switcher', true)
  reloadPersistedBooleanState('nexow-panels-overlay', false)
  reloadPersistedBooleanState('nexow-panels-resizable', true)
  reloadPersistedBooleanState('nexow-panels-same-size', false)
  reloadPersistedBooleanState('nexow-url-sync', true)
  reloadPersistedBooleanState('nexow-share-performance', true)
  reloadPersistedBooleanState('nexow-tips-enabled', true)
  reloadUiZoom()
  reloadPersistedBooleanState('nexow-library-open')
  reloadPersistedBooleanState('nexow-connectors-open')
  reloadPersistedNullableStringState('nexow-connectors-selected')
  reloadPersistedBooleanState('nexow-bots-open')
  reloadPersistedBooleanState('nexow-bots-welcome-dismissed')
  reloadPersistedBooleanState('nexow-agents-open')
  reloadPersistedBooleanState('nexow-copilot-open')
  reloadPersistedBooleanState('nexow-copilot-crt', true)
  reloadPersistedBooleanState('nexow-kwami-open')
  reloadPersistedBooleanState('nexow-account-open')
  reloadPersistedBooleanState('nexow-reputation-open')
  reloadPersistedBooleanState('nexow-store-open')
  reloadPersistedBooleanState('nexow-monitor-open')
  reloadPersistedBooleanState('nexow-community-open')
  reloadPersistedBooleanState('nexow-settings-open')
  // Custom panels: re-read the new account's registry (per-key localStorage
  // records) and drop this window's open map (its sessionStorage key was wiped
  // by clearWindowScopedSession above).
  useCustomPanels().reload()
  reloadPersistedNullableStringState('nexow-copilot-active')
  // Onboarding is per-ACCOUNT (see useOnboarding.ts), not per-device — without this
  // an in-place account switch (e.g. finishAdd's add-account boot) kept showing the
  // OUTGOING account's already-onboarded `seen` flag, so a genuinely new account's
  // tour (armed by markNewAccount) silently never started.
  reloadPersistedBooleanState('nexow-onboarding-seen')
  reloadPersistedJsonState('nexow-onboarding-answers', emptyAnswers, isOnboardingAnswers)
  // The Kwami blob is a SYNCED per-account preference, so the new account's
  // companion has to replace the previous one's (the composable owns the reload —
  // it re-clamps the adopted record before the renderer can see it).
  reloadKwamiBlob()
  // Same reason: without it an in-place account switch would read the OUTGOING
  // account's "already celebrated" flag and skip (or re-show) the bonus modal.
  reloadPersistedBooleanState('nexow-signup-bonus-seen')
  // Same reason: without it an in-place account switch would read the OUTGOING
  // account's "already has the examples" flag and skip seeding the new one.
  reloadPersistedBooleanState('nexow-starter-seeded')

  await useConnections().reloadFromStorage()

  // Forget the outgoing account's boot posters before the incoming account's
  // previews are read: the map is keyed by widget id, so a stale entry would never
  // be READ by the new account (ids are uuids), but leaving it costs memory and
  // makes the next primePosters() a no-op. The device cache itself is left alone —
  // switching back stays warm; a device WIPE is what clears it.
  resetPosters()
  // The incoming account has its own previews AND its own deferred pull to wait for,
  // so drop the "previews are loaded" memo before re-reading them.
  resetThumbnailLoad()
  await Promise.all([
    useWidgetLibrary().loadLibrary(),
    useGroupLibrary().loadGroupLibrary(),
    useLinks().load(),
    useWidgetThumbnails().loadThumbnails(),
    // Bounded, like the plugin's own prime: an account switch reaches this BEFORE the
    // plugin's call, so an unbounded read here would be the one that holds the splash.
    primePostersSoon()
  ])

  await clearTransientUiState()
  resetCloudPanels()

  useCredits().reset()
  void useCredits().load()

  const { resetCopilotHydration, useCopilot } = await copilotModule()
  resetCopilotHydration()
  // Past an await the Nuxt context is gone, and useCopilot reaches for useState.
  await nuxtApp.runWithContext(() => useCopilot().reloadFromStorage())

  useWorkspaceSession().bump()
}
