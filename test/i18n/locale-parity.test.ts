// @vitest-environment node
// Guards the EN/ES i18n pilot against silent drift: every translation key present
// in the source locale (en) must exist in every other locale and vice-versa, so a
// new string added to one file but not the other fails CI instead of rendering a
// raw key path at runtime.
import { describe, it, expect } from 'vitest'
import en from '@@/i18n/locales/en.json'
import es from '@@/i18n/locales/es.json'

type Json = { [k: string]: unknown }

/** All dot-joined leaf key paths in a nested message object. */
function leafKeys(obj: Json, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k
    return v && typeof v === 'object' && !Array.isArray(v)
      ? leafKeys(v as Json, path)
      : [path]
  })
}

describe('i18n locale parity', () => {
  const enKeys = leafKeys(en as Json).sort()
  const esKeys = leafKeys(es as Json).sort()

  it('es has every key en has (no missing translations)', () => {
    const missing = enKeys.filter((k) => !esKeys.includes(k))
    expect(missing).toEqual([])
  })

  it('en has every key es has (no orphaned translations)', () => {
    const orphaned = esKeys.filter((k) => !enKeys.includes(k))
    expect(orphaned).toEqual([])
  })
})
