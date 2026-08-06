// @vitest-environment node
//
// Pure-logic tests for app/connections/scanWidgetCode.ts: the static heuristics
// that flag generated widget code doomed to fail under the sandbox CSP (direct
// network calls, a raw external image src) or that use the cross-player
// ctx.usage.record channel (drives the header disclosure badge). No Nuxt
// environment needed — the `~` alias still resolves (see vitest.config.ts).

import { describe, it, expect } from 'vitest'
import {
  detectDirectNetworkCalls,
  detectRawExternalImageSrc,
  detectRawExternalVideoSrc,
  detectsUsageRecording,
  scanWidgetCode
} from '~/connections/scanWidgetCode'

describe('detectDirectNetworkCalls', () => {
  it('flags fetch/XHR/WebSocket/EventSource/sendBeacon', () => {
    expect(detectDirectNetworkCalls("fetch('https://api.example.com')")).toEqual(['fetch()'])
    expect(detectDirectNetworkCalls('new WebSocket(url)')).toEqual(['WebSocket()'])
    expect(detectDirectNetworkCalls('navigator.sendBeacon(url, data)')).toEqual(['navigator.sendBeacon()'])
  })

  it('ignores a CDN import() and clean code', () => {
    expect(detectDirectNetworkCalls("await import('https://esm.sh/lightweight-charts@4')")).toEqual([])
    expect(detectDirectNetworkCalls('ctx.data.history({ provider: "binance" })')).toEqual([])
    expect(detectDirectNetworkCalls('')).toEqual([])
  })
})

describe('scanWidgetCode', () => {
  it('collects explicit provider literals', () => {
    const out = scanWidgetCode("ctx.data.history({ provider: 'binance' }); ctx.data.query({ provider: 'clickhouse' })")
    expect(out.venueIds).toEqual(['binance', 'clickhouse'])
    expect(out.custom).toBeNull()
  })

  it('flags a custom fetch and names its non-CDN host once', () => {
    const out = scanWidgetCode("fetch('https://api.example.com/x'); fetch('https://api.example.com/y')")
    expect(out.custom).toEqual({ hosts: ['api.example.com'] })
  })

  it('does not attribute a module CDN host as a custom data source', () => {
    const out = scanWidgetCode("fetch('https://esm.sh/pkg'); fetch('https://api.example.com')")
    expect(out.custom?.hosts).toEqual(['api.example.com'])
  })
})

describe('detectRawExternalImageSrc', () => {
  it('flags a literal external URL in a src attribute', () => {
    expect(detectRawExternalImageSrc('el.innerHTML = \'<img src="https://photos.example.com/cat.jpg">\'')).toBe(true)
  })

  it('flags a literal external URL assigned to .src', () => {
    expect(detectRawExternalImageSrc("img.src = 'https://photos.example.com/cat.jpg'")).toBe(true)
  })

  it('does not flag ctx.image(url) usage', () => {
    expect(detectRawExternalImageSrc('img.src = ctx.image(url)')).toBe(false)
    expect(detectRawExternalImageSrc('el.innerHTML = `<img src="${ctx.image(url)}">`')).toBe(false)
  })

  it('does not flag data:/blob: URLs', () => {
    expect(detectRawExternalImageSrc('img.src = "data:image/png;base64,AAAA"')).toBe(false)
    expect(detectRawExternalImageSrc('img.src = blobUrl')).toBe(false)
  })

  it('does not flag a host already allowed in img-src', () => {
    expect(detectRawExternalImageSrc('img.src = "https://fonts.gstatic.com/x.woff2"')).toBe(false)
  })

  it('is false for empty code', () => {
    expect(detectRawExternalImageSrc('')).toBe(false)
  })
})

describe('detectRawExternalVideoSrc', () => {
  it('flags a literal external URL in a <video>/<source> src attribute', () => {
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<video src="https://cdn.example.com/clip.mp4">\'')).toBe(true)
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<source src="https://cdn.example.com/clip.webm">\'')).toBe(true)
  })

  it('flags a literal external URL assigned to a video/player-named .src', () => {
    expect(detectRawExternalVideoSrc("videoEl.src = 'https://cdn.example.com/clip.mp4'")).toBe(true)
    expect(detectRawExternalVideoSrc("player.src = 'https://cdn.example.com/clip.mp4'")).toBe(true)
  })

  it('does not flag ctx.video(url) usage', () => {
    expect(detectRawExternalVideoSrc('videoEl.src = ctx.video(url)')).toBe(false)
    expect(detectRawExternalVideoSrc('el.innerHTML = `<video src="${ctx.video(url)}">`')).toBe(false)
  })

  it('does not flag an unrelated .src assignment (e.g. an <img>)', () => {
    expect(detectRawExternalVideoSrc("img.src = 'https://photos.example.com/cat.jpg'")).toBe(false)
  })

  it('does not flag data:/blob: URLs or a host already allowed in media-src', () => {
    expect(detectRawExternalVideoSrc('videoEl.src = "data:video/mp4;base64,AAAA"')).toBe(false)
    expect(detectRawExternalVideoSrc('el.innerHTML = \'<video src="https://esm.sh/x.mp4">\'')).toBe(false)
  })

  it('is false for empty code', () => {
    expect(detectRawExternalVideoSrc('')).toBe(false)
  })
})

describe('detectsUsageRecording', () => {
  it('flags a ctx.usage.record( call, with or without spacing', () => {
    expect(detectsUsageRecording('await ctx.usage.record({ score })')).toBe(true)
    expect(detectsUsageRecording('ctx.usage . record( data )')).toBe(true)
  })

  it('does not flag ctx.usage.list or unrelated code', () => {
    expect(detectsUsageRecording('await ctx.usage.list({ limit: 10 })')).toBe(false)
    expect(detectsUsageRecording('ctx.store.put("x", 1)')).toBe(false)
    expect(detectsUsageRecording('')).toBe(false)
  })
})
