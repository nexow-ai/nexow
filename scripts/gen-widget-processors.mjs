// Generates server/widgetApps/prelude/processors.mjs — the `@nexow/processors` module
// every widget-app backend may import — from app/widgets/apps/processors.ts.
//
// The prelude is plain ESM uploaded as source text (a user Worker has no bundler and
// no filesystem), so the TypeScript library has to exist as JavaScript beside
// index.mjs and ctx.mjs. Its only import is type-only, so stripping types is the whole
// transform. Checked in rather than built so the Workers bundle, `nuxt dev` and vitest
// all read the same file; test/widgetApps/processorsModule.test.ts fails when it is
// stale. Regenerate after editing processors.ts:
//
//   bun run gen:processors

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'

const SOURCE = fileURLToPath(new URL('../app/widgets/apps/processors.ts', import.meta.url))
export const PROCESSORS_MODULE_PATH = fileURLToPath(new URL('../server/widgetApps/prelude/processors.mjs', import.meta.url))

const HEADER = `// GENERATED from app/widgets/apps/processors.ts by scripts/gen-widget-processors.mjs.
// Do not edit: run \`bun run gen:processors\` after changing the TypeScript source.
// Uploaded beside the prelude as processors.mjs; backend imports of
// '@nexow/processors' are rewritten to it at deploy (server/utils/widgetApps/platformImports.ts).
`

/** The module text the generator writes, from the current TypeScript source. */
export async function buildProcessorsModule() {
  const ts = readFileSync(SOURCE, 'utf8')
  const out = await transform(ts, { loader: 'ts', format: 'esm', target: 'es2022', legalComments: 'none' })
  if (/^\s*import\s/m.test(out.code)) throw new Error('processors.ts gained a runtime import — the prelude module must stay dependency-free')
  return HEADER + out.code
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const code = await buildProcessorsModule()
  writeFileSync(PROCESSORS_MODULE_PATH, code)
  console.log(`wrote ${PROCESSORS_MODULE_PATH} (${code.length} chars)`)
}
