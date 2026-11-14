// Writes the widget sandbox document — SANDBOX_SRCDOC from app/widgets/sandbox.ts, the
// exact document the web host loads into every widget frame — to $NEXOW_SANDBOX_OUT.
//
// Run by desktop/app/build.rs, which embeds the result in the desktop binary, so the
// native host boots widgets in the same runtime as the web app. It is the STATIC
// document (no app origin in its CSP): the desktop app has no same-origin proxy yet,
// which is what that origin is for. Needs the repo's `~` alias, so it runs through jiti:
//
//   JITI_ALIAS='{"~":"<repo>/app"}' NEXOW_SANDBOX_OUT=out.html bun node_modules/jiti/lib/jiti-cli.mjs desktop/scripts/emit-sandbox.ts

import { writeFileSync } from 'node:fs'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'

const out = process.env.NEXOW_SANDBOX_OUT
if (!out) {
  console.error('emit-sandbox: set NEXOW_SANDBOX_OUT to the file to write')
  process.exit(2)
}
writeFileSync(out, SANDBOX_SRCDOC)
