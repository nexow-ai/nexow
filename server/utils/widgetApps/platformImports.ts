// Linking a backend's platform import to the module the engine ships beside it.
//
// `import { PROCESSORS } from '@nexow/processors'` is the one bare specifier a
// backend may write (app/codegen/backendLint.ts allows exactly this one; every
// converted bot uses it). Neither engine has a resolver for it — a user Worker
// resolves imports against the uploaded module names, and the node engine's temp
// dir has no node_modules — so at deploy the specifier is rewritten to a RELATIVE
// path to `processors.mjs`, which both engines upload/write at the deployment root
// next to the prelude (generated from app/widgets/apps/processors.ts by
// scripts/gen-widget-processors.mjs). A relative import resolves the same way on
// workerd and on Node, so the two engines cannot drift on it.
//
// Pure; the author's stored files are never touched — only the copy being uploaded.

import type { EngineModule } from './engine'

/** The bare specifier backends import (mirrors backendLint's PROCESSORS_SPECIFIER;
 *  test/widgetApps/platformImports.test.ts keeps the two equal). */
export const PROCESSORS_IMPORT_SPECIFIER = '@nexow/processors'
/** Where the engines put the library: the deployment root, beside prelude/index. */
export const PLATFORM_PROCESSORS_MODULE = 'processors.mjs'

// `from '…'` (static import / re-export), `import '…'` (side effect), `import('…')`.
const SPECIFIER_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"])@nexow\/processors\2/g

/** `backend/index.js` → `../processors.mjs`; `backend/lib/x.js` → `../../processors.mjs`. */
export function processorsImportFor(modulePath: string): string {
  const depth = modulePath.split('/').length - 1
  return `${'../'.repeat(Math.max(1, depth))}${PLATFORM_PROCESSORS_MODULE}`
}

/** The modules with every `@nexow/processors` import pointed at the shipped file. */
export function linkPlatformImports(modules: readonly EngineModule[]): EngineModule[] {
  return modules.map((m) => {
    if (!m.code.includes(PROCESSORS_IMPORT_SPECIFIER)) return m
    const target = processorsImportFor(m.path)
    return { ...m, code: m.code.replace(SPECIFIER_RE, (_all, lead: string, quote: string) => `${lead}${quote}${target}${quote}`) }
  })
}
