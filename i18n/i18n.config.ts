// Runtime vue-i18n options (@nuxtjs/i18n picks this file up from i18n/ by name).
//
// en and es are kept in strict key parity (test/i18n/locale-parity.test.ts). The
// machine-translated locales (pt, fr, de, zh, ja) may lag behind new keys, and a
// missing key there must render the English string, not the raw key path.
// @nuxtjs/i18n defaults fallbackLocale to `false`, so it is set explicitly.
export default defineI18nConfig(() => ({
  fallbackLocale: 'en',
  // Falling back is expected for the lagging locales; don't warn on every key.
  fallbackWarn: false
}))
