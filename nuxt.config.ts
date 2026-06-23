// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: ['@nuxt/ui', '@nuxt/fonts'],
  css: ['~/assets/css/main.css'],
  // Keep flat component names even when files are grouped into subfolders
  // (e.g. components/ui/SegmentedControl.vue -> <SegmentedControl>).
  components: [{ path: '~/components', pathPrefix: false }],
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
