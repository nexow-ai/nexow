export const LOCALE_NAMESPACES = [
  'common',
  'header',
  'screens',
  'workspaces',
  'settings',
  'library',
  'themes',
  'copilot',
  'links',
  'widget',
  'connections',
  'account',
  'community',
  'collab',
  'marketplace',
  'dock',
  'kwami',
  'monitor',
  'release',
  'tips',
  'native',
  'phones',
  'files',
  'dao'
] as const

export type LocaleNamespace = (typeof LOCALE_NAMESPACES)[number]

/** Paths relative to i18n/locales/ for @nuxtjs/i18n `locales[].files`. */
export function localeFiles(code: string): string[] {
  return LOCALE_NAMESPACES.map((ns) => `${code}/${ns}.json`)
}

/** The one locale compiled into the build. Every other locale is a static JSON file
 *  (modules/remote-locales.ts) downloaded the first time someone switches to it: each
 *  bundled locale is precompiled into the client, SSR and Nitro bundles, and with all
 *  seven bundled the Worker build ran out of a 12 GB heap. */
export const BUNDLED_LOCALE = 'en'

/** Every UI language, in picker order. `name` is the language's own name. */
export const APP_LOCALES = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'pt', name: 'Português' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'zh', name: '中文' },
  { code: 'ja', name: '日本語' }
] as const

export type AppLocaleCode = (typeof APP_LOCALES)[number]['code']

/** The locales served as downloadable JSON instead of bundled. */
export const REMOTE_LOCALES = APP_LOCALES
  .map((l) => l.code)
  .filter((code) => code !== BUNDLED_LOCALE)
