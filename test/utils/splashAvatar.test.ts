// The boot splash's profile picture rides a device-local cache. These pin the two
// things that matter: the cache only changes on a FACT (never on "auth hasn't
// resolved yet", which would flip every boot back to the Nexow mark), and only a
// safe URL ever reaches the splash's <img>. The splash template carries its own
// copy of the key, URL check and tier — the last test keeps them in step.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SPLASH_AVATAR_KEY, isSafeAvatarUrl, syncSplashAvatar } from '~/utils/appearance/splashAvatar'
import { FEATURE_TIER } from '~/themes/tiers'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) }
  }
}

const URL_A = 'https://abc.supabase.co/storage/v1/object/public/avatars/u1.png'

describe('isSafeAvatarUrl', () => {
  it('accepts https and same-origin paths', () => {
    expect(isSafeAvatarUrl(URL_A)).toBe(true)
    expect(isSafeAvatarUrl('/avatars/me.webp')).toBe(true)
  })

  it('refuses everything else', () => {
    for (const bad of [
      'http://example.com/a.png',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '//evil.example/a.png',
      'https://x.example/a.png" onerror="x',
      `https://x.example/${'a'.repeat(2100)}`,
      '',
      null,
      42
    ]) {
      expect([bad, isSafeAvatarUrl(bad)]).toEqual([bad, false])
    }
  })
})

describe('syncSplashAvatar', () => {
  it('caches the loaded profile picture while the switch is on', () => {
    const s = memoryStorage()
    syncSplashAvatar({ enabled: true, signedOut: false, profile: { avatar_url: URL_A } }, s)
    expect(s.getItem(SPLASH_AVATAR_KEY)).toBe(URL_A)
  })

  it('leaves the cache alone while the profile has not loaded', () => {
    const s = memoryStorage({ [SPLASH_AVATAR_KEY]: URL_A })
    syncSplashAvatar({ enabled: true, signedOut: false, profile: null }, s)
    expect(s.getItem(SPLASH_AVATAR_KEY)).toBe(URL_A)
  })

  it('clears it when the switch is off, on sign-out, or when the picture is gone or unsafe', () => {
    for (const state of [
      { enabled: false, signedOut: false, profile: { avatar_url: URL_A } },
      { enabled: true, signedOut: true, profile: null },
      { enabled: true, signedOut: false, profile: { avatar_url: null } },
      { enabled: true, signedOut: false, profile: { avatar_url: 'javascript:alert(1)' } }
    ]) {
      const s = memoryStorage({ [SPLASH_AVATAR_KEY]: URL_A })
      syncSplashAvatar(state, s)
      expect(s.getItem(SPLASH_AVATAR_KEY)).toBeNull()
    }
  })

  it('survives a storage that throws', () => {
    const broken = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
      removeItem: () => { throw new Error('blocked') }
    }
    expect(() => syncSplashAvatar({ enabled: true, signedOut: false, profile: { avatar_url: URL_A } }, broken)).not.toThrow()
  })
})

describe('the splash template mirror', () => {
  const html = readFileSync(resolve(process.cwd(), 'app/spa-loading-template.html'), 'utf8')

  it('reads the same key, behind the same tier', () => {
    expect(html).toContain(`localStorage.getItem('${SPLASH_AVATAR_KEY}')`)
    expect(FEATURE_TIER.splashAvatar).toBe('supporter')
    expect(html).toContain('prefs?.splashAvatar === true && affords(RANK.supporter)')
  })

  it('applies the same URL check as isSafeAvatarUrl', () => {
    const src = isSafeAvatarUrl.toString()
    for (const re of ['/^https:\\/\\/[^\\s"\'<>]+$/i', '/^\\/(?!\\/)[^\\s"\'<>]*$/']) {
      expect([re, html.includes(re)]).toEqual([re, true])
      expect([re, src.includes(re)]).toEqual([re, true])
    }
  })
})
