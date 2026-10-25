// @mention autocomplete for a text draft: watches the trailing @token, queries
// search_profiles (debounced), and rewrites the draft when a suggestion is
// picked. Also resolves every COMPLETE @token in the draft against real
// profiles (cached) so the UI can confirm which mentions actually registered —
// typed by hand or picked. Per-instance — each composer/comment input owns one.

import { ref, watch, type Ref } from 'vue'
import type { Database } from '~/types/database.types'
import { extractMentionQuery, tokenizeSocialText } from '~/utils/community/textTokens'
import { NEXOW_USERNAME, pinNexow } from '~/utils/community/nexowMention'

export interface MentionSuggestion {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

const DEBOUNCE_MS = 250
const LIMIT = 6

export function useMentionSuggestions(text: Ref<string>) {
  const supabase = useSupabaseClient<Database>()

  const suggestions = ref<MentionSuggestion[]>([])
  const open = ref(false)
  /** Keyboard-highlighted row (↑/↓ move it, Enter/Tab picks it). */
  const highlighted = ref(0)
  /** Complete @tokens in the draft that resolve to real profiles, in order. */
  const mentionedProfiles = ref<MentionSuggestion[]>([])
  let timer: ReturnType<typeof setTimeout> | null = null
  let confirmTimer: ReturnType<typeof setTimeout> | null = null
  let seq = 0
  let confirmSeq = 0
  // username (lowercase) → profile, or null for a confirmed miss.
  const profileCache = new Map<string, MentionSuggestion | null>()

  // The official @nexow profile, pinned first while the query is a prefix of its
  // handle. Looked up once (and only once the user starts typing @n…); absent until
  // the account exists, in which case nothing is pinned.
  let nexowLookup: Promise<MentionSuggestion | null> | null = null
  function nexowProfile(): Promise<MentionSuggestion | null> {
    nexowLookup ??= (async () => {
      const { data } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url')
        .eq('username', NEXOW_USERNAME)
        .eq('is_official', true)
        .maybeSingle()
      return data ?? null
    })().catch(() => null)
    return nexowLookup
  }

  function close() {
    open.value = false
    suggestions.value = []
  }

  async function search(query: string) {
    const current = ++seq
    const pinnable = NEXOW_USERNAME.startsWith(query.toLowerCase())
    const [result, nexow] = await Promise.all([
      // search_profiles needs >= 2 chars; a one-letter query only shows the pin.
      query.length >= 2
        ? supabase.rpc('search_profiles', { p_query: query, p_limit: LIMIT })
        : Promise.resolve({ data: [] as MentionSuggestion[], error: null }),
      pinnable ? nexowProfile() : Promise.resolve(null)
    ])
    if (current !== seq) return
    const { data, error } = result
    const rows = pinNexow(query, (error ? [] : data ?? []) as MentionSuggestion[], nexow, LIMIT)
    if (!rows.length) {
      close()
      return
    }
    // Someone already @mentioned in the draft can't be picked again.
    const already = new Set(completeMentionTokens(text.value ?? ''))
    suggestions.value = rows.filter((row) => !!row.username && !already.has(row.username.toLowerCase()))
    highlighted.value = 0
    open.value = suggestions.value.length > 0
  }

  /** Complete mention tokens = every mention except the one still being typed
   *  at the caret (the trailing token, which the popup handles). */
  function completeMentionTokens(value: string): string[] {
    const trailing = extractMentionQuery(value)
    const tokens = tokenizeSocialText(value)
      .filter((t) => t.type === 'mention')
      .map((t) => t.text.slice(1).toLowerCase())
    if (trailing) tokens.pop()
    return [...new Set(tokens)]
  }

  async function confirmMentions(value: string) {
    const current = ++confirmSeq
    const tokens = completeMentionTokens(value)
    const unknown = tokens.filter((name) => !profileCache.has(name))
    if (unknown.length) {
      const { data } = await supabase
        .from('profiles')
        .select('id, username, display_name, avatar_url')
        .in('username', unknown)
      if (current !== confirmSeq) return
      for (const name of unknown) profileCache.set(name, null)
      for (const row of data ?? []) {
        if (row.username) profileCache.set(row.username.toLowerCase(), row)
      }
    }
    if (current !== confirmSeq) return
    mentionedProfiles.value = tokens
      .map((name) => profileCache.get(name))
      .filter((p): p is MentionSuggestion => !!p)
  }

  watch(text, (value) => {
    if (timer) clearTimeout(timer)
    if (confirmTimer) clearTimeout(confirmTimer)
    const draft = value ?? ''
    confirmTimer = setTimeout(() => { void confirmMentions(draft) }, DEBOUNCE_MS)
    const query = extractMentionQuery(draft)
    // search_profiles needs >= 2 chars; below that just close quietly — except a
    // one-letter prefix of @nexow, which shows the pinned official account.
    if (!query || (query.length < 2 && !NEXOW_USERNAME.startsWith(query.toLowerCase()))) {
      seq++
      close()
      return
    }
    timer = setTimeout(() => { void search(query) }, DEBOUNCE_MS)
  })

  /** Replace the trailing @token with the picked username (+ trailing space). */
  function apply(suggestion: MentionSuggestion) {
    const username = suggestion.username
    if (!username) return
    profileCache.set(username.toLowerCase(), suggestion)
    text.value = (text.value ?? '').replace(/@[\p{L}\p{N}_][\p{L}\p{N}_.-]*$/u, `@${username} `)
    close()
  }

  /** Keyboard handling for the owning input. Returns true when the event was
   *  consumed (so the caller must not also submit/insert a newline). */
  function handleKeydown(e: KeyboardEvent): boolean {
    if (!open.value || !suggestions.value.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      const count = suggestions.value.length
      const delta = e.key === 'ArrowDown' ? 1 : -1
      highlighted.value = (highlighted.value + delta + count) % count
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      const pick = suggestions.value[highlighted.value] ?? suggestions.value[0]
      if (pick) apply(pick)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return true
    }
    return false
  }

  return { suggestions, open, highlighted, mentionedProfiles, apply, close, handleKeydown }
}
