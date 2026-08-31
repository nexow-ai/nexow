import { describe, it, expect } from 'vitest'
import { sanitizeCode, sanitizeTree } from '~/codegen/sanitize'

// A tree is committed as `files`, and commitFields takes the entry from THERE — so the
// sanitizer has to run over the tree; a cleaned `code` string on the side changed nothing
// that was stored.
describe('sanitizeTree', () => {
  it('strips a stray fence from every .js file and leaves data files alone', () => {
    const files = [
      { path: 'index.js', code: '```js\nexport async function render(ctx){}\n```' },
      { path: 'lib/a.js', code: '```\nexport const a = 1\n```' },
      { path: 'data.json', code: '```json\n{"a":1}\n```' }
    ]
    expect(sanitizeTree(files)).toEqual([
      { path: 'index.js', code: 'export async function render(ctx){}' },
      { path: 'lib/a.js', code: 'export const a = 1' },
      { path: 'data.json', code: '```json\n{"a":1}\n```' }
    ])
  })

  it('agrees with sanitizeCode on the entry', () => {
    const raw = "I don't have enough context.\nexport async function render(ctx) { ctx.mount.textContent = 'x' }"
    expect(sanitizeTree([{ path: 'index.js', code: raw }])[0]!.code).toBe(sanitizeCode(raw))
  })
})
