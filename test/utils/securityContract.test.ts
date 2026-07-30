// @vitest-environment node
//
// The pure rules both ends of the security surface apply. These matter because the
// browser and the server each run this code independently: if normalization drifts,
// a country the panel shows as trusted stops matching the one the guard compares
// against, and a recovery code someone copied stops hashing to the row that holds it.

import { describe, it, expect } from 'vitest'
import {
  countryAllowed,
  formatRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  isRecoveryCodeShape,
  MAX_ALLOWED_COUNTRIES,
  normalizeCountryCode,
  normalizeCountryList,
  normalizeRecoveryCode,
  RECOVERY_ALPHABET,
  RECOVERY_CODE_COUNT,
  RECOVERY_CODE_LEN,
  isSecurityEventKind,
  EVENT_SEVERITY,
  EVENT_ICONS,
  SECURITY_EVENT_KINDS
} from '~/utils/security/securityContract'

describe('country codes', () => {
  it('accepts ISO alpha-2 in any casing and rejects everything else', () => {
    expect(normalizeCountryCode('es')).toBe('ES')
    expect(normalizeCountryCode(' Us ')).toBe('US')
    expect(normalizeCountryCode('ESP')).toBeNull()
    expect(normalizeCountryCode('1')).toBeNull()
    expect(normalizeCountryCode(null)).toBeNull()
    expect(normalizeCountryCode(42)).toBeNull()
  })

  it('rejects the CDN placeholders for an address it will not place', () => {
    // Trusting these would trust every unplaceable address at once.
    expect(normalizeCountryCode('XX')).toBeNull()
    expect(normalizeCountryCode('T1')).toBeNull()
  })

  it('normalizes a requested list to a stable, deduplicated, capped set', () => {
    expect(normalizeCountryList(['us', 'ES', 'us', 'nope', 'XX'])).toEqual(['ES', 'US'])
    expect(normalizeCountryList('ES')).toEqual([])
    const many = Array.from({ length: 40 }, (_, i) =>
      String.fromCharCode(65 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26))
    )
    expect(normalizeCountryList(many)).toHaveLength(MAX_ALLOWED_COUNTRIES)
  })

  it('sorts so an unchanged policy compares equal regardless of input order', () => {
    expect(normalizeCountryList(['US', 'ES']).join()).toBe(normalizeCountryList(['ES', 'US']).join())
  })
})

describe('the location guard matcher', () => {
  it('allows everything when the list is empty (the guard is off)', () => {
    expect(countryAllowed('CN', [])).toBe(true)
    expect(countryAllowed(null, [])).toBe(true)
  })

  it('allows only listed countries once armed', () => {
    expect(countryAllowed('ES', ['ES', 'US'])).toBe(true)
    expect(countryAllowed('es', ['ES', 'US'])).toBe(true)
    expect(countryAllowed('FR', ['ES', 'US'])).toBe(false)
  })

  it('FAILS OPEN on an address the edge could not place', () => {
    // A VPN, a corporate proxy or a dev machine with no CDN in front is not
    // evidence of an intruder — refusing them would lock people out of their own
    // accounts. Documented behaviour, not an oversight.
    expect(countryAllowed(null, ['ES'])).toBe(true)
    expect(countryAllowed('XX', ['ES'])).toBe(true)
    expect(countryAllowed('T1', ['ES'])).toBe(true)
  })
})

describe('recovery codes', () => {
  it('generates full-entropy codes from the unambiguous alphabet', () => {
    const codes = generateRecoveryCodes()
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT)
    for (const code of codes) {
      expect(code).toHaveLength(RECOVERY_CODE_LEN)
      for (const ch of code) expect(RECOVERY_ALPHABET).toContain(ch)
    }
    // 50 bits each — a repeat inside one batch would mean the RNG is broken.
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('normalizes the characters people actually mistype', () => {
    // O→0, I/L→1, U→V, and formatting is ignored entirely.
    expect(normalizeRecoveryCode('abcde-fghij')).toBe('ABCDE-FGH1J'.replace('-', ''))
    expect(normalizeRecoveryCode('O0I1L')).toBe('00111')
    expect(normalizeRecoveryCode('  a b c  ')).toBe('ABC')
    expect(normalizeRecoveryCode(null)).toBe('')
  })

  it('accepts a code in either spelling and rejects the wrong length', () => {
    const [code] = generateRecoveryCodes(1)
    expect(isRecoveryCodeShape(code)).toBe(true)
    expect(isRecoveryCodeShape(formatRecoveryCode(code!))).toBe(true)
    expect(isRecoveryCodeShape(code!.toLowerCase())).toBe(true)
    expect(isRecoveryCodeShape('SHORT')).toBe(false)
    expect(isRecoveryCodeShape(123)).toBe(false)
  })

  it('hashes the NORMALIZED form, so the display spelling still matches the row', () => {
    const [code] = generateRecoveryCodes(1)
    return Promise.all([
      hashRecoveryCode(code!),
      hashRecoveryCode(formatRecoveryCode(code!)),
      hashRecoveryCode(code!.toLowerCase())
    ]).then(([a, b, c]) => {
      expect(a).toMatch(/^[0-9a-f]{64}$/)
      expect(b).toBe(a)
      expect(c).toBe(a)
    })
  })

  it('formats for reading without changing what it hashes to', () => {
    const [code] = generateRecoveryCodes(1)
    const pretty = formatRecoveryCode(code!)
    expect(pretty).toHaveLength(RECOVERY_CODE_LEN + 1)
    expect(pretty[5]).toBe('-')
    expect(normalizeRecoveryCode(pretty)).toBe(code)
  })
})

describe('security event kinds', () => {
  it('rejects anything outside the closed set', () => {
    expect(isSecurityEventKind('new_device')).toBe(true)
    expect(isSecurityEventKind('made_up')).toBe(false)
    expect(isSecurityEventKind(null)).toBe(false)
  })

  it('gives every kind a severity and an icon', () => {
    // A missing entry would render a security panel with a blank row.
    for (const kind of SECURITY_EVENT_KINDS) {
      expect(EVENT_SEVERITY[kind]).toBeDefined()
      expect(EVENT_ICONS[kind]).toMatch(/^i-lucide-/)
    }
  })

  it('treats losing a factor as the most serious thing that can happen', () => {
    expect(EVENT_SEVERITY.mfa_disabled).toBe('critical')
    expect(EVENT_SEVERITY.mfa_recovered).toBe('critical')
  })
})
