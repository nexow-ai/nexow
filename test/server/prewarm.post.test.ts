// @vitest-environment node
// The platform pre-warm is a no-op since AI runs on OpenRouter, which does not honour
// `max_tokens: 0` (it answers and bills instead). The route stays for older clients and
// the mobile app: it answers without calling a model or opening a credit hold.
import { describe, it, expect, vi } from 'vitest'

vi.stubGlobal('defineEventHandler', (h: unknown) => h)

describe('POST /api/widgets/prewarm', () => {
  it('answers with no usage and spends nothing', async () => {
    const handler = (await import('~~/server/api/widgets/prewarm.post')).default as unknown as (e: unknown) => unknown
    expect(handler({})).toEqual({ usage: null })
  })
})
