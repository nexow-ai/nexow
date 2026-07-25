// AI provider mode + the user's own Anthropic API key ("private mode").
//
// Two modes:
//   - 'private' (default for anonymous users): the user supplies their own Anthropic
//     key; codegen runs directly in the browser (see useAnthropicStream) and the
//     key never touches our server. This is the fully-local, no-auth path.
//   - 'platform': codegen goes through the Nitro proxy routes, which spend the
//     deployment's server-side key (metered by credits). Default for first sign-in
//     when no local key exists (see useAiProviderPrompt). Enabled on the server by
//     default; an operator can opt out with NEXOW_PLATFORM_CODEGEN=0 (see
//     server/middleware/0.guard.ts).
//
// The mode is a non-secret preference (localStorage). The key is a secret and
// lives in IndexedDB via settingsDb. Module-level refs make this a singleton so
// every caller — settings UI and the AI composables — shares one reactive source.

import { ref, computed } from 'vue'
import { TITLE_MODEL } from '~/codegen/titleContract'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel } from '~/codegen/config'
import { getSecret, setSecret, deleteSecret } from '~/utils/persistence/settingsDb'
import { isCloudMode } from '~/sync/mode'
import { resetVaultSecretsCache, vaultCacheHydrated } from '~/sync/vaultCache'

export type AiMode = 'platform' | 'private'

const MODE_KEY = 'nexow-ai-mode'
const MODEL_KEY = 'nexow-ai-model'
const SECRET_NAME = 'anthropic'

const _mode = ref<AiMode>('private')
const _model = ref<string>(DEFAULT_CODEGEN_MODEL)
const _apiKey = ref('')
let _initialized = false
let _secretLoad: Promise<void> = Promise.resolve()

/** Create a browser-side Anthropic client. Dynamic import keeps the SDK out of
 *  the main bundle until private mode actually needs it. */
export async function createBrowserAnthropic(apiKey: string) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true })
}

export function useApiKey() {
  if (import.meta.client && !_initialized) {
    _initialized = true
    const savedMode = localStorage.getItem(MODE_KEY)
    if (savedMode === 'private' || savedMode === 'platform') _mode.value = savedMode
    const savedModel = localStorage.getItem(MODEL_KEY)
    if (savedModel && isCodegenModel(savedModel)) _model.value = savedModel
    _secretLoad = getSecret(SECRET_NAME)
      .then((v) => { if (v) _apiKey.value = v })
      .catch((err) => console.warn('[nexow] could not load saved API key from storage', err))
      .then(() => {})
  }

  /** Resolves once the IndexedDB key lookup has finished (success or failure). */
  function whenHydrated(): Promise<void> {
    return _secretLoad
  }

  const hasKey = computed(() => !!_apiKey.value)

  function setMode(m: AiMode) {
    _mode.value = m
    if (import.meta.client) localStorage.setItem(MODE_KEY, m)
  }

  function setModel(m: string) {
    if (!isCodegenModel(m)) return
    _model.value = m
    if (import.meta.client) localStorage.setItem(MODEL_KEY, m)
  }

  async function setKey(key: string): Promise<void> {
    const trimmed = key.trim()
    _apiKey.value = trimmed
    if (trimmed) await setSecret(SECRET_NAME, trimmed)
    else await deleteSecret(SECRET_NAME)
  }

  async function clearKey(): Promise<void> {
    _apiKey.value = ''
    await deleteSecret(SECRET_NAME)
  }

  /** Cheap round-trip to confirm a key works. Throws on failure so callers can
   *  surface the provider's error message. */
  async function validateKey(key?: string): Promise<void> {
    const k = (key ?? _apiKey.value).trim()
    if (!k) throw new Error('No API key provided')
    const client = await createBrowserAnthropic(k)
    await client.messages.create({
      model: TITLE_MODEL,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }]
    })
  }

  /**
   * Re-read AI mode/model/key after an account switch (or a remote settings/vault
   * change). In cloud mode the key lives in the account vault: drop the tab's vault
   * cache first so the re-read fetches the CURRENT account's secrets instead of
   * serving the previous one's from memory.
   *
   * `keepSecretsCache` is for the remote-vault path, where the caller already
   * refreshed the vault in place — resetting it there would just re-fetch what was
   * fetched a moment ago and blank the key until it returns.
   */
  function reloadFromStorage(opts?: { keepSecretsCache?: boolean }): void {
    if (!import.meta.client) return
    const savedMode = localStorage.getItem(MODE_KEY)
    _mode.value = savedMode === 'platform' ? 'platform' : 'private'
    const savedModel = localStorage.getItem(MODEL_KEY)
    _model.value = savedModel && isCodegenModel(savedModel) ? savedModel : DEFAULT_CODEGEN_MODEL
    if (!opts?.keepSecretsCache) _apiKey.value = ''
    if (isCloudMode() && !opts?.keepSecretsCache) resetVaultSecretsCache()
    _secretLoad = getSecret(SECRET_NAME)
      .then((v) => {
        // A key CLEARED on another device must land here as a clear — but `undefined`
        // is also what a FAILED vault read returns (getSecret degrades rather than
        // throwing), and wiping a working key over one flaky request is the worse
        // outcome. Absence only counts as a clear once the vault is known-hydrated.
        if (v) _apiKey.value = v
        else if (!isCloudMode() || vaultCacheHydrated()) _apiKey.value = ''
      })
      .catch((err) => console.warn('[nexow] could not load saved API key from storage', err))
      .then(() => {})
  }

  return { mode: _mode, model: _model, apiKey: _apiKey, hasKey, setMode, setModel, setKey, clearKey, validateKey, whenHydrated, reloadFromStorage }
}
