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
