// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { downloadMedia, MediaDownloadError } from '~/widgets/mediaDownload'

const ok = (body: BodyInit, headers: Record<string, string>) => new Response(body, { status: 200, headers })

describe('downloadMedia', () => {
  it('returns the blob with the format and name the server reported', async () => {
    const fetcher = vi.fn(async () => ok(new Uint8Array([1, 2, 3]), { 'x-nexow-media-ext': 'pdf', 'x-nexow-media-kind': 'pdf', 'x-nexow-media-name': encodeURIComponent('Q1 résumé.pdf') })) as unknown as typeof fetch
    const m = await downloadMedia('https://a.dev/x', { fetcher })
    expect(m).toMatchObject({ ext: 'pdf', kind: 'pdf', name: 'Q1 résumé.pdf' })
    expect(m.blob.size).toBe(3)
    const [url, init] = vi.mocked(fetcher).mock.calls[0]!
    expect(url).toBe('/api/embeds/media/fetch')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ url: 'https://a.dev/x' })
  })

  it('turns an error response into a MediaDownloadError with the server message', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ statusMessage: 'That URL is not an image, video or PDF a widget can hold' }), { status: 415 })) as unknown as typeof fetch
    await expect(downloadMedia('https://a.dev/x', { fetcher })).rejects.toMatchObject({ status: 415, message: expect.stringMatching(/not an image/) })
    await expect(downloadMedia('https://a.dev/x', { fetcher })).rejects.toBeInstanceOf(MediaDownloadError)
  })

  it('refuses a body that arrives without a format', async () => {
    const fetcher = vi.fn(async () => ok('x', {})) as unknown as typeof fetch
    await expect(downloadMedia('https://a.dev/x', { fetcher })).rejects.toThrow(/without a format/)
  })
})
