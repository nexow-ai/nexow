// First-sign-in AI provider resolution.
//
// Anonymous users default to private/BYOK (see useApiKey). On the first authenticated
// session in this browser, we default to platform keys unless the user already has a
// local Anthropic key — then a required choice modal asks which provider to use.
//
// Waits until blocking auth/sync modals (claim-username, reconcile) close before
// opening the choice modal.

import { ref, watch } from 'vue'
import { useApiKey, type AiMode } from '~/composables/codegen/useApiKey'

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

async function tryOpen() {
  if (!import.meta.client || !_pending.value || _open.value || _trying) return

  const auth = useAuth()
  if (!auth.isAuthenticated.value) return

  const authModal = useAuthModal()
  const sync = useSync()
  if (authModal.open.value || sync.reconcile.value) return

  if (!shouldResolve()) {
    _pending.value = false
    return
  }

  _trying = true
  try {
    const { hasKey, setMode, whenHydrated } = useApiKey()
    await whenHydrated()

    if (hasKey.value) {
      _open.value = true
    } else {
      setMode('platform')
      markResolved()
    }
  } finally {
    _trying = false
  }
}

export function useAiProviderPrompt() {
  function queueOnSignIn() {
    if (!shouldResolve()) return
    _pending.value = true
    void tryOpen()
  }

  function choose(mode: AiMode) {
    useApiKey().setMode(mode)
    markResolved()
  }

  return { open: _open, choose, queueOnSignIn, markResolved }
}

/** Watch auth/sync gates and retry opening when they clear. */
export function initAiProviderPrompt() {
  if (!import.meta.client || _initDone) return
  _initDone = true

  const auth = useAuth()
  const authModal = useAuthModal()
  const sync = useSync()

  watch(
    () => [auth.isAuthenticated.value, authModal.open.value, sync.reconcile.value, _pending.value] as const,
    () => { void tryOpen() }
  )
}
