import { fileURLToPath } from 'node:url'
import { defineVitestConfig } from '@nuxt/test-utils/config'

// The @nuxtjs/supabase module reads these at config/build time and its client
// plugin throws at app init if the URL/key are absent — which aborts the whole
// plugin chain in the nuxt test environment (i18n then never registers `$t`,
// breaking every component suite). The test env doesn't load `.env`, so seed
// dummy values here in module scope (evaluated before Nuxt is configured). No
// network is made at client construction, so any non-empty pair works.
process.env.SUPABASE_URL ||= 'http://localhost:54321'
process.env.SUPABASE_PUBLISHABLE_KEY ||= 'test-publishable-key'
process.env.NUXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321'
process.env.NUXT_PUBLIC_SUPABASE_KEY ||= 'test-publishable-key'

// `~`/`@` → app srcDir, `~~`/`@@` → project root, matching Nuxt 4's aliases.
// Declared at the base level so files that opt into `// @vitest-environment node`
// can still resolve `~/utils/...` imports without the Nuxt environment.
const app = fileURLToPath(new URL('./app', import.meta.url))
const root = fileURLToPath(new URL('.', import.meta.url))

// Default environment is `nuxt`, so component/composable tests get Nuxt
// auto-imports (useState, ref, computed), the `~`/`#` aliases, and a DOM.
// Pure-logic test files (geometry, contract, providers) opt out for speed with
// a `// @vitest-environment node` docblock at the top of the file.
export default defineVitestConfig({
  resolve: {
    alias: { '~': app, '@': app, '~~': root, '@@': root }
  },
  test: {
    environment: 'nuxt',
    environmentOptions: {
      nuxt: {
        domEnvironment: 'happy-dom'
      }
    },
    // Also expose the seeded Supabase vars to the worker runtime (see the
    // module-scope process.env defaults above for why).
    env: {
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
      NUXT_PUBLIC_SUPABASE_URL: process.env.NUXT_PUBLIC_SUPABASE_URL,
      NUXT_PUBLIC_SUPABASE_KEY: process.env.NUXT_PUBLIC_SUPABASE_KEY
    },
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.{test,spec}.ts'],
    // The first Nuxt-environment mount pays a one-time Vite compile cost; give
    // mounts generous headroom so cold starts don't flake.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['app/**', 'server/**'],
      exclude: [
        '**/*.d.ts',
        '.nuxt/**',
        '.output/**'
      ]
    }
  }
})
