// Serves every UI language except BUNDLED_LOCALE as a static JSON file instead of
// compiling it into the build.
//
// Why: @nuxtjs/i18n precompiles each locale's messages and puts them in the client,
// SSR and Nitro bundles. With seven locales the Nitro step of `nuxt build` (run twice:
// prerender, then the Worker) needed more than a 12 GB heap, and the CI build went
// from ~10 min to ~85 min swapping. A JSON file costs the build nothing.
//
// What it does:
//   - merges i18n/locales/<code>/*.json into one file per locale, named by content hash
//     (`/i18n/fr.<hash>.json`, cached as immutable), into .nuxt/remote-locales/;
//   - publishes that directory as Nitro public assets under /i18n;
//   - exposes the code → URL map as `#build/remote-locales.mjs`;
//   - adds the runtime plugin that downloads a locale before i18n switches to it.
// In dev, editing a locale file regenerates its JSON and the URL map.

import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { addPlugin, addTemplate, addTypeTemplate, createResolver, defineNuxtModule, updateTemplates } from '@nuxt/kit'
import { REMOTE_LOCALES } from '../../i18n/locale-manifest'
import { mergeLocale } from '../../i18n/mergeLocale'

const PUBLIC_BASE = '/i18n'
const TEMPLATE = 'remote-locales.mjs'

export default defineNuxtModule({
  meta: { name: 'nexow-remote-locales' },
  setup(_options, nuxt) {
    const resolver = createResolver(import.meta.url)
    const localesDir = join(nuxt.options.rootDir, 'i18n/locales')
    const outDir = join(nuxt.options.buildDir, 'remote-locales')
    let urls: Record<string, string> = {}
    let files: Record<string, string> = {}

    /** Merge and hash in memory: the URL map is needed while templates are set up. */
    function generate() {
      const nextUrls: Record<string, string> = {}
      const nextFiles: Record<string, string> = {}
      for (const code of REMOTE_LOCALES) {
        const body = JSON.stringify(mergeLocale(code, localesDir))
        const hash = createHash('sha256').update(body).digest('hex').slice(0, 10)
        const file = `${code}.${hash}.json`
        nextFiles[file] = body
        nextUrls[code] = `${PUBLIC_BASE}/${file}`
      }
      urls = nextUrls
      files = nextFiles
    }

    /** Written at build:before, not in setup: Nuxt clears the build dir after modules run. */
    function write() {
      rmSync(outDir, { recursive: true, force: true })
      mkdirSync(outDir, { recursive: true })
      for (const [file, body] of Object.entries(files)) writeFileSync(join(outDir, file), body)
    }

    generate()
    nuxt.hook('build:before', write)

    addTemplate({
      filename: TEMPLATE,
      getContents: () => `export const remoteLocaleUrls = ${JSON.stringify(urls)}\n`
    })
    addTypeTemplate({
      filename: 'types/remote-locales.d.ts',
      getContents: () => [
        `declare module '#build/${TEMPLATE}' {`,
        '  /** Locale code → URL of its merged messages JSON. */',
        '  export const remoteLocaleUrls: Record<string, string>',
        '}',
        ''
      ].join('\n')
    })

    nuxt.options.nitro.publicAssets ||= []
    nuxt.options.nitro.publicAssets.push({
      dir: outDir,
      baseURL: PUBLIC_BASE,
      // Content-hashed names: a changed locale gets a new URL.
      maxAge: 60 * 60 * 24 * 365
    })

    // Prepended (addPlugin's default), so it registers its `i18n:beforeLocaleSwitch`
    // hook before @nuxtjs/i18n's plugins make the initial locale switch.
    addPlugin(resolver.resolve('./runtime/plugin'))

    if (nuxt.options.dev) {
      nuxt.hook('builder:watch', async (_event, path) => {
        if (!path.replace(/\\/g, '/').includes('i18n/locales/')) return
        generate()
        write()
        await updateTemplates({ filter: t => t.filename === TEMPLATE })
      })
    }
  }
})
