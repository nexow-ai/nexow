// UI locale code → BCP-47 tag for browser engines that want a region (speech
// recognition, speech synthesis). Pure; the UI locales are registered in
// nuxt.config.ts `i18n.locales`. An unknown code falls back to US English.

const BCP47: Record<string, string> = {
  en: 'en-US',
  es: 'es-ES',
  pt: 'pt-BR',
  fr: 'fr-FR',
  de: 'de-DE',
  it: 'it-IT',
  zh: 'zh-CN',
  ja: 'ja-JP'
}

/** Two-letter language of a locale string ('pt-BR' → 'pt', 'ZH' → 'zh'). */
export function baseLanguage(locale: string): string {
  return (locale || 'en').slice(0, 2).toLowerCase()
}

export function localeBcp47(locale: string): string {
  return BCP47[baseLanguage(locale)] ?? 'en-US'
}
