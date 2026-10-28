// First-sign-in AI provider resolution.
//
// Anonymous users default to private/BYOK (see useApiKey). On the first authenticated
// session in this browser, we default to platform keys unless the user already has a
// local Anthropic key — then a required choice modal asks which provider to use.
//
// Waits until the blocking auth modal (claim-username) closes before opening the
// choice modal.

import { ref, watch } from 'vue'
import { useApiKey, type AiMode } from '~/composables/codegen/useApiKey'
import { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import { isCloudMode } from '~/sync/mode'

const RESOLVED_KEY = 'nexow-ai-provider-resolved'
const MODE_KEY = 'nexow-ai-mode'

const _open = ref(false)
const _pending = ref(false)
let _initDone = false
let _trying = false

function shouldResolve(): boolean {
  if (!import.meta.client) return false
  if (localStorage.getItem(RESOLVED_KEY)) return false
  if (localStorage.getItem(MODE_KEY)) return false
  return true
}

function markResolved() {
  if (import.meta.client) localStorage.setItem(RESOLVED_KEY, '1')
  _pending.value = false
  _open.value = false
}

/** Signed-in users without a local Anthropic key should run on platform credits,
 *  even if anonymous browsing left `nexow-ai-mode=private` in localStorage. */
export async function ensurePlatformAiWhenSignedIn(): Promise<boolean> {
  if (!import.meta.client) return false

  const auth = useAuth()
  if (!auth.isAuthenticated.value) return false

  const { hasKey, mode, setMode, whenHydrated, reloadFromStorage } = useApiKey()
  // The module may have initialized before the account's storage mode resolved
  // (plugins run before profiles.storage_mode is read), i.e. against an empty
  // IndexedDB. In cloud mode the key lives in the account vault — re-read once
  // before deciding the default so an existing BYOK key is honoured.
  if (isCloudMode() && !hasKey.value) reloadFromStorage()
  await whenHydrated()
  // Private mode may run on another builder provider's key (Connections → AI), not
  // only on an Anthropic key — either keeps the user in private mode.
  const builder = useBuilderProvider()
  await builder.whenProviderReady()

  if (mode.value === 'private' && !builder.privateReady.value) {
    setMode('platform')
    return true
  }
  return mode.value === 'platform'
}

/** How long a turn will wait for the stored key before sending anyway.
 *
 *  The vault read behind whenHydrated() has no timeout of its own. Waiting forever
 *  latches every later turn on the same dead promise (see the Copilot preflight). */
const AI_MODE_SETTLE_MS = 4_000

/**
 * Put the AI mode in the state a turn should actually run in.
 *
 * The widget builder used to skip this. Mode defaults to private (the anonymous
 * path) and only moves to platform credits when the sign-in prompt happens to run.
 * A signed-in user who never hit that prompt — or who still has `nexow-ai-mode=private`
 * from before they had an account — has no key, so every build throws before a
 * request exists. The chat then paints that as "Couldn't reach the AI", which is
 * why a widget prompt failed on every retry while the page itself was fine.
 * Copilot already settles mode on each send; the builder has to as well.
 */
export async function settleAiMode(): Promise<void> {
  if (!import.meta.client) return
  try {
    const { whenHydrated } = useApiKey()
    await Promise.race([
      whenHydrated(),
      new Promise<void>((resolve) => setTimeout(resolve, AI_MODE_SETTLE_MS))
    ])
    await ensurePlatformAiWhenSignedIn()
  } catch {
    /* best-effort: the turn sends with whatever mode is already loaded */
  }
}

async function tryOpen() {
  if (!import.meta.client || !_pending.value || _open.value || _trying) return

  const auth = useAuth()
  if (!auth.isAuthenticated.value) return

  const authModal = useAuthModal()
  if (authModal.open.value) return

  _trying = true
  try {
    const { hasKey, whenHydrated } = useApiKey()
    await whenHydrated()

    if (await ensurePlatformAiWhenSignedIn()) {
      markResolved()
      _pending.value = false
      return
    }

    if (!shouldResolve()) {
      _pending.value = false
      return
    }

    if (hasKey.value) {
      _open.value = true
    } else {
      markResolved()
    }
  } finally {
    _trying = false
  }
}

export function useAiProviderPrompt() {
  function queueOnSignIn() {
    _pending.value = true
    void tryOpen()
  }

  function choose(mode: AiMode) {
    useApiKey().setMode(mode)
    markResolved()
  }

  return { open: _open, choose, queueOnSignIn, markResolved }
}

/** Watch the auth gates and retry opening when they clear. */
export function initAiProviderPrompt() {
  if (!import.meta.client || _initDone) return
  _initDone = true

  const auth = useAuth()
  const authModal = useAuthModal()

  watch(
    // Optional chaining: component tests often stub useAuthModal with only
    // `openAuth`, and a hard `.value` here blows the Nuxt app init for the suite.
    () => [auth.isAuthenticated.value, authModal.open?.value, _pending.value] as const,
    () => { void tryOpen() }
  )
}
