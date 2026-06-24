// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: ['@nuxt/ui', '@nuxt/fonts', '@nuxtjs/i18n'],
  css: ['~/assets/css/main.css'],
  // Keep flat component names even when files are grouped into subfolders
  // (e.g. components/ui/SegmentedControl.vue -> <SegmentedControl>).
  components: [{ path: '~/components', pathPrefix: false }],
  // i18n: greenfield, no route prefixes (the app is a single screen). Locale
  // files live in i18n/locales/*.json; the chosen language persists in a cookie
  // and is switched from Settings → General.
  i18n: {
    strategy: 'no_prefix',
    defaultLocale: 'en',
    locales: [
      { code: 'en', name: 'English', file: 'en.json' },
      { code: 'es', name: 'Español', file: 'es.json' }
    ],
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'nexow-locale',
      redirectOn: 'root'
    }
  },
  // Client-rendered SPA (all UI state lives in the browser), but Nitro server
  // routes still run — used to proxy AI codegen so the Anthropic key stays
  // server-side. Deployment therefore needs a Node/serverless host.
  ssr: false,
  runtimeConfig: {
    // Override with NUXT_ANTHROPIC_API_KEY in the environment.
    anthropicApiKey: ''
  },
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  app: {
    head: {
      title: 'Nexow — Dashboards',
      link: [
        { rel: 'icon', type: 'image/png', href: '/favicon.png' }
      ],
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' }
      ]
    }
  },
  vite: {
    optimizeDeps: {
      include: [
        '@codemirror/commands',
        '@codemirror/lang-javascript',
        '@codemirror/state',
        '@codemirror/theme-one-dark',
        '@codemirror/view',
        '@vue/devtools-core',
        '@vue/devtools-kit',
        'codemirror',
        'idb',
        'shiki'
      ]
    }
  }
})
