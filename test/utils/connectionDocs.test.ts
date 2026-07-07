// Guards the invariant the MarkdownView v-html sink's safety rests on (#58): the
// only thing that reaches it is a BUNDLED connection doc. loadDoc() resolves solely
// against the compiled-in import.meta.glob of app/assets/connections/docs/**; there is
// no code path that returns arbitrary/user/network input. A missing path is null, so
// an attacker-controlled `relPath` can only ever yield bundled content or nothing.

import { describe, it, expect } from 'vitest'
import { listDocs, loadDoc } from '~/connections/connectionDocs'

describe('connectionDocs (bundled-source invariant for the v-html sink)', () => {
  it('lists only bundled docs, in `venue/DOC.md` form', () => {
    const docs = listDocs()
    expect(docs.length).toBeGreaterThan(0)
    // Every entry is a relative path with no traversal / absolute / URL prefix.
    for (const d of docs) {
      expect(d).not.toMatch(/^([./\\]|https?:)/)
      expect(d).not.toContain('..')
      expect(d.endsWith('.md')).toBe(true)
    }
  })

  it('loadDoc returns bundled content for a real doc', async () => {
    const known = listDocs()[0]!
    const text = await loadDoc(known)
    expect(typeof text).toBe('string')
    expect((text as string).length).toBeGreaterThan(0)
  })

  it('loadDoc returns null for anything not in the bundle (no arbitrary input path)', async () => {
    expect(await loadDoc('__does_not_exist__/nope.md')).toBeNull()
    // A traversal attempt can't escape the bundled set either.
    expect(await loadDoc('../../../etc/passwd')).toBeNull()
    expect(await loadDoc('https://evil.example/x.md')).toBeNull()
  })
})
