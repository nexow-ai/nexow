// Vitest-only Nuxt overrides — swap client plugins whose app init throws when
// per-test mocks are incomplete. Loaded via vitest.config.ts environmentOptions.

import { fileURLToPath } from 'node:url'
import { defineNuxtModule } from '@nuxt/kit'

const vitestNative = fileURLToPath(new URL('./plugins/vitest-native.client.ts', import.meta.url))

export default defineNuxtModule({
  meta: { name: 'nexow:vitest-quiet-boot' },
  setup(_options, nuxt) {
    nuxt.hook('app:resolve', (app) => {
      app.plugins = app.plugins.flatMap((plugin) => {
        const src = String(typeof plugin === 'object' && plugin && 'src' in plugin ? plugin.src : plugin)
        if (src.includes('plugins/ai-provider-auth.client')) return []
        if (src.includes('plugins/native.client')) {
          return [{ ...(typeof plugin === 'object' ? plugin : {}), src: vitestNative, mode: 'client' as const }]
        }
        return [plugin]
      })
    })
  }
})
