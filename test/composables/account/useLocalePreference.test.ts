// @vitest-environment nuxt
//
// The account's UI language. What matters is who gets ASKED: an account with no
// stored choice (once), never one whose read failed, and never one that already
// chose. And a boot-time locale (browser detection) must never be recorded as a
// choice by itself — only an explicit pick, or the onboarding setup closing, does.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const { db, auth, i18n } = vi.hoisted(() => ({
  db: {
    row: null as { locale: string | null } | null,
    readError: null as { message: string } | null,
    upserts: [] as Array<Record<string, unknown>>
  },
  auth: { userId: { value: 'user-1' as string | null } },
  i18n: {
    locale: { value: 'en' },
    setLocale: vi.fn(async (code: string) => { i18n.locale.value = code })
  }
}))

mockNuxtImport('useSupabaseClient', () => () => ({
  from: (table: string) => {
    expect(table).toBe('user_preferences')
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: db.readError ? null : db.row, error: db.readError })
        })
      }),
      upsert: async (row: Record<string, unknown>) => {
        db.upserts.push(row)
        return { error: null }
      }
    }
  }
}))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useI18n', () => () => i18n)

import { useLocalePreference, __resetLocalePreference } from '~/composables/account/useLocalePreference'

beforeEach(() => {
  __resetLocalePreference()
  db.row = null
  db.readError = null
  db.upserts = []
  auth.userId.value = 'user-1'
  i18n.locale.value = 'en'
  i18n.setLocale.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('useLocalePreference', () => {
  it('asks an account that never chose, without switching or recording anything', async () => {
    const pref = useLocalePreference()
    await pref.load()
    expect(pref.needsChoice.value).toBe(true)
    expect(i18n.setLocale).not.toHaveBeenCalled()
    expect(db.upserts).toEqual([])
  })

  it('treats a row with a null locale as never chosen', async () => {
    db.row = { locale: null }
    const pref = useLocalePreference()
    await pref.load()
    expect(pref.needsChoice.value).toBe(true)
  })

  it('applies a stored choice and does not ask', async () => {
    db.row = { locale: 'fr' }
    const pref = useLocalePreference()
    await pref.load()
    expect(i18n.setLocale).toHaveBeenCalledWith('fr')
    expect(pref.needsChoice.value).toBe(false)
  })

  it('never asks when the read failed', async () => {
    db.readError = { message: 'relation "user_preferences" does not exist' }
    const pref = useLocalePreference()
    await pref.load()
    expect(pref.needsChoice.value).toBe(false)
    expect(pref.stored.value).toBeUndefined()
  })

  it('ignores an unsupported stored code', async () => {
    db.row = { locale: 'xx' }
    const pref = useLocalePreference()
    await pref.load()
    expect(i18n.setLocale).not.toHaveBeenCalled()
    expect(pref.needsChoice.value).toBe(true)
  })

  it('records an explicit choice and switches to it', async () => {
    const pref = useLocalePreference()
    await pref.load()
    await pref.choose('de')
    expect(i18n.setLocale).toHaveBeenCalledWith('de')
    expect(db.upserts).toEqual([expect.objectContaining({ user_id: 'user-1', locale: 'de' })])
    expect(pref.needsChoice.value).toBe(false)
  })

  it('keepCurrent records the current language only while there is no choice', async () => {
    const pref = useLocalePreference()
    await pref.load()
    i18n.locale.value = 'es'
    await pref.keepCurrent()
    await pref.keepCurrent()
    expect(db.upserts).toEqual([expect.objectContaining({ locale: 'es' })])
  })

  it('follow writes later switches through only once a choice exists', async () => {
    const pref = useLocalePreference()
    await pref.load()
    await pref.follow('ja')
    expect(db.upserts).toEqual([])

    await pref.choose('fr')
    await pref.follow('ja')
    expect(db.upserts.map(r => r.locale)).toEqual(['fr', 'ja'])
  })

  it('is per account: a different user is not loaded yet', async () => {
    const pref = useLocalePreference()
    await pref.load()
    auth.userId.value = 'user-2'
    expect(pref.stored.value).toBeUndefined()
    expect(pref.needsChoice.value).toBe(false)
  })

  it('records nothing for a guest', async () => {
    auth.userId.value = null
    const pref = useLocalePreference()
    await pref.choose('pt')
    expect(i18n.setLocale).toHaveBeenCalledWith('pt')
    expect(db.upserts).toEqual([])
  })
})
