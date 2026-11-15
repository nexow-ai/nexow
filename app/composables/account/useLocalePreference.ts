// The account's chosen UI language, stored in public.user_preferences (0216).
//
// Three states per signed-in account:
//   undefined  not loaded yet for this account
//   null       the account never chose a language → LanguagePrompt asks once
//   'fr' …     the choice; applied on every device the account signs in on
//
// Only an explicit choice fills a null (onboarding, Settings → General, the prompt):
// the locale the app boots in may just be browser detection, and recording that
// silently would mean never asking. Once a choice exists, later switches from any
// path (another device's synced snapshot, etc.) are written through by `follow()`.
//
// Singleton refs, like useAuth: the prompt, Settings and onboarding share one state.

import { ref, computed } from 'vue'
import { useSupabaseClient } from '#imports'
import { APP_LOCALES } from '~~/i18n/locale-manifest'
import type { Database } from '~/types/database.types'

const _locale = ref<string | null | undefined>(undefined)
const _loadedFor = ref<string | null>(null)
let _loading: { id: string, done: Promise<void> } | null = null

const SUPPORTED: readonly string[] = APP_LOCALES.map(l => l.code)

export function useLocalePreference() {
  const client = useSupabaseClient<Database>()
  const auth = useAuth()
  const { locale, setLocale } = useI18n({ useScope: 'global' })

  /** The stored choice for the signed-in account (see the states above). */
  const stored = computed(() => (_loadedFor.value === auth.userId.value ? _locale.value : undefined))

  /** Signed in, loaded, and never chose a language. */
  const needsChoice = computed(() => !!auth.userId.value && stored.value === null)

  async function switchTo(code: string) {
    if (code === locale.value || !SUPPORTED.includes(code)) return
    await setLocale(code as typeof locale.value)
  }

  /** Read the account's choice and adopt it. Safe to call repeatedly. */
  function load(): Promise<void> {
    const id = auth.userId.value
    if (!id) return Promise.resolve()
    if (_loadedFor.value === id) return Promise.resolve()
    if (_loading?.id === id) return _loading.done
    const done = (async () => {
      try {
        const { data, error } = await client
          .from('user_preferences')
          .select('locale')
          .eq('user_id', id)
          .maybeSingle()
        // Table missing (migration not applied) or offline: stay "not loaded" so
        // nobody is prompted on a read that never succeeded.
        if (error) {
          console.warn('[nexow] could not read the language preference', error)
          return
        }
        if (auth.userId.value !== id) return
        const code = data?.locale ?? null
        _locale.value = code && SUPPORTED.includes(code) ? code : null
        _loadedFor.value = id
        if (_locale.value) await switchTo(_locale.value)
      } finally {
        if (_loading?.id === id) _loading = null
      }
    })()
    _loading = { id, done }
    return done
  }

  async function save(code: string): Promise<void> {
    const id = auth.userId.value
    if (!id || !SUPPORTED.includes(code)) return
    _locale.value = code
    _loadedFor.value = id
    const { error } = await client
      .from('user_preferences')
      .upsert({ user_id: id, locale: code, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
    if (error) console.warn('[nexow] could not save the language preference', error)
  }

  /** An explicit choice: switch the UI and record it on the account. */
  async function choose(code: string): Promise<void> {
    await switchTo(code)
    await save(code)
  }

  /** Record the language the UI is in now, if the account has no choice yet. */
  async function keepCurrent(): Promise<void> {
    if (stored.value === null && locale.value) await save(locale.value)
  }

  /** Write a later switch through, once the account has a choice. */
  async function follow(code: string): Promise<void> {
    if (typeof stored.value === 'string' && stored.value !== code) await save(code)
  }

  return { stored, needsChoice, load, choose, keepCurrent, follow }
}

/** Test hook: forget the singleton state. */
export function __resetLocalePreference() {
  _locale.value = undefined
  _loadedFor.value = null
  _loading = null
}
