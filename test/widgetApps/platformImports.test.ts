// @vitest-environment node
//
// The deploy-time link of `@nexow/processors`: every import form is pointed at the
// processors.mjs both engines ship at the deployment root, at the right depth, and
// nothing else in the module is touched.

import { describe, it, expect } from 'vitest'
import { PROCESSORS_SPECIFIER } from '~/codegen/backendLint'
import {
  PLATFORM_PROCESSORS_MODULE,
  PROCESSORS_IMPORT_SPECIFIER,
  linkPlatformImports,
  processorsImportFor
} from '~~/server/utils/widgetApps/platformImports'

describe('linkPlatformImports', () => {
  it('is the specifier the backend lint allows', () => {
    expect(PROCESSORS_IMPORT_SPECIFIER).toBe(PROCESSORS_SPECIFIER)
    expect(PLATFORM_PROCESSORS_MODULE).toBe('processors.mjs')
  })

  it('resolves relative to the importing module', () => {
    expect(processorsImportFor('backend/index.js')).toBe('../processors.mjs')
    expect(processorsImportFor('backend/lib/rules.js')).toBe('../../processors.mjs')
    expect(processorsImportFor('backend/a/b/c.mjs')).toBe('../../../processors.mjs')
  })

  it('rewrites static, re-export, side-effect and dynamic imports in either quote style', () => {
    const code = [
      "import { PROCESSORS, runProcessor } from '@nexow/processors'",
      'export { rsiValue } from "@nexow/processors"',
      "import '@nexow/processors'",
      "const lib = await import( '@nexow/processors' )",
      "import { x } from './lib/x.js'"
    ].join('\n')
    const [out] = linkPlatformImports([{ path: 'backend/index.js', code }])
    expect(out!.code).toBe([
      "import { PROCESSORS, runProcessor } from '../processors.mjs'",
      'export { rsiValue } from "../processors.mjs"',
      "import '../processors.mjs'",
      "const lib = await import( '../processors.mjs' )",
      "import { x } from './lib/x.js'"
    ].join('\n'))
  })

  it('leaves modules without the specifier as the same object, and lookalikes alone', () => {
    const plain = { path: 'backend/index.js', code: "import { a } from './a.js'\n" }
    const lookalike = { path: 'backend/b.js', code: "import { a } from '@nexow/processors-extra'\nconst s = 'see @nexow/processors docs'\n" }
    const [p, l] = linkPlatformImports([plain, lookalike])
    expect(p).toBe(plain)
    expect(l!.code).toBe(lookalike.code)
  })
})
