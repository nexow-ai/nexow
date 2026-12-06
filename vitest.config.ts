import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { defineVitestConfig } from '@nuxt/test-utils/config'

// The @nuxtjs/supabase module reads NUXT_PUBLIC_SUPABASE_* at config/build time
// and its client plugin throws at app init if the URL/key are absent — which
// aborts the whole plugin chain in the nuxt test environment (i18n then never
// registers `$t`, breaking every component suite). The test env doesn't load
// `.env`, so seed dummy values here in module scope (evaluated before Nuxt is
// configured). No network is made at client construction, so any non-empty pair
// works.
process.env.NUXT_PUBLIC_SUPABASE_URL ||= 'http://localhost:54321'
process.env.NUXT_PUBLIC_SUPABASE_KEY ||= 'test-publishable-key'

// `~`/`@` → app srcDir, `~~`/`@@` → project root, matching Nuxt 4's aliases.
// Declared at the base level so files that opt into `// @vitest-environment node`
// can still resolve `~/utils/...` imports without the Nuxt environment.
const app = fileURLToPath(new URL('./app', import.meta.url))
const root = fileURLToPath(new URL('.', import.meta.url))

// @vue/test-utils must load as ESM, through Vite, or NOTHING EVER RE-RENDERS.
//
// Its package exports list the `node` condition FIRST → in Node (Vitest) it resolves to
// dist/vue-test-utils.cjs.js, whose `require('vue')` pulls the CJS Vue build. That is a
// SECOND Vue instance beside the ESM `vue` that Vite hands the app and the test file.
// The two reactivity systems never talk: a component's render effect subscribes in one
// while `ref.value = x` notifies the other. Everything else still works — events fire,
// state updates, $forceUpdate() repaints — so the DOM just silently freezes at its first
// render, and every `expect(wrapper.text())` after a state change reads a stale DOM.
// (It also produced the Nuxt UI "cannot read 'ce'" mount crashes.)
//
// Pointing the alias at the esm-bundler build makes VTU go through Vite, so its
// `import 'vue'` dedupes onto the one shared instance. `dedupe` keeps it that way.
const vtuDir = dirname(createRequire(import.meta.url).resolve('@vue/test-utils/package.json'))
const vueTestUtils = join(vtuDir, 'dist/vue-test-utils.esm-bundler.mjs')

// Default environment is `nuxt`, so component/composable tests get Nuxt
// auto-imports (useState, ref, computed), the `~`/`#` aliases, and a DOM.
// Pure-logic test files (geometry, contract, providers) opt out for speed with
// a `// @vitest-environment node` docblock at the top of the file.
// `#supabase/server` is a Nuxt-module alias (see .nuxt/tsconfig.server.json) that a
// `// @vitest-environment node` file can't resolve on its own. Point it at the same
// @nuxtjs/supabase runtime module Nuxt maps it to, so node tests of server routes
// that import it can load (and vi.mock) it.
const supabaseServer = fileURLToPath(
  new URL('./node_modules/@nuxtjs/supabase/dist/runtime/server/services/index.js', import.meta.url)
)
const vitestQuietBoot = fileURLToPath(new URL('./test/nuxtVitestQuietBoot.module.ts', import.meta.url))
// `#nexow-widget-apps-prelude` is a Nitro virtual module (nuxt.config.ts) that inlines
// the widget-app prelude sources for the Workers for Platforms engine. There is no
// Nitro here, so point it at a shim that reads the same files from disk.
const widgetAppsPrelude = fileURLToPath(new URL('./test/widgetApps/preludeVirtual.ts', import.meta.url))
// Windows rejects the pseudo file URL @vite-pwa/nuxt mints for this virtual
// module (`file:///@vite-plugin-pwa/...`). Point it at a stub so nuxt-environment
// suites can load on Windows (#197 §3); tests never need a real service worker.
const pwaRegisterStub = fileURLToPath(new URL('./test/pwaRegisterStub.ts', import.meta.url))

export default defineVitestConfig({
  resolve: {
    alias: {
      '~': app,
      '@': app,
      '~~': root,
      '@@': root,
      '#shared': join(root, 'shared'),
      '@vue/test-utils': vueTestUtils,
      '#supabase/server': supabaseServer,
      '#nexow-widget-apps-prelude': widgetAppsPrelude,
      'virtual:pwa-register/vue': pwaRegisterStub
    },
    dedupe: ['vue', '@vue/runtime-core', '@vue/runtime-dom', '@vue/reactivity', '@vue/shared']
  },
  test: {
    environment: 'nuxt',
    environmentOptions: {
      nuxt: {
        domEnvironment: 'happy-dom',
        overrides: {
          modules: [vitestQuietBoot]
        }
      }
    },
    // Also expose the seeded Supabase vars to the worker runtime (see the
    // module-scope process.env defaults above for why).
    env: {
      NUXT_PUBLIC_SUPABASE_URL: process.env.NUXT_PUBLIC_SUPABASE_URL,
      NUXT_PUBLIC_SUPABASE_KEY: process.env.NUXT_PUBLIC_SUPABASE_KEY
    },
    setupFiles: ['./test/setup.ts'],
    include: ['test/**/*.{test,spec}.ts'],
    // …and it must be INLINED, not just aliased. Vitest externalizes node_modules by
    // default, so an externalized VTU is loaded by Node, which resolves its `import 'vue'`
    // through Node — a different instance from Vite's. Inlining routes VTU (and the Nuxt
    // wrapper that re-exports it) through Vite, so every `vue` import dedupes onto one.
    server: {
      deps: {
        inline: ['@vue/test-utils', '@nuxt/test-utils']
      }
    },
    // The first Nuxt-environment mount pays a one-time Vite compile cost; give
    // mounts generous headroom so cold starts don't flake.
    //
    // hookTimeout covers @nuxt/test-utils' `setupNuxt()` beforeAll. Running the full
    // suite boots that environment in many workers at once, and under that contention a
    // cold start blows 30s — surfacing as files that FAIL TO COLLECT ("Hook timed out"),
    // with a different, load-dependent set each run, while every one of them passes when
    // run alone. It is starvation, not a hang, so give it real headroom.
    //
    // Raised 120s → 240s after the cloud-default rewrite: the app graph a nuxt-env
    // boot transforms grew to ~120s COLD EVEN ALONE on a mid-range machine (measured:
    // a passing component suite = 122s solo, transform-dominated), so the unluckiest
    // few files in a full run sat exactly on the old cliff and failed to collect
    // deterministically. Same starvation class, bigger graph.
    testTimeout: 30_000,
    hookTimeout: 240_000,
    onConsoleLog(log) {
      if (log.includes('<Suspense> is an experimental feature')) return false
    },
    coverage: {
      provider: 'v8',
      include: ['app/**', 'server/**'],
      exclude: [
        '**/*.d.ts',
        '**/*.md',
        '**/*.html',
        '.nuxt/**',
        '.output/**'
      ],
      // Write the report even when a test fails. Without this a single red test
      // discards the whole run's numbers, which is exactly when you want them.
      reportOnFailure: true,
      /**
       * A RATCHET, not a target.
       *
       * Measured 2026-08-02: 67.55 / 58.53 / 62.35 / 69.78, up from 53.95 / 44.99 /
       * 48.32 / 56.31 two days before — test/** joined the typecheck, the billing
       * surface, the cron sweeps, the sealed-credential routes, the public
       * snapshots, push and the widget queue routes went from 0% to 95–100%, and
       * every composable plus a third of the component tree gained a suite.
       *
       * The margin below that measurement is
       * deliberate: v8 drifts slightly run to run, and newly added SOURCE dilutes the
       * ratio until its tests land, so a floor set flush against the last reading
       * turns red for reasons that are not a regression.
       *
       * Raise it after a clean `bun run test:coverage`: take the reported totals,
       * round DOWN a couple of points, and commit that. Never lower it to make a red
       * build pass — that is the one move that turns a ratchet back into a suggestion.
       *
       * Last raised 2026-12-06 from CI's merged report on #382 (the full suite):
       * 68.91 / 61.65 / 66.41 / 72.00.
       */
      thresholds: {
        statements: 66,
        branches: 59,
        functions: 64,
        lines: 70,
        /**
         * Per-area ratchets for the surfaces where a regression costs the most —
         * money, the widget sandbox, and the host side of the widget bridge.
         * Measured 2026-11-12 from ONLY the suites that exercise them (37 files):
         *   billing 98.2 / 96.8 / 95.4 / 90.4   sandbox 76.4 / 68.6 / 56.3 / 71.8
         *   bridge  54.2 / 51.5 / 51.3 / 37.8   (lines / statements / functions / branches)
         * The full suite can only cover more, so these hold for it too. Same rule as
         * the global floor: raise after a clean run, never lower to go green. The
         * bridge floor is low because its coverage is (bridgeRoomWallet.ts ~10%);
         * that is the next suite worth writing.
         *
         * A CI shard runs a slice of the suite, so most of these files read 0% in
         * any one shard: COVERAGE_SLICE (set by the shard step in ci.yml) drops the
         * per-area floors there; the merged report applies them.
         */
        ...(process.env.COVERAGE_SLICE
          ? {}
          : {
              'server/{api,utils}/billing/**': { lines: 96, statements: 94, functions: 93, branches: 88 },
              'app/widgets/sandbox{.ts,/**}': { lines: 74, statements: 66, functions: 54, branches: 69 },
              'app/{composables/widgets/useWidgetBridge.ts,widgets/bridge/**}': { lines: 52, statements: 49, functions: 49, branches: 35 }
            })
      }
    }
  }
})
