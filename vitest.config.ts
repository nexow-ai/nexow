import { fileURLToPath } from 'node:url'
import { defineVitestConfig } from '@nuxt/test-utils/config'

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
