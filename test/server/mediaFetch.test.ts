// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MEDIA_FETCH_MAX_BYTES, fetchMedia, mediaFileName, readCapped, sniffMediaExt } from '~~/server/utils/mediaFetch'

const bytes = (...n: number[]) => Uint8Array.from([...n, ...new Array(Math.max(0, 16 - n.length)).fill(0)])
const asc = (s: string, at = 0, into = new Uint8Array(32)) => { [...s].forEach((c, i) => { into[at + i] = c.charCodeAt(0) }); return into }

const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
const PDF = asc('%PDF-1.7\n')

function respond(body: Uint8Array | string, init: ResponseInit = {}) {
  return new Response(body as BodyInit, { status: 200, ...init })
}

afterEach(() => vi.unstubAllGlobals())

describe('sniffMediaExt', () => {
  it('recognises what a widget can hold by magic bytes', () => {
    expect(sniffMediaExt(PNG)).toBe('png')
    expect(sniffMediaExt(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('jpg')
    expect(sniffMediaExt(asc('GIF89a'))).toBe('gif')
    expect(sniffMediaExt(asc('WEBP', 8, asc('RIFF')))).toBe('webp')
    expect(sniffMediaExt(PDF)).toBe('pdf')
    expect(sniffMediaExt(bytes(0x1a, 0x45, 0xdf, 0xa3))).toBe('webm')
    expect(sniffMediaExt(asc('ftypisom', 4))).toBe('mp4')
    expect(sniffMediaExt(asc('ftypqt  ', 4))).toBe('mov')
    expect(sniffMediaExt(asc('ftypavif', 4))).toBe('avif')
    expect(sniffMediaExt(asc('ID3\u0004'))).toBe('mp3')
    expect(sniffMediaExt(asc('WAVE', 8, asc('RIFF')))).toBe('wav')
    expect(sniffMediaExt(asc('fLaC'))).toBe('flac')
  })

  it('refuses documents, scripts, SVG, zips and short input whatever they are called', () => {
    expect(sniffMediaExt(asc('<!doctype html><html>'))).toBeNull()
    expect(sniffMediaExt(asc('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(sniffMediaExt(bytes(0x50, 0x4b, 0x03, 0x04))).toBeNull()
    expect(sniffMediaExt(asc('#!/bin/sh\nrm -rf'))).toBeNull()
    expect(sniffMediaExt(new Uint8Array(4))).toBeNull()
  })
})

describe('mediaFileName', () => {
  it('prefers the header, strips paths and falls back to "download"', () => {
    const u = new URL('https://x.dev/a/b/photo%20one.jpeg?x=1')
    expect(mediaFileName(u, null, 'jpg')).toBe('photo one.jpg')
    expect(mediaFileName(u, 'attachment; filename="../../etc/passwd"', 'png')).toBe('passwd.png')
    expect(mediaFileName(new URL('https://x.dev/'), null, 'pdf')).toBe('download.pdf')
  })
})

describe('readCapped', () => {
  it('refuses on a declared size and on a body that outgrows its declaration', async () => {
    await expect(readCapped(respond('x', { headers: { 'content-length': '999' } }), 100)).rejects.toThrow(/larger than/)
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(60)); c.enqueue(new Uint8Array(60)); c.close() } })
    await expect(readCapped(new Response(stream), 100)).rejects.toThrow(/larger than/)
  })

  it('returns the bytes when they fit', async () => {
    const out = await readCapped(respond(new Uint8Array([1, 2, 3])), 100)
    expect([...out]).toEqual([1, 2, 3])
  })
})

describe('fetchMedia', () => {
  it('downloads, names and types the file by its bytes, not its headers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(PDF, { headers: { 'content-type': 'text/html' } })))
    const m = await fetchMedia('https://files.example.com/docs/Report%20Q1.php')
    expect(m).toMatchObject({ ext: 'pdf', mime: 'application/pdf', kind: 'pdf', name: 'Report Q1.pdf' })
  })

  it('rejects non-https, private hosts and credentials before any request', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    for (const u of ['http://example.com/a.png', 'https://localhost/a.png', 'https://127.0.0.1/a.png', 'https://169.254.169.254/latest', 'https://user:pw@example.com/a.png', 'file:///etc/passwd']) {
      await expect(fetchMedia(u)).rejects.toThrow()
    }
    expect(f).not.toHaveBeenCalled()
  })

  it('re-checks every redirect hop: a public URL cannot bounce into the metadata service', async () => {
    const f = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } }))
    vi.stubGlobal('fetch', f)
    await expect(fetchMedia('https://example.com/a.png')).rejects.toThrow(/not reachable/)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('refuses HTML served at an image URL, upstream errors and oversize', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond('<!doctype html><html>hello world</html>', { headers: { 'content-type': 'image/png' } })))
    await expect(fetchMedia('https://example.com/a.png')).rejects.toMatchObject({ statusCode: 415 })
    vi.stubGlobal('fetch', vi.fn(async () => respond('nope', { status: 404 })))
    await expect(fetchMedia('https://example.com/a.png')).rejects.toMatchObject({ statusCode: 502 })
    vi.stubGlobal('fetch', vi.fn(async () => respond(PNG, { headers: { 'content-length': String(MEDIA_FETCH_MAX_BYTES + 1) } })))
    await expect(fetchMedia('https://example.com/big.png')).rejects.toMatchObject({ statusCode: 413 })
  })
})
