import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import pkg from './package.json'
import { APP_LOCALES, BUNDLED_LOCALE, localeFiles } from './i18n/locale-manifest'
import { parseChangelogHighlights } from './app/utils/parseChangelog'
import { guardedMobileShellHealthPrelude } from './app/widgets/mobileShellHealth'

const changelog = readFileSync(new URL('./CHANGELOG.md', import.meta.url), 'utf8')
const releaseHighlights = parseChangelogHighlights(changelog, pkg.version)

// `nuxt dev` argv contains `dev`; `nuxt build` / `nuxt prepare` / typecheck do not.
// Local scheduled sweeps cannot run without NUXT_SUPABASE_SECRET_KEY and they still
// import the copilot/agent/widget runners every minute. Skip the cron map unless
// someone explicitly opts back in with NUXT_DEV_TASKS=1.
// `nuxt dev` evaluates this file in a forked child (@nuxt/cli's dev/index.mjs) whose argv has
// no 'dev', so argv alone missed it and every local dev server ran the cron map against the
// shared (hosted) database. The child does carry NODE_ENV=development.
const isNuxtDev = process.argv.includes('dev') || process.env.NODE_ENV === 'development'
const enableScheduledTasks = !isNuxtDev || process.env.NUXT_DEV_TASKS === '1'

// Fallback precache revision for the '/' SPA shell (see pwa.workbox.additionalManifestEntries).
// The shell is normally prerendered to index.html and hashed by workbox itself; this only
// applies when it was not emitted as a file (it then can't be hashed, so we supply a version). It must change on every DEPLOY (the shell
// carries the hashed <script> tags of the current bundle), but it must be STABLE for a
// given source state: the previous `Date.now()` suffix made every build — even a no-op
// rebuild — mint a byte-different sw.js, so every deploy forced an update cycle on
// every installed client. Version + commit hash changes exactly when the source does.
const gitRef = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
  } catch {
    return '' // no git in the build environment — version alone still versions releases
  }
})()
const shellRevision = gitRef ? `${pkg.version}-${gitRef}` : pkg.version

/** One built-in example's lazily-read content file (`starter/<folder>/<slug>/<file>?raw`)
 *  — see app/onboarding/starterPackFiles.ts. Group 1 is the slug. Used to give each
 *  example its own chunk (manualChunks below). */
const STARTER_CONTENT_RE = /(?:^|\/)starter\/(?:widgets|templates)\/([a-z0-9-]+)\/[^/?]+\?raw$/
/** The chunk files those examples are emitted as (see chunkFileNames below). */
const STARTER_CHUNK_FILE_RE = /(?:^|\/)starter\/starter-[a-z0-9-]+\.[^/]+\.js$/

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: [
    '@nuxt/eslint',
    '@nuxt/ui',
    '@nuxt/fonts',
    '@nuxtjs/i18n',
    '@vite-pwa/nuxt',
    '@nuxtjs/supabase',
    // @nuxtjs/supabase copies module clientOptions into public runtimeConfig.
    // Nuxt can hand those options over as proxies; in Vitest's Nuxt environment
    // the Vite builder also re-proxies runtimeConfig before @nuxt/test-utils
    // clones it with structuredClone(), which rejects proxies before tests run.
    (_inlineOptions, nuxt) => {
      type SupabasePublicConfig = { clientOptions?: { auth?: unknown } }

      function normalizeSupabaseRuntimeConfig() {
        const supabase = (nuxt.options.runtimeConfig.public as Record<string, unknown>).supabase as SupabasePublicConfig | undefined
        const auth = supabase?.clientOptions?.auth

        if (!auth || typeof auth !== 'object' || Array.isArray(auth)) return

        supabase.clientOptions!.auth = JSON.parse(JSON.stringify(auth)) as Record<string, unknown>
      }

      nuxt.hook('modules:done', normalizeSupabaseRuntimeConfig)
      nuxt.hook('vite:configResolved', () => {
        if (!nuxt.options.test) return

        normalizeSupabaseRuntimeConfig()
        nuxt.options.runtimeConfig = JSON.parse(JSON.stringify(nuxt.options.runtimeConfig))
      })
    },
    // Fail a production build LOUDLY when the Supabase client config is empty.
    // Because ssr:false inlines runtimeConfig.public at BUILD time, an empty
    // url/key ships a bundle where @nuxtjs/supabase's enforce:'pre' client plugin
    // throws on boot (createBrowserClient requires both). A throw in that non-parallel
    // pre-plugin aborts Nuxt's ENTIRE plugin chain — i18n never installs — so every
    // component white-screens with "Need to install with `app.use`" and the app 500s.
    // Catching it here turns that silent runtime meltdown into an obvious build error.
    (_inlineOptions, nuxt) => {
      nuxt.hook('build:before', () => {
        if (nuxt.options.dev) return
        // Only guard real production bundles. `nuxt prepare` (postinstall) and
        // `nuxt typecheck` (CI) also hit build:before but do not ship a client
        // bundle — requiring Supabase vars there breaks install/CI when `.env`
        // is absent.
        if (!process.argv.includes('build')) return
        const sb = (nuxt.options.runtimeConfig.public as Record<string, { url?: string, key?: string }>).supabase
        if (!sb?.url || !sb?.key) {
          throw new Error(
            '[nexow] Supabase client config is empty at build time. Set NUXT_PUBLIC_SUPABASE_URL and '
            + 'NUXT_PUBLIC_SUPABASE_KEY in the BUILD environment (Cloudflare/CI vars too) — '
            + 'ssr:false inlines them into the client bundle. Without them the app '
            + 'white-screens on boot (@nuxtjs/supabase pre-plugin throws → aborts i18n + all plugins).'
          )
        }
      })
    }
  ],
  css: ['~/assets/css/main.css'],
  // Path-prefixed component names: the folder a component lives in becomes part
  // of its auto-import name (e.g. components/ui/SegmentedControl.vue ->
  // <UiSegmentedControl>, components/dashboard/WidgetBox.vue -> <DashboardWidgetBox>).
  // This is Nuxt's default; folders namespace components and keep call sites
  // self-documenting about where a component comes from.
  components: ['~/components'],
  // Composables are grouped into domain subfolders (codegen/, widgets/,
  // links/, connections/, etc.). Nuxt only auto-scans the top level of
  // composables/ by default, so opt into nested scanning. Call-site ergonomics
  // are unchanged — useFoo() still resolves regardless of which folder it's in.
  imports: {
    dirs: ['~/composables/**']
  },
  // Exclude editor/tooling atomic-save temp files (e.g. `useFoo.ts.tmp.<pid>.<hash>`)
  // from Nuxt's scanning + dev watcher. These appear and vanish mid-write; when
  // unimport's export scan races one it throws ENOENT and leaves the auto-import
  // registry incomplete, which surfaces as intermittent "useX is not defined"
  // runtime errors (e.g. useDashboards / useColorMode) until a full restart.
  ignore: ['**/*.tmp', '**/*.tmp.*'],
  // i18n: greenfield, no route prefixes (the app is a single screen). Locale
  // files live in i18n/locales/{code}/*.json (one file per namespace); v10
  // lazy-loads the active locale on startup and others on switch. Language
  // persists in a cookie and is switched from Settings → General. en/es are kept
  // in strict key parity; pt/fr/de/zh/ja are machine translations that may lag,
  // falling back to en per key (i18n/i18n.config.ts, i18n/README.md).
  i18n: {
    langDir: 'locales',
    strategy: 'no_prefix',
    defaultLocale: 'en',
    // Only BUNDLED_LOCALE (en) is compiled in. The others point at an empty
    // placeholder (the module requires a file per locale) so detection, the cookie and
    // the pickers know them; their real messages are downloaded on demand
    // (modules/remote-locales).
    locales: APP_LOCALES.map(l => ({
      code: l.code,
      name: l.name,
      files: l.code === BUNDLED_LOCALE ? localeFiles(l.code) : ['remote.json']
    })),
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'nexow-locale',
      redirectOn: 'root'
    }
  },
  // Supabase powers accounts / auth / profiles and cloud sync. The module
  // auto-reads NUXT_PUBLIC_SUPABASE_URL + NUXT_PUBLIC_SUPABASE_KEY (client, inlined
  // at build since ssr:false) and NUXT_SUPABASE_SECRET_KEY (server-only service
  // role). We set only what differs from defaults:
  //  - redirect:false — this app is a single canvas page (no pages router / no
  //    <NuxtPage>), so the module's global auth-redirect middleware + /confirm page
  //    aren't used. OAuth + email links land on '/?code=…' and the browser client
  //    completes the PKCE exchange in place via detectSessionInUrl.
  supabase: {
    redirect: false,
    clientOptions: {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true
      }
    }
  },
  // Universal rendering is enabled so public username pages (`/<username>`) ship
  // real HTML for SEO/GEO. The dashboard itself remains a client-rendered app via
  // routeRules below because its workspace state is browser-local and highly interactive.
  ssr: true,
  // The boot splash (app/spa-loading-template.html) covers the cold boot.
  // NUXT_NO_SPLASH=1 leaves it out so the app renders straight into #__nuxt
  // (splash.client.ts no-ops without #nexow-splash) — for comparison builds only.
  ...(process.env.NUXT_NO_SPLASH ? { spaLoadingTemplate: false } : {}),
  // Nuxt's generated tsconfig.app.json includes `test/nuxt/**` — a default that
  // matches nothing here, because this repo's suite lives in `test/**`. Without
  // this, `nuxt typecheck` skips every test file and mock shapes drift silently
  // while CI stays green. The path is relative to `.nuxt/`, where the generated
  // tsconfig lives, and `defu` merges it into the generated include list.
  //
  // Server files reached from a test (`~~/server/api/...`) type-check fine in the
  // app program: `.nuxt/nuxt.d.ts` already references `types/nitro.d.ts`, so the
  // Nitro auto-import globals (defineEventHandler, createError, …) are declared.
  typescript: {
    tsConfig: {
      include: ['../test/**/*']
    }
  },
  routeRules: {
    '/embed/mobile-plans': { headers: { 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "frame-src 'none'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' } },

    // These responses contain bearer-authenticated bootstrap state. Cache the
    // static runtime assets, never a private page or mobile API response.
    '/embed/**': { headers: { 'cache-control': 'private, no-store' } },
    '/api/mobile/**': { headers: { 'cache-control': 'private, no-store' } },
    // A cached generic page must not hydrate Nuxt's SSR payload.path=__shell
    // over the real widget URL, which native validates before every data call.
    '/embed/mobile/__shell': { ssr: false },
    // Baseline security headers on every response the worker serves.
    //
    // FRAMING. Nothing here is meant to be embedded by another site, and almost
    // every destructive action in the app is one click behind a modal — the order
    // confirmation, privacy-mode activation, revoke/remove in Devices and
    // Security, wallet connect. Without frame-ancestors any page on the internet
    // could stack an invisible copy of the app under its own UI and harvest those
    // clicks. It is also the backstop for the web-embed rule in
    // app/widgets/embedMedia.ts (isAppOrigin): a WEB_SANDBOX frame carries
    // `allow-same-origin`, so an app-origin target would not be sandboxed from us
    // at all. That is refused at the source; this makes the browser refuse it too.
    // X-Frame-Options repeats it for anything that still predates CSP2.
    //
    // The CSP deliberately carries ONLY frame-ancestors. A srcdoc iframe INHERITS
    // the embedding document's CSP, so a script-src/default-src here would be
    // inherited by every widget sandbox (app/widgets/sandbox.ts ships its own,
    // deliberately tighter policy in the srcdoc's own meta tag) and would break
    // generated widget code. Sandbox policy belongs there, not here.
    '/**': {
      headers: {
        'content-security-policy': "frame-ancestors 'none'",
        'x-frame-options': 'DENY',
        // Stop a text/plain or user-supplied upload being re-interpreted as HTML
        // or script because a sniffer liked the look of its bytes.
        'x-content-type-options': 'nosniff',
        // Never leak a full path (which carries ids: ?market=, ?collab=, /r/<id>) to a
        // third-party host in a Referer.
        'referrer-policy': 'strict-origin-when-cross-origin'
      }
    },
    // The dashboard shell is prerendered to a static index.html at BUILD time. Left to the
    // worker it was a full server-side Nuxt app creation (every non-client plugin, i18n,
    // UI) on EVERY request just to emit an empty <div id=__nuxt> — measured on prod at
    // 0.6-1.0 s TTFB against ~70 ms for any static asset. The shell is identical for every
    // visitor (public runtime config is inlined at build anyway), so a static file serves
    // it from the edge. A static file never reaches the worker, but Nitro turns the '/**'
    // headers above into the build's _headers file, so the framing headers still apply.
    '/': { ssr: false, prerender: true },
    // The Marketplace page folded into the widgets page's Marketplace tab (2026-12-06).
    '/marketplace': { redirect: '/widgets/marketplace' },
    '/marketplace/**': { redirect: '/widgets/marketplace' },
    // The share target is a signed-in, client-only flow (session + boards live
    // in the browser) and it must render identically whether the shell came
    // from the worker or the service worker's cached '/'.
    '/share': { ssr: false },
    '/docs/oauth/consent': { ssr: false, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY' } },
    '/widget-install': { ssr: false, headers: { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } },
    // Client-only: a server render would put the session state into HTML the app's service
    // worker then caches, and the static shell is what makes a launch instant.
    '/widget-app/**': { ssr: false, headers: { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' } },
    '/api/widget-app/**': { headers: { 'cache-control': 'private, no-store' } },
    // A widget sent privately to one person (0156). Client-only for the same
    // reasons as /share — it only ever renders through the viewer's own session,
    // so there is nothing a server render could show — and never indexed: the
    // row behind it is readable by its sender and recipient only. robots.txt
    // disallows /ws/ and the sitemap leaves it out; this is the response-level
    // belt for crawlers that ignore both.
    '/ws/**': { ssr: false, headers: { 'x-robots-tag': 'noindex, nofollow' } }
  },
  // Disable server source maps in dev: nitropack's WASM-based `source-map`
  // parser (via youch-core) traps with "unreachable" while symbolicating
  // server error frames, flooding the terminal and burying the real error.
  sourcemap: { server: false },
  nitro: {
    // Nitro Tasks power the bots scheduler. `experimental.tasks`
    // enables defineTask + runTask; `scheduledTasks` maps a cron expression to the
    // `bots:tick` sweep and wires a Cloudflare scheduled() handler. The cron
    // TRIGGER itself is declared in wrangler.jsonc (cloudflare.deployConfig is
    // false, so the deploy uses that file rather than Nitro's generated wrangler).
    experimental: {
      // Keep defineTask available for `nuxt build` / NUXT_DEV_TASKS=1. In plain
      // `nuxt dev` skip the task graph so Nitro does not import copilot/agent/
      // widget runners that cannot run without a service-role key.
      tasks: enableScheduledTasks
    },
    // Inline CHANGELOG.md for the public docs API on hosts without a repo
    // checkout (Cloudflare Workers). Local `nuxt dev` reads the file from disk
    // in server/utils/changelogSource.ts — skip the 480 KB virtual string there.
    virtual: {
      ...(isNuxtDev
        ? {}
        : { '#nexow-changelog': `export default ${JSON.stringify(changelog)}` }),
      // The widget-app prelude (server/widgetApps/prelude/{index,ctx}.mjs), inlined
      // for the Workers for Platforms engine (server/utils/widgetApps/wfpEngine.ts):
      // every user Worker upload carries these two sources beside the author's
      // backend, and a Worker has no filesystem to read them from. nodeHost.mjs is
      // node-only and deliberately left out. A function (not a string) so a dev
      // rebuild re-reads edited prelude files; ~30 KB, so dev keeps it too.
      '#nexow-widget-apps-prelude': () => {
        const read = (name: string) => readFileSync(new URL(`./server/widgetApps/prelude/${name}`, import.meta.url), 'utf8')
        return [
          `export const index = ${JSON.stringify(read('index.mjs'))}`,
          `export const ctx = ${JSON.stringify(read('ctx.mjs'))}`,
          // `@nexow/processors`, generated from app/widgets/apps/processors.ts
          // (scripts/gen-widget-processors.mjs).
          `export const processors = ${JSON.stringify(read('processors.mjs'))}`,
          'export default { index, ctx, processors }'
        ].join('\n')
      }
    },
    scheduledTasks: enableScheduledTasks
      ? {
        // widgets:build re-runs detached widget build jobs (browser closed mid-build)
        // and persists the result server-side — same every-minute trigger as bots.
        // agents:tick runs due deployed agents (scheduled cadences + run-now).
        // copilot:run finishes detached Copilot turns (browser closed mid-answer),
        // resuming each from its checkpoint.
        // widgets:apps runs due widget-app jobs, re-drives stuck deployments and
        // prunes runs/signals (server/tasks/widgets/apps.ts).
        // phones:tick advances due phone rows (provisioning, metering, idle save,
        // teardown) — the production driver of server/utils/phones/advance.ts.
        // vms:meter debits running PCs per minute, auto-suspends on exhausted credits,
        // and reconciles stuck/removing VMs (server/tasks/vm/meter.ts).
        // nexow:replies answers @nexow mentions no client kicked (server/tasks/nexow/replies.ts).
        // rooms:tick sends room-live reminders, lapses schedules and closes quiet sessions
        // (server/tasks/rooms/tick.ts).
        '* * * * *': ['bots:tick', 'widgets:build', 'widgets:apps', 'agents:tick', 'copilot:run', 'phones:tick', 'vms:meter', 'nexow:replies', 'rooms:tick', 'calls:tick', 'notifications:push'],
        // Credit reconciliation: finish crashed holds, expire lapsed lots, check the
        // balance/held invariant. Every 5 min (cron also declared in wrangler.jsonc).
        // dao:sync mirrors DAO proposals from chain, finalizes/executes closed ones,
        // applies their off-chain effects and syncs voting power (server/tasks/dao/sync.ts).
        '*/5 * * * *': ['billing:sweep', 'dao:sync'],
        // Tombstone purge: user_docs keeps a dead row per deleted doc so offline devices learn
        // of the delete; nothing else removes them, and boot cost grows with them. Once a
        // day, off-peak (cron also declared in wrangler.jsonc).
        '17 3 * * *': ['docs:purge']
      }
      : {},
    // On Cloudflare Workers Builds (WORKERS_CI set) the cloudflare_module preset
    // auto-generates .output/server/wrangler.json + a .wrangler/deploy redirect and
    // forces `no_nodejs_compat_v2` into the compat flags. That pins the worker to
    // Node-compat v1, which does NOT provide `node:console` (a v2 module the bundle
    // imports) — the deploy then fails validation with `No such module "node:console"`.
    // Disabling deployConfig stops that override so `wrangler deploy` uses our own
    // wrangler.jsonc (plain `nodejs_compat`, which is v2 at compatibility_date
    // 2025-07-15 and provides node:console). Node-compat for the bundle stays on
    // because wrangler.jsonc declares nodejs_compat.
    cloudflare: {
      deployConfig: false
    },
    // `pg` optionally imports `pg-native` (libpq bindings); stub it so the
    // Cloudflare Workers bundle succeeds — we only use the pure-JS client path.
    // `undici` is a Node HTTP client with no workerd build; bundling it crashes
    // worker init (`class Dispatcher extends EventEmitter` → `Class extends
    // [object Module]`). Its only user is the Interactive Brokers connector,
    // which targets a localhost gateway a Worker can't reach — so swap in an inert
    // Workers stub. See server/utils/undiciStub.ts.
    // The `mongodb` driver's deps.js lazily requires SEVEN optional peers — AWS/GCP
    // credential helpers, Kerberos, CSFLE, the zstd/snappy compressors and a SOCKS
    // proxy — each behind a try/catch that degrades to a clear "optional module not
    // found" error. None are installed and none are reachable from this connector,
    // which authenticates with the user's connection URI over plain TLS. But Rollup
    // resolves those requires STATICALLY and, with externals disallowed on Workers,
    // fails the whole build over code paths that never run. Stub them all like
    // pg-native. (Stubbing one at a time is whack-a-mole: the build only ever
    // reports the first unresolved module.)
    // `ccxt` is a BROWSER-ONLY connector: its adapter lazily `await import('ccxt')`s
    // in the client to read public candles, and the server never invokes it — the
    // only provider adapters the cloud runtime calls are KEYLESS_PROVIDERS (binance).
    // It still reaches the Worker bundle because the server-rendered routes (/p/,
    // /docs/, profiles) pull in the provider registry, which lists every venue. That
    // drags ~5 MB of exchange modules into a Worker that can never run them — and
    // its MEXC protobuf module needs `protobufjs/minimal`, which isn't installed, so
    // the bundle step fails outright. Stub it server-side: correct semantically and
    // keeps the Worker small. (MEXC isn't in the connector's CORS allow-list anyway.)
    // `xlsx` is likewise client-only (widget composer spreadsheet attachments via
    // dynamic import in app/utils/widgets/spreadsheet.ts). The shared app graph
    // still pulls it into the Worker bundle (~500 KiB raw / ~160 KiB gzip) and
    // tips a Free-plan deploy over the 3 MiB script limit — stub it the same way.
    alias: {
      ccxt: 'unenv/mock/empty',
      xlsx: 'unenv/mock/empty',
      'pg-native': 'unenv/mock/empty',
      '@aws-sdk/credential-providers': 'unenv/mock/empty',
      'gcp-metadata': 'unenv/mock/empty',
      kerberos: 'unenv/mock/empty',
      'mongodb-client-encryption': 'unenv/mock/empty',
      '@mongodb-js/zstd': 'unenv/mock/empty',
      snappy: 'unenv/mock/empty',
      socks: 'unenv/mock/empty',
      undici: fileURLToPath(new URL('./server/utils/undiciStub.ts', import.meta.url))
    },
    // pg uses pg-cloudflare on Workers, which imports the runtime builtin
    // `cloudflare:sockets` — keep it external so the bundle step succeeds.
    rollupConfig: {
      external: ['cloudflare:sockets']
    },
    // Rithmic protobuf codec uses BigInt literals (ES2020); default es2019 target
    // triggers esbuild warnings and can mis-compile varint math in server/utils/rithmicProto.ts.
    esbuild: {
      options: {
        target: 'es2020'
      }
    },
    // Expose the connection docs tree to the Nitro server as a bundled asset, so
    // platform-mode codegen can read deep API references on demand (the client
    // glob in app/utils/connectionDocs.ts never ships the heavy v20 tree to the
    // browser). Same files, no physical move — read server-side via
    // useStorage('assets:connection-docs') in server/utils/connectionDocs.ts.
    serverAssets: [
      {
        baseName: 'connection-docs',
        dir: fileURLToPath(new URL('./app/assets/connections/docs', import.meta.url))
      },
      {
        // The reference widgets the MCP connector's get_widget_example serves — only the
        // slugs listed in server/utils/mcp/examples.ts, not the whole template library.
        baseName: 'widget-examples',
        dir: fileURLToPath(new URL('./starter/templates', import.meta.url)),
        pattern: '{todo,water,minesweeper,stack-3d,fx-rates,trending-coins}/v*.js'
      }
    ]
  },
  runtimeConfig: {
    // Platform AI (OpenRouter). Override with NUXT_OPENROUTER_API_KEY in the environment.
    openrouterApiKey: '',
    // Optional shared-secret gate on platform codegen routes (server/middleware/0.guard.ts).
    // Override with NUXT_CODEGEN_SECRET. When empty, the gate is disabled.
    codegenSecret: '',
    // AES key material for the Tier-2 broker-credential vault (server/utils/secretBox).
    // Server-only; set NUXT_SECRETS_KEY to a strong random string. When empty, the
    // cloud-broker routes fail closed (503). On Workers set it as a runtime secret.
    secretsKey: '',
    // Nexow-owned Google OAuth client for the Gmail / Google Calendar Fast Connectors
    // (server/utils/googleOAuth.ts). Server-only; NUXT_GOOGLE_CLIENT_ID /
    // NUXT_GOOGLE_CLIENT_SECRET. Empty = the connect routes answer 503. The redirect URI
    // `<origin>/api/google/callback` must be registered exactly in the Google Cloud client.
    googleClientId: '',
    googleClientSecret: '',
    // WhatsApp (QR link) socket host (workers/whatsapp): its Worker URL and the shared secret
    // the Nexow server sends as x-worker-secret. Server-only; NUXT_WHATSAPP_WORKER_URL /
    // NUXT_WHATSAPP_WORKER_SECRET. Empty = the WhatsApp link routes answer 503.
    whatsappWorkerUrl: '',
    whatsappWorkerSecret: '',
    // Widget apps on Workers for Platforms (server/utils/widgetApps/wfpEngine.ts).
    // Server-only. NUXT_CF_ACCOUNT_ID + NUXT_CF_API_TOKEN (token scoped to the dispatch
    // namespace) upload/delete the user Workers; NUXT_WIDGET_APPS_SIGNING_KEY signs the
    // 60 s invocation tokens (as sensitive as NUXT_SECRETS_KEY — the `_wa/*` routes are
    // public and it is their only guard). Namespace and service name resolve from each
    // other (`nexow-widgets-stg` ↔ `nexow-stg`); both empty = production names. When
    // the account/token are empty, deploys fail closed with a legible error.
    cfAccountId: '',
    cfApiToken: '',
    widgetAppsSigningKey: '',
    widgetAppsNamespace: '',
    widgetAppsServiceName: '',
    // Optional remote browser provider for level-3 web embeds. The endpoint should
    // accept POST { url, mode, transport, viewport } with a bearer key and return an
    // embeddable viewerUrl/liveUrl. Server-only; never exposed to the browser.
    browserAgentEndpoint: '',
    browserAgentKey: '',
    browserAgentProvider: '',
    // Native Browserbase provider for level-3 web embeds. Override with
    // NUXT_BROWSERBASE_API_KEY or BROWSERBASE_API_KEY; project id is optional.
    browserbaseApiKey: '',
    browserbaseProjectId: '',
    // Insert PC virtual machines. Tokens are server-only secrets (also read by raw name
    // NEXOW_HETZNER_TOKEN / NEXOW_VULTR_TOKEN in server/utils/vm/config.ts, which wins on
    // Workers). vmEngine defaults ON; set NEXOW_VM_ENGINE=off to disable launches.
    hetznerToken: '',
    vultrToken: '',
    vmEngine: '',
    // Platform-held Google Maps API key, behind /api/maps/{tile,geocode,streetview}
    // (ctx.map in the widget sandbox). Set NUXT_GOOGLE_MAPS_API_KEY, or the
    // unprefixed GOOGLE_MAPS_API_KEY as a Workers binding — those two names ONLY.
    // The key must have the Map Tiles, Geocoding and Street View Static APIs enabled,
    // billing attached, and NO HTTP-referrer restriction (every call is
    // server-to-server and sends no Referer). Never exposed to the browser — see
    // server/utils/mapTileAccess. When empty, the routes fail closed (503) rather
    // than silently serving unauthenticated requests.
    googleMapsApiKey: '',
    mapDefaultStyle: 'streets-v2',
    // Platform-held KLIPY API key, behind the /api/community/chat/gifs proxy
    // (GIF/sticker/meme search for the shared emoji picker). Override with
    // NUXT_KLIPY_API_KEY or KLIPY_API_KEY. Never exposed to the browser — see
    // server/utils/klipyAccess. When empty, the route fails closed (503)
    // rather than silently serving a broken picker.
    klipyApiKey: '',
    // Stripe (prepaid credits / plan subscriptions). Server-only. On Workers set these
    // via `wrangler secret put STRIPE_SECRET_KEY` etc. (raw names, read by
    // server/utils/billing/stripe.ts); these NUXT_STRIPE_* runtimeConfig keys are the
    // fallback. Price IDs come from the Stripe Dashboard (Products → Prices). When the
    // secret/webhook secret are empty, the billing routes fail closed (503).
    stripe: {
      secretKey: '',
      webhookSecret: '',
      priceSupporterMonthly: '',
      priceSupporterYearly: '',
      priceSponsorMonthly: '',
      priceSponsorYearly: ''
    },
    // Web Push (VAPID). Generate a pair with `bun run push:keys`, then set
    // VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (raw names, read by
    // server/utils/webPush.ts) or these NUXT_VAPID_* fallbacks. The PUBLIC key is
    // served by /api/push/key rather than public runtimeConfig on purpose:
    // ssr:false inlines public config at BUILD time, so a Workers runtime secret
    // would reach the bundle empty. When either is missing, push is simply absent
    // — every route and sweep degrades to "no push", never to an error.
    vapid: {
      publicKey: '',
      privateKey: '',
      // RFC 8292 §2.1 contact for the push service operator.
      subject: 'mailto:admin@nexow.ai'
    },
    // Firebase Cloud Messaging, the transport for push to the NATIVE app (both
    // platforms: FCM delivers to iOS through APNs on our behalf, so one
    // credential covers both and there is no .p8 key here). From a service
    // account JSON in the Firebase console → Project settings → Service
    // accounts. Set FCM_PROJECT_ID / FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY (raw
    // names, read by server/utils/fcmPush.ts) or these NUXT_FCM_* fallbacks.
    // The private key may keep its literal \n escapes — most secret stores
    // mangle real newlines. When any of the three is missing, native push is
    // simply absent, exactly as web push is without VAPID keys.
    fcm: {
      projectId: '',
      clientEmail: '',
      privateKey: ''
    },
    // The native app's identity, for the deep-link association files served at
    // /.well-known/. Without them a shared https://x.nexow.ai/p/<id> link opens
    // the browser even on a phone that has the app installed: both platforms
    // verify the association by fetching these files from the domain itself.
    //
    // The Apple side is public information (team id + bundle id) and ships as a
    // default. The Android side is the fingerprint of the RELEASE signing
    // certificate, which lives in a keystore deliberately kept out of this repo
    // — so it comes from the environment, and while it is unset the route
    // Phones (server/utils/phones/config.ts): a Twilio number plus a Genymotion
    // SaaS Android device per phone. ALL of twilio.* and genymotion.{apiToken,
    // goldenImageUuid, hardwareProfileUuid} plus a non-empty phones.countries are
    // required or the feature answers 503. Set via NUXT_TWILIO_* / NUXT_GENYMOTION_*
    // / NUXT_PHONES_* (runtimeConfig is the only source the phones:tick task can
    // read); request handlers also accept the raw TWILIO_* / GENYMOTION_* names.
    twilio: {
      accountSid: '',
      apiKeySid: '',
      apiKeySecret: '',
      // The AUTH TOKEN (not the API key) signs inbound webhooks.
      authToken: '',
      // Fixed public origin the number's webhook URLs are built from, e.g.
      // https://x.nexow.ai — the signature is checked against this exact string.
      webhookBaseUrl: ''
    },
    genymotion: {
      apiToken: '',
      // The golden OS image (Android + Google Play) every phone is cloned from, and
      // the handset-shaped hardware profile. Both created once in the SaaS portal.
      goldenImageUuid: '',
      hardwareProfileUuid: '',
      // Provider-side backstops passed to start-disposable, in MINUTES (measured:
      // the org's own preferences use {global: 120, inactivity: 30}). Genymotion's
      // kill does not save, so genyTimeouts() clamps these past our idle save and
      // session cap whatever a deployment sets.
      timeoutGlobal: 270,
      timeoutInactivity: 30,
      // Platform-wide running-device cap (PAYG concurrency, raised via sales).
      maxOnline: 2,
      // Device-time price per running minute, in cents.
      minuteCents: 6,
      // The golden image has Google Play (NUXT_GENYMOTION_GOOGLE_PLAY=true once ops
      // baked it): the create form says so. Promises only; nothing gates on it.
      googlePlay: false
    },
    phones: {
      // JSON: [{"cc":"US","type":"local"},{"cc":"GB","type":"mobile","bundleSid":"BU…","addressSid":"AD…"}]
      countries: '',
      idleMinutes: 10,
      maxSessionMinutes: 240,
      rentGraceDays: 7
    },
    // answers 404 rather than publishing an association that verifies nothing.
    // Read it with: keytool -list -v -keystore <upload.jks> -alias <alias>
    mobileApp: {
      appleAppId: 'H2JT653RZB.ai.nexow.nexowMobile',
      androidPackage: 'ai.nexow.app',
      // Comma-separated, so a key rotation can publish both at once. Override
      // with NUXT_MOBILE_APP_ANDROID_CERT_SHA256.
      androidCertSha256: ''
    },
    public: {
      // Widget frames on their own origin (workers/sandbox-host, docs/sandbox-origin-plan.md).
      // Empty host = off: frames keep the inline srcdoc (opaque origin). Frames live on
      // `<label><suffix>.<host>`: suffix '' (prod), '-stg', '-dev'. Rollout is the % of devices
      // that use it (a per-device bucket); localStorage `nexow-sandbox-origin` = 1/0 forces it.
      // NUXT_PUBLIC_SANDBOX_HOST / _SUFFIX / _ROLLOUT, inlined at build.
      sandboxHost: '',
      sandboxSuffix: '',
      sandboxRollout: 100,
      // Room live sessions (LiveKit Cloud): the project's wss:// URL. Empty = the feature
      // is off on this deploy (no "Go live"). The API key/secret are server-only and read
      // from the request env (server/utils/livekit.ts).
      livekitUrl: '',
      // Profit margin (%) on AI credits over real provider cost. Override with
      // NUXT_PUBLIC_CREDIT_MARGIN_PCT. Read by app/billing/pricing.ts (resolveMarginPct)
      // on both the client (Plans/Buy-credits UI) and the server (grant routes), so the
      // advertised credit amounts and the amounts actually granted always agree. Number
      // type so the env override is coerced; inlined at build (ssr:false) → redeploy to
      // change. Kept in lockstep with DEFAULT_CREDIT_MARGIN_PCT in pricing.ts.
      creditMarginPct: 480,
      // Extra margin (%) on VM time over provider cost, on top of the at-cost credit burn.
      // Override with NUXT_PUBLIC_VM_MARKUP_PCT. 0 = bill PC time at provider cost.
      vmMarkupPct: 0,
      // Surfaced in Settings → General. Sourced straight from package.json (kept
      // in sync by semantic-release alongside CHANGELOG.md), so the version shown
      // in the UI always matches the released build — nothing to bump by hand.
      appVersion: pkg.version,
      // Release-banner bullets for the current version, parsed from CHANGELOG.md
      // at build/dev-server start — no hand-maintained releaseNotes.ts per deploy.
      releaseHighlights,
      // Canonical origin for public profile links (share links + og:url), e.g.
      // https://x.nexow.ai once that custom domain is bound to the production
      // worker in Cloudflare. Override with NUXT_PUBLIC_PUBLIC_PROFILE_ORIGIN;
      // empty = current origin. Inlined at build (ssr:false) → redeploy to change.
      publicProfileOrigin: '',
      // The native apps offered in Settings → This device (app/native/nativeApps.ts): a
      // phone gets its store, a computer the desktop download for its OS. Each is an
      // https URL from NUXT_PUBLIC_<NAME> (e.g. NUXT_PUBLIC_APP_STORE_URL). Empty = that
      // card says "not available yet" instead of a button that goes nowhere. Inlined at
      // build (ssr:false), so CI passes them in deploy.yml → redeploy to change.
      appStoreUrl: '',
      playStoreUrl: '',
      // A downloads page, for any OS without its own build link below.
      desktopDownloadUrl: '',
      desktopDownloadUrlMac: '',
      desktopDownloadUrlWindows: '',
      desktopDownloadUrlLinux: ''
    }
  },
  compatibilityDate: '2025-07-15',
  // Nuxt polls /_nuxt/builds/latest.json once an hour and, as soon as a newer deploy
  // exists, turns the NEXT vue-router navigation of any kind into a full page reload
  // (check-outdated-build.client + chunk-reload.client: router.beforeResolve(
  // reloadAppAtPath)). This app navigates without the user asking: useDeepLinks mirrors
  // every panel / screen / workspace change into the query with router.replace, so after
  // each deploy the next panel open or screen switch silently reloaded the whole app
  // (a 25s+ boot) — and with the service worker still serving the previous shell it
  // could land on the OLD build anyway. Updates are offered on the user's terms instead:
  // pwa.registerType 'prompt' + plugins/pwa-update.client.ts ("Restart now"). A route
  // chunk that 404s during a real navigation still recovers through chunk-reload's
  // router.onError path, which this leaves on.
  experimental: {
    checkOutdatedBuildInterval: false
  },
  hooks: {
    // logoAssets.ts globs every connector logo eagerly (tab icons must resolve on the
    // first frame), which lists ~200 artwork files as assets of the ENTRY chunk — and
    // vue-bundle-renderer prefetches a chunk's assets, so every shell shipped 198
    // <link rel="prefetch"> (13 MB of banners and icons) racing the boot on a first
    // visit. The path -> URL map stays; only the hint goes.
    // The built-in examples' content chunks get the same treatment: they are fetched
    // only when someone seeds that category, never speculatively. Matched by OUTPUT
    // file, because manualChunks names them — the manifest keys them as
    // `_starter-<slug>.<hash>.js`, not by any source path. Today they sit two dynamic
    // imports deep, past the one level the renderer prefetches; this keeps 9 MB from
    // turning into prefetch hints the day something imports the loader statically.
    'build:manifest': (manifest) => {
      for (const item of Object.values(manifest)) {
        if (item.resourceType === 'image' || STARTER_CHUNK_FILE_RE.test(item.file)) item.prefetch = false
      }
    }
  },
  // Nuxt DevTools + the Vue inspector add a large Vite plugin graph on `nuxt dev`.
  // Opt in with NUXT_DEVTOOLS=1; leave off for the default local/perf footprint.
  devtools: { enabled: process.env.NUXT_DEVTOOLS === '1' },
  // @nuxt/icon local mode otherwise loads every installed collection into the
  // Nitro/Vite process (simple-icons alone is 4.6 MB of JSON). Docs/community
  // SSR only needs lucide; the handful of simple-icons used in the SPA are
  // picked up by the client scan instead of the full brand set.
  icon: {
    collections: ['lucide', 'simple-icons'],
    serverBundle: {
      collections: ['lucide']
    },
    clientBundle: {
      scan: true,
      sizeLimitKb: 512
    }
  },
  pwa: {
    // 'prompt', NOT 'autoUpdate': autoUpdate makes vite-plugin-pwa call
    // window.location.reload() the moment an updated worker activates — on the first
    // open after every deploy the app fully booted, the new worker finished
    // precaching, and the page then reloaded itself (the "app loads twice" bug), and
    // the hourly update check could do the same mid-session, killing in-flight
    // Copilot runs. In prompt mode the new worker waits; plugins/pwa-update.client.ts
    // watches $pwa.needRefresh, offers a "Restart now" notice, and otherwise applies
    // the update the next time the app is hidden.
    registerType: 'prompt',
    includeAssets: ['favicon.png', 'favicon-black.png', 'logo-black.png', 'logo-white.png', 'apple-touch-icon.png'],
    manifest: {
      name: 'nexow',
      short_name: 'x',
      description: 'Build and share live crypto dashboards with customizable widgets.',
      // The manifest can't be mode-aware, and this is only what the OS paints
      // BEFORE the document's own theme-color meta applies (install splash, task
      // switcher, first frame of the app window). Set to the dark surface so a
      // cold launch resolves toward the app instead of flashing brand green; the
      // meta pair in app.head takes over from the first paint on.
      theme_color: '#18181b',
      // The Android launch splash. Matched to theme_color so the whole cold
      // start is one surface instead of a white flash under a dark title bar.
      // The installed icons are the white X mark on black. One set for every
      // device: no browser honours a light/dark variant for manifest or
      // apple-touch icons (only the tab favicon below switches with the scheme).
      background_color: '#18181b',
      display: 'standalone',
      start_url: '/',
      icons: [
        { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
        { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
      ],
      // Web Share Target: once Nexow is installed, it shows up in the OS share
      // sheet, so a TikTok/Instagram/YouTube post can be shared straight onto a
      // board. GET (not POST) because the payload is a link — no service-worker
      // form handling needed; pages/share.vue reads the query. Android and
      // desktop Chromium honour this; iOS Safari does not implement Web Share
      // Target at all, which is what the iOS Shortcut route is for (it opens
      // this same URL).
      share_target: {
        action: '/share',
        method: 'GET',
        enctype: 'application/x-www-form-urlencoded',
        params: { title: 'title', text: 'text', url: 'url' }
      },
      // Long-press the installed icon (Android launcher, Windows taskbar, macOS
      // dock) for the four places people actually go. Each is a plain deep link
      // the existing query-param router already understands (app/deeplink), so
      // there is no separate entry path to keep working.
      shortcuts: [
        {
          name: 'Copilot',
          short_name: 'Copilot',
          description: 'Ask Copilot to build or explain something',
          url: '/?copilot',
          icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }]
        },
        {
          name: 'Notices',
          short_name: 'Notices',
          description: 'Check the alerts your backends and the platform sent you',
          url: '/?account=notices',
          icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }]
        },
        {
          name: 'Library',
          short_name: 'Library',
          description: 'Browse your saved widgets',
          url: '/?library',
          icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }]
        },
        {
          name: 'Community',
          short_name: 'Community',
          description: 'See what people are building',
          url: '/?community',
          icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }]
        }
      ],
      // Open a .json backup or theme WITH Nexow from the OS file manager. The
      // launch is consumed by app/plugins/native-launch.client.ts, which decides
      // which importer it belongs to. Chromium desktop only.
      file_handlers: [
        {
          action: '/',
          accept: { 'application/json': ['.json'] }
        }
      ],
      // web+nexow://?account=notices — lets a link anywhere on the machine open the
      // installed app on the right surface. The scheme prefix is mandatory for
      // non-standard protocols; the query is handed to the same deep-link reader.
      protocol_handlers: [
        {
          protocol: 'web+nexow',
          url: '/?%s'
        }
      ],
      // Reuse the window that is already open instead of stacking a second copy
      // every time a shortcut, share or file launch fires.
      launch_handler: {
        client_mode: 'navigate-existing'
      },
      // A dashboard is usable in both orientations — a phone turned sideways to
      // read a chart must not be fought. (usePhoneLayout is rotation-stable.)
      orientation: 'any',
      id: '/',
      scope: '/',
      lang: 'en',
      categories: ['finance', 'productivity', 'utilities']
    },
    workbox: {
      // Push + notificationclick + pushsubscriptionchange listeners, bolted onto
      // the worker workbox generates. `generateSW` gives us no source file to add
      // them to, and switching to `injectManifest` would mean hand-owning all the
      // caching rules below; importScripts is the seam for exactly this. The file
      // is served verbatim from public/ — see public/sw-push.js.
      importScripts: ['/sw-push.js'],
      // SPA shell + precached build assets; API routes stay network-first.
      navigateFallback: '/',
      // `navigateFallback` compiles to `createHandlerBoundToURL('/')`, which THROWS
      // unless '/' is in the precache manifest. Under `routeRules: {'/': {ssr:false}}`
      // Nitro renders the shell from the worker at request time instead of emitting an
      // index.html into .output/public, so `globPatterns` matches no HTML at all and
      // the generated sw.js died on evaluation with
      //   non-precached-url: non-precached-url :: [{"url":"/"}]
      // — the worker never installed, so push, offline and updates were all silently
      // dead. Adding the route explicitly is what puts the shell in the manifest;
      // workbox fetches it from the worker at install time.
      //
      // Now that '/' IS prerendered (routeRules) the build emits index.html, the glob picks
      // it up, and the PWA module maps it onto '/' with a content hash — so the manifest
      // would carry '/' TWICE with two different revisions, which workbox refuses at install
      // (add-to-cache-list-conflicting-entries) and which kills the worker exactly as above.
      // '/' therefore stays the ONE entry for the shell (additionalManifestEntries, which is
      // also the safety net for a build where the shell was not emitted at all), and the
      // transform drops the emitted copy so the same document is not stored twice. It also
      // keeps only the first entry per URL, as a guard against any other collision.
      additionalManifestEntries: [{ url: '/', revision: shellRevision }],
      manifestTransforms: [
        (entries: { url: string, revision: string | null, size: number }[]) => {
          const seen = new Set<string>()
          const manifest = entries.filter((e) => {
            if (e.url === 'index.html' || seen.has(e.url)) return false
            seen.add(e.url)
            return true
          })
          return { manifest, warnings: [] as string[] }
        }
      ],
      // Never hijack server-rendered public routes with the SPA shell: post
      // permalinks (/p/…), docs, API calls, and profile pages (any single
      // segment that isn't the app root) must reach the worker for real SSR —
      // otherwise a PWA-installed browser opens shared links onto the dashboard.
      // /share is the exception carved out of that single-segment rule: it is an
      // app route (client-only, like /), and a share sheet on a flaky phone
      // connection should hit the cached shell instead of the network. Shares
      // carrying a query string already miss this pattern (workbox matches
      // pathname + search); the carve-out is what saves a bare /share.
      // /embed/… is SSR-only too: the mobile app's WebView loads /embed/w/<id> with
      // a Bearer header the server reads to render the widget and hand the frame
      // its token. The cached shell has neither, so a WebView that once installed
      // the worker would boot a tokenless frame.
      // /mcp and /.well-known/* are server-owned too. The connector's consent page is
      // /docs/oauth/consent precisely so that the /docs/ rule covers it in workers
      // installed long before it existed (see that page's header).
      // /widget-install always goes to the network, query or not: a cached shell from
      // an older deploy has no such route and renders it as the profile "@widget-install".
      navigateFallbackDenylist: [/^\/widget-app\//, /^\/widget-install(?:$|[/?])/, /^\/mcp(?:$|[/?])/, /^\/\.well-known\//, /^\/api\//, /^\/embed\//, /^\/p\//, /^\/r\//, /^\/docs\//, /^\/(?!share(?:$|[/?]))[^/?]+$/],
      globPatterns: ['**/*.{js,css,html,png,svg,ico,woff2}'],
      // The CCXT chunk (~5 MB, one adapter per supported exchange) is deliberately
      // NOT precached: the connector imports it lazily, so only someone who adds a
      // CCXT connection should ever pay for it — precaching would push it to every
      // install instead. It is fetched on demand and served network-first like any
      // uncached asset. `manualChunks` above is what makes this name stable.
      // The built-in examples are the same story at a different scale: ~9 MB across
      // ~120 per-example chunks, of which a new account installs only the categories
      // it picked during onboarding. Precaching would download all of them on every
      // install. (chunkFileNames above puts them under _nuxt/starter/.)
      // Mermaid (docs diagrams, ~2 MB) is the same: fetched the first time a doc draws one.
      // The 4K wallpapers (public/wallpapers, ~11 MB) are downloads, not part of the app.
      globIgnores: ['**/ccxt*.js', '**/mermaid*.js', '**/_nuxt/starter/**', '**/wallpapers/**'],
      // The main app chunk is >2 MiB (Supabase + connectors bundled in), which
      // exceeds workbox's default precache size cap and makes SW generation FAIL
      // the whole build (`nuxt build`). A failed build means a stale/partial deploy
      // whose old service worker keeps serving the previous bundle. Raise the cap so
      // the big chunk is precached and the build completes. (Longer term: code-split
      // Supabase out of the entry chunk to shrink this.) Raised from 4 to 5 MiB on
      // 2026-11-19: the entry reached 4.20 MB raw (1.32 MB gzip, still inside the
      // perf-budget.json ceiling) with the day's merges into dev, and SW generation
      // failed every build, the dev Deploy included.
      maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      // The non-English UI languages (modules/remote-locales.ts) are content-hashed JSON
      // fetched on first use. Cache-first keeps a chosen language working offline
      // without precaching all six for every install.
      runtimeCaching: [
        {
          urlPattern: /\/i18n\/[a-z]{2}(?:-[A-Z]{2})?\.[0-9a-f]+\.json$/,
          handler: 'CacheFirst',
          options: {
            cacheName: 'nexow-locales',
            expiration: { maxEntries: 20 }
          }
        }
      ]
    },
    client: {
      // The wrapper keeps the workspace worker out of embedded runtimes,
      // which prepare only their own public offline shell.
      registerPlugin: false,
      installPrompt: true,
      periodicSyncForUpdates: 3600
    },
    devOptions: {
      // Enable temporarily when testing install/offline in `bun run dev`.
      enabled: false,
      type: 'module'
    }
  },
  app: {
    head: {
      // Native may probe before the CSR page loads. Mark only mobile shells as
      // preparing, without replacing an existing ready/error lifecycle state.
      script: [{ key: 'native-shell-health', innerHTML: guardedMobileShellHealthPrelude }],
      // Browser tab / window title. short_name in the PWA manifest is "x"; the
      // full chrome label is "X by Nexow". Pages that set their own title (docs,
      // community, profiles) override this for that route.
      title: 'x by nexow',
      link: [
        { rel: 'icon', type: 'image/png', href: '/favicon-black.png', media: '(prefers-color-scheme: light)' },
        { rel: 'icon', type: 'image/png', href: '/favicon.png', media: '(prefers-color-scheme: dark)' },
        { rel: 'icon', type: 'image/png', href: '/favicon.png' },
        { key: 'nexow-touch-icon', rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' }
      ],
      meta: [
        // The app is a fixed, non-scrolling surface, so the default keyboard
        // behaviour (slide the whole visual viewport up) hides whatever is being
        // typed into with no way to scroll it back; `resizes-content` shrinks the
        // layout instead, which the dvh-sized shell handles for free.
        // Deliberately NOT `viewport-fit=cover`: painting under the notch means
        // every fixed surface (dock, toolbar, toasts) has to opt back out via
        // env(safe-area-inset-*), and letting the browser inset the viewport is
        // the safer default until that audit is done.
        { name: 'viewport', content: 'width=device-width, initial-scale=1, interactive-widget=resizes-content' },
        { name: 'description', content: 'Build and share live crypto dashboards with customizable widgets.' },
        // OS/browser chrome color (installed-PWA title bar, mobile address bar).
        // COLD START ONLY — matched to the manifest theme_color so the window is
        // not brand-green before JS boots; useBrowserThemeColor() then patches
        // this exact tag to the surface the active theme actually paints. Keep
        // it a single unkeyed tag: a keyed `media` pair renders here without the
        // data-hid marker unhead hydrates by, so the client appends duplicates
        // and the browser honours the stale first one (see useBrowserThemeColor).
        { name: 'theme-color', content: '#18181b' }
      ]
    }
  },
  vite: {
    build: {
      rollupOptions: {
        output: {
          // Pin the CCXT bundle to a predictable chunk FILENAME. ccxt is ~5 MB —
          // it ships one adapter for every exchange it supports — and the connector
          // imports it lazily so only a user with a CCXT connection ever downloads
          // it. The service worker's precache manifest doesn't know that and would
          // fetch it for everyone at install time, so the workbox config below
          // excludes it by filename glob. Nuxt's default chunkFileNames is
          // `_nuxt/[hash].js` — hash only — so a manualChunks NAME alone never
          // reaches the filename and the glob would silently match nothing; the
          // chunkFileNames override is what actually makes the exclusion work.
          manualChunks: (id: string) => {
            // Vite's `__vitePreload` helper and Rollup's CJS interop helpers
            // (getDefaultExportFromCjs / getAugmentedNamespace) are shared by every
            // chunk that has a dynamic import or consumes a CommonJS dependency —
            // which is nearly all of them. Left unnamed they are small enough for
            // Rollup to park them INSIDE the ccxt chunk, and then every other chunk
            // imports ccxt *statically* just to reach them. That silently drags the
            // 5 MB "lazy" bundle onto the critical boot path, and makes any top-level
            // failure inside it fatal: an unresolved ccxt peer dep becomes a
            // top-level `throw`, the entry never evaluates, Vue never mounts, and the
            // app hangs on the boot splash at 88% forever. Naming the helpers keeps
            // them out, so ccxt is reachable only through its dynamic import.
            if (
              id.includes('vite/preload-helper')
              || id.includes('commonjsHelpers')
              // commonjs' `commonjsRequire` stub (tweetnacl probes it in the entry).
              // Unassigned, it was dragged into the mermaid chunk with mermaid's own
              // CJS deps, and the entry then imported mermaid statically.
              || id.includes('commonjs-dynamic-modules')
              // Vite's empty stubs for node builtins (crypto, buffer…): shared by
              // ccxt's bundled CJS deps AND app code (tweetnacl), so rollup hoists
              // them into whichever chunk it likes — force them out of ccxt.
              || id.includes('__vite-browser-external')
            ) return 'chunk-helpers'
            if (id.includes('node_modules/ccxt/')) return 'ccxt'
            // Docs diagrams: only a doc with a ```mermaid block loads it (enhanceDocs). One
            // named chunk, so the service worker can leave it out of the precache too.
            if (id.includes('node_modules/mermaid/') || id.includes('node_modules/@mermaid-js/')) return 'mermaid'
            // Shared by mermaid and @nuxt/icon (getIconCSS, in the entry). A manual chunk
            // absorbs every unassigned dependency of its modules, so without its own chunk
            // @iconify/utils landed in mermaid and put all ~1.3 MB gzip of it on the first
            // visit (modulepreloaded by the shell).
            if (id.includes('node_modules/@iconify/')) return 'iconify'
            // The built-in examples (app/onboarding/starterPackFiles.ts): every file of
            // one example's folder — template, chat, every version — in ONE chunk, so
            // seeding a widget is one request. Only the lazy `?raw` content reads match;
            // the picker's eager title/cover imports must stay where they are.
            const example = STARTER_CONTENT_RE.exec(id)
            if (example) return `starter-${example[1]}`
            return undefined
          },
          chunkFileNames: (chunk: { name?: string }) => {
            if (chunk.name === 'ccxt') return '_nuxt/ccxt.[hash].js'
            if (chunk.name === 'mermaid') return '_nuxt/mermaid.[hash].js'
            // Named so the service worker can leave them out of the precache below.
            if (chunk.name?.startsWith('starter-')) return '_nuxt/starter/[name].[hash].js'
            return '_nuxt/[hash].js'
          }
        }
      }
    },
    // Do not prebundle ccxt / xlsx / solana / shiki / anthropic at Vite boot —
    // those are lazy connector/editor paths and forcing them into optimizeDeps
    // keeps tens of MB of AST in the `nuxt dev` RSS for every session.
    optimizeDeps: {
      include: [
        'buffer',
        'idb',
        'marked',
        // Docs diagrams (```mermaid, ~/components/code/enhanceDocs.client). Lazy — only a doc
        // with a diagram loads it — so without this the first one reloads the dev page.
        'mermaid',
        // Room live sessions (~/composables/community/useRoomLive): lazy, same reason.
        'livekit-client',
        'tweetnacl',
        'hls.js',
        // The Genymotion web player (UMD + lodash). Loaded lazily by PhoneEmbed; listed
        // here only so dev does not reload the page the first time a phone streams.
        '@genymotion/device-web-player',
        // Same for noVNC (PcEmbed) — avoid a one-shot page reload on first desktop stream.
        '@novnc/novnc',
        // And for the Kwami panel's blob (KwamiBody loads both behind a dynamic import):
        // without these, the first time anyone opens the panel in dev, Vite discovers
        // them, re-optimizes and RELOADS THE PAGE — the panel came back empty-handed and
        // read as "the blob is broken". Production chunking is unaffected.
        'kwami',
        'three',
        // The widget file viewers/editors (app/components/files/*), each loaded behind a
        // dynamic import: unlisted, the first PDF / Word file / video edit of a dev session
        // re-optimizes and reloads the page — for Word, right as the user presses Edit.
        'pdfjs-dist/legacy/build/pdf.mjs',
        'pdf-lib',
        'docx-preview',
        'mammoth',
        'docx',
        'mediabunny',
        // SheetJS: the spreadsheet viewer and the chat's .xlsx → CSV both import it lazily.
        'xlsx',
        // The Word editor (UEditor's Tiptap), loaded only when a .docx is edited. ALL of
        // what UEditor imports, so one optimizer pass bundles them together: a package
        // discovered late is bundled on its own with a second copy of ProseMirror, and
        // the editor then throws "Adding different instances of a keyed plugin".
        '@tiptap/core',
        '@tiptap/pm/state',
        '@tiptap/pm/model',
        '@tiptap/pm/view',
        '@tiptap/vue-3',
        '@tiptap/vue-3/menus',
        '@tiptap/starter-kit',
        '@tiptap/markdown',
        '@tiptap/suggestion',
        '@tiptap/extension-code',
        '@tiptap/extension-drag-handle-vue-3',
        '@tiptap/extension-horizontal-rule',
        '@tiptap/extension-image',
        '@tiptap/extension-mention',
        '@tiptap/extension-placeholder'
      ]
    }
  }
})
