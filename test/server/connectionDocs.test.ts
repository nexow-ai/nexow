// @vitest-environment node
//
// Unit tests for the backend docs loader `server/utils/connectionDocs.ts`. It
// reads from Nitro's `useStorage('assets:connection-docs')`, an auto-imported
// global that doesn't exist in a bare node test — so we install a fake storage on
// `globalThis` (same bridging approach as the other server tests) and assert the
// path<->key normalization and the brief truncation contract.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'

function fakeStorage(items: Record<string, string>) {
  return {
    getItem: vi.fn(async (key: string) => (key in items ? items[key] : null)),
    getKeys: vi.fn(async () => Object.keys(items))
  }
}

let storage: ReturnType<typeof fakeStorage>

beforeEach(() => {
  storage = fakeStorage({
    'oanda:OANDA.md': '  EUR_USD is the main pair.  ',
    'oanda:v20:endpoints:Order.md': 'x'.repeat(5000)
  })
  vi.stubGlobal('useStorage', (ns: string) => {
    expect(ns).toBe('assets:connection-docs')
    return storage
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('server connectionDocs', () => {
  it('reads a doc by its docs/-relative POSIX path (slash → unstorage key)', async () => {
    const { loadServerDoc } = await import('~~/server/utils/connectionDocs')
    expect(await loadServerDoc('oanda/OANDA.md')).toBe('  EUR_USD is the main pair.  ')
    expect(storage.getItem).toHaveBeenCalledWith('oanda:OANDA.md')
  })

  it('returns null for a missing doc', async () => {
    const { loadServerDoc } = await import('~~/server/utils/connectionDocs')
    expect(await loadServerDoc('nope/MISSING.md')).toBeNull()
  })

  it('trims a brief and caps it at maxChars with a truncation marker', async () => {
    const { loadServerBrief } = await import('~~/server/utils/connectionDocs')
    expect(await loadServerBrief('oanda/OANDA.md')).toBe('EUR_USD is the main pair.') // trimmed
    const capped = await loadServerBrief('oanda/v20/endpoints/Order.md', 100)
    expect(capped!.slice(0, 100)).toHaveLength(100)
    // The marker names the path that returns the rest, so a truncated brief is a
    // retrieval the model can perform rather than a dead end.
    expect(capped).toContain("get_venue_doc('oanda/v20/endpoints/Order.md')")
    expect(capped).toContain('first 100 characters')
  })

  it('lists every doc path in docs/-relative form (key → slash)', async () => {
    const { listServerDocs } = await import('~~/server/utils/connectionDocs')
    expect(await listServerDocs()).toEqual(['oanda/OANDA.md', 'oanda/v20/endpoints/Order.md'])
  })
})
