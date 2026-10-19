// Vitest stand-in for the `#nexow-widget-apps-prelude` Nitro virtual module
// (nuxt.config.ts). Nitro inlines the prelude sources at build time; the test
// runner has no Nitro, so vitest.config.ts aliases the module id here and we read
// the same files from disk. Keeping the REAL sources (not fixtures) means the
// wfp engine tests assert that what would be uploaded is what is on disk.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { preludeDir } from '~~/server/utils/widgetApps/nodeEngine'

export const index: string = readFileSync(join(preludeDir(), 'index.mjs'), 'utf8')
export const ctx: string = readFileSync(join(preludeDir(), 'ctx.mjs'), 'utf8')
export const processors: string = readFileSync(join(preludeDir(), 'processors.mjs'), 'utf8')

export default { index, ctx, processors }
