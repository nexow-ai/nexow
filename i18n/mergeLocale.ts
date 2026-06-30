import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCALE_NAMESPACES } from './locale-manifest'

type Json = Record<string, unknown>

/** Shallow-merge all namespace JSON files for a locale (matches @nuxtjs/i18n runtime merge). */
export function mergeLocale(code: string, baseDir = join(process.cwd(), 'i18n/locales')): Json {
  return LOCALE_NAMESPACES.reduce<Json>((acc, ns) => {
    const path = join(baseDir, code, `${ns}.json`)
    const chunk = JSON.parse(readFileSync(path, 'utf-8')) as Json
    return { ...acc, ...chunk }
  }, {})
}
