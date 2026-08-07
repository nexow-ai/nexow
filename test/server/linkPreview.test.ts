// @vitest-environment node
//
// Link preview resolution for saved board items. Two things matter here and are
// pinned below:
//   1. Everything it returns came from an untrusted page, so every URL it hands
//      back (og:image, og:url) must survive the same host gate as the shared URL
//      — a scraped thumbnail is attacker-controlled input we would render.
//   2. A third party refusing to unfurl must NEVER fail the save. Instagram
//      blocks unfurlers routinely; the tile degrades, the link still lands.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { decodeHtmlEntities, detectLinkProvider, parseHtmlPreview, resolveLinkPreview } from '~~/server/utils/linkPreview'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function mockFetch(impl: (url: string) => Response | Promise<Response>) {
  const spy = vi.fn(async (input: unknown) => impl(String(input)))
  globalThis.fetch = spy as unknown as typeof fetch
  return spy
}

function html(body: string): Response {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
}

describe('provider detection', () => {
  it('maps the platforms people actually share from, including short domains', () => {
    expect(detectLinkProvider('https://www.tiktok.com/@user/video/123')).toBe('tiktok')
    expect(detectLinkProvider('https://vm.tiktok.com/ZMabc/')).toBe('tiktok')
    expect(detectLinkProvider('https://youtu.be/dQw4w9WgXcQ')).toBe('youtube')
    expect(detectLinkProvider('https://m.youtube.com/watch?v=1')).toBe('youtube')
    expect(detectLinkProvider('https://www.instagram.com/reel/abc/')).toBe('instagram')
    expect(detectLinkProvider('https://x.com/a/status/1')).toBe('x')
    expect(detectLinkProvider('https://example.com/post')).toBe('web')
    expect(detectLinkProvider('not a url')).toBe('web')
  })

  it('does not match a lookalike host that merely ends in the brand string', () => {
    expect(detectLinkProvider('https://nottiktok.com/x')).toBe('web')
    expect(detectLinkProvider('https://evil-youtube.com/x')).toBe('web')
  })
})

describe('html preview parsing', () => {
  it('reads og tags in either attribute order and decodes entities', () => {
    const preview = parseHtmlPreview(`
      <html><head>
        <meta property="og:title" content="Ben &amp; Jerry&#39;s">
        <meta content="A description" property="og:description">
        <meta property="og:image" content="https://cdn.example.com/a.jpg">
        <meta property="og:site_name" content="Example">
      </head></html>
    `)
    expect(preview.title).toBe("Ben & Jerry's")
    expect(preview.description).toBe('A description')
    expect(preview.thumbnailUrl).toBe('https://cdn.example.com/a.jpg')
    expect(preview.siteName).toBe('Example')
  })

  it('falls back to twitter card tags, then to the title element', () => {
    expect(parseHtmlPreview('<meta name="twitter:title" content="Card title">').title).toBe('Card title')
    expect(parseHtmlPreview('<html><head><title>Plain title</title></head></html>').title).toBe('Plain title')
  })

  it('drops thumbnails that are not https public URLs', () => {
    expect(parseHtmlPreview('<meta property="og:image" content="http://cdn.example.com/a.jpg">').thumbnailUrl)
      .toBeUndefined()
    expect(parseHtmlPreview('<meta property="og:image" content="javascript:alert(1)">').thumbnailUrl)
      .toBeUndefined()
    expect(parseHtmlPreview('<meta property="og:image" content="https://127.0.0.1/a.jpg">').thumbnailUrl)
      .toBeUndefined()
    expect(parseHtmlPreview('<meta property="og:image" content="https://localhost/a.jpg">').thumbnailUrl)
      .toBeUndefined()
  })

  it('decodes numeric and named entities, leaving unknown ones alone', () => {
    expect(decodeHtmlEntities('a &amp; b &#39;c&#39; &#x27;d&#x27; &unknown;')).toBe("a & b 'c' 'd' &unknown;")
  })
})

describe('resolveLinkPreview', () => {
  it('prefers keyless oEmbed for the platforms that offer it', async () => {
    const called: string[] = []
    mockFetch((url) => {
      called.push(url)
      return new Response(
        JSON.stringify({ title: 'A dance', author_name: '@someone', thumbnail_url: 'https://p16.tiktokcdn.com/x.jpg' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    const preview = await resolveLinkPreview('https://www.tiktok.com/@someone/video/123')
    expect(preview).toMatchObject({
      provider: 'tiktok',
      title: 'A dance',
      authorName: '@someone',
      thumbnailUrl: 'https://p16.tiktokcdn.com/x.jpg'
    })
    // oEmbed answered — no reason to also scrape the page.
    expect(called).toEqual([
      `https://www.tiktok.com/oembed?url=${encodeURIComponent('https://www.tiktok.com/@someone/video/123')}&format=json`
    ])
  })

  it('scrapes og tags when there is no oEmbed endpoint', async () => {
    mockFetch(() => html('<meta property="og:title" content="An article"><meta property="og:image" content="https://cdn.example.com/a.png">'))
    const preview = await resolveLinkPreview('https://example.com/post')
    expect(preview).toMatchObject({
      provider: 'web',
      title: 'An article',
      thumbnailUrl: 'https://cdn.example.com/a.png'
    })
  })

  it('degrades to url + provider when the page blocks unfurlers', async () => {
    mockFetch(() => new Response('nope', { status: 403 }))
    expect(await resolveLinkPreview('https://www.instagram.com/reel/abc/')).toEqual({
      url: 'https://www.instagram.com/reel/abc/',
      provider: 'instagram'
    })
  })

  it('degrades when the network throws outright', async () => {
    mockFetch(() => {
      throw new Error('ECONNRESET')
    })
    expect(await resolveLinkPreview('https://youtu.be/abc')).toEqual({
      url: 'https://youtu.be/abc',
      provider: 'youtube'
    })
  })

  it('rejects URLs that could reach our own network', async () => {
    mockFetch(() => html('<title>internal</title>'))
    await expect(resolveLinkPreview('http://example.com')).rejects.toThrow()
    await expect(resolveLinkPreview('https://127.0.0.1/admin')).rejects.toThrow()
    await expect(resolveLinkPreview('https://localhost:443/admin')).rejects.toThrow()
    await expect(resolveLinkPreview('https://10.0.0.5/admin')).rejects.toThrow()
    await expect(resolveLinkPreview('https://user:pw@example.com/')).rejects.toThrow()
    await expect(resolveLinkPreview('')).rejects.toThrow()
  })

  it('retries oEmbed with the resolved url — the share sheet only hands out short links', async () => {
    // This is the real TikTok path: the app shares vm.tiktok.com/…, whose
    // oEmbed endpoint rejects the short form outright. Only after following the
    // redirect can we ask for the caption + creator + hosted thumbnail.
    const called: string[] = []
    mockFetch((url) => {
      called.push(url)
      if (url.includes('/oembed') && url.includes('vm.tiktok.com')) {
        return new Response('bad url', { status: 400 })
      }
      if (url.includes('/oembed')) {
        return new Response(
          JSON.stringify({ title: 'The real caption', author_name: '@creator', thumbnail_url: 'https://p16.tiktokcdn.com/x.jpg' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      const res = html('<meta property="og:title" content="TikTok"><meta property="og:url" content="https://www.tiktok.com/@creator/video/9">')
      Object.defineProperty(res, 'url', { value: 'https://www.tiktok.com/@creator/video/9' })
      return res
    })

    const preview = await resolveLinkPreview('https://vm.tiktok.com/ZMabc/')
    expect(preview).toMatchObject({
      provider: 'tiktok',
      // oEmbed wins the merge — "TikTok" from og: is not a title anyone wants.
      title: 'The real caption',
      authorName: '@creator',
      thumbnailUrl: 'https://p16.tiktokcdn.com/x.jpg',
      canonicalUrl: 'https://www.tiktok.com/@creator/video/9'
    })
    expect(called).toHaveLength(3)
    expect(called[2]).toContain(encodeURIComponent('https://www.tiktok.com/@creator/video/9'))
  })

  it('does not retry oEmbed when the url did not redirect anywhere', async () => {
    const called: string[] = []
    mockFetch((url) => {
      called.push(url)
      if (url.includes('/oembed')) return new Response('nope', { status: 404 })
      return html('<meta property="og:title" content="A clip">')
    })
    const preview = await resolveLinkPreview('https://www.tiktok.com/@a/video/1')
    expect(preview.title).toBe('A clip')
    // oEmbed, page — and no pointless third call to the same endpoint.
    expect(called).toHaveLength(2)
  })

  // normalizeWebEmbedUrl gates the URL we were GIVEN. With `redirect: 'follow'`
  // nothing looked at where it went, so a public page that 302s inward was
  // fetched and its <title>/og: tags came back to the caller — a reader for
  // anything reachable from the deployment's egress, driven by a saved link.
  it('does not follow a redirect into a private host', async () => {
    const called: string[] = []
    mockFetch((url) => {
      called.push(url)
      if (url === 'https://example.com/post') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' }
        })
      }
      return html('<title>internal admin console</title>')
    })

    const preview = await resolveLinkPreview('https://example.com/post')
    // Degrades to the bare record, exactly like any other uncooperative page.
    expect(preview).toEqual({ url: 'https://example.com/post', provider: 'web' })
    // The decisive assertion: the private hop was never requested at all.
    expect(called).toEqual(['https://example.com/post'])
  })

  it('still follows an ordinary public redirect', async () => {
    const called: string[] = []
    mockFetch((url) => {
      called.push(url)
      if (url === 'https://bit.ly/xyz') {
        return new Response(null, { status: 301, headers: { location: 'https://example.com/real' } })
      }
      return html('<meta property="og:title" content="A clip">')
    })

    const preview = await resolveLinkPreview('https://bit.ly/xyz')
    expect(preview.title).toBe('A clip')
    expect(called).toEqual(['https://bit.ly/xyz', 'https://example.com/real'])
  })

  it('re-detects the provider behind a short link and records where it landed', async () => {
    mockFetch(() => {
      const res = html('<meta property="og:title" content="A clip">')
      // Response.url is read-only; redirects surface through it.
      Object.defineProperty(res, 'url', { value: 'https://www.tiktok.com/@a/video/9' })
      return res
    })
    // vm.tiktok.com already detects as tiktok, so use a neutral shortener to
    // prove the re-detection actually runs on the FINAL url.
    const preview = await resolveLinkPreview('https://bit.ly/xyz')
    expect(preview.provider).toBe('tiktok')
    expect(preview.canonicalUrl).toBe('https://www.tiktok.com/@a/video/9')
  })
})
