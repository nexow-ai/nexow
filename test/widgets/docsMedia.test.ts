import { describe, it, expect } from 'vitest'
import {
  docAssetKind,
  docAssetRef,
  docAssetRefs,
  fromEditorMarkdown,
  isMermaidLang,
  toEditorMarkdown
} from '~/widgets/docsMedia'

describe('docAssetRef — a doc pointing at one of its widget files', () => {
  it('reads assets/ paths, with or without ./ and a query or hash', () => {
    expect(docAssetRef('assets/board.png')).toBe('assets/board.png')
    expect(docAssetRef('./assets/board.png')).toBe('assets/board.png')
    expect(docAssetRef('assets/demo.mp4#t=3')).toBe('assets/demo.mp4')
    expect(docAssetRef(' assets/a/b.webp ')).toBe('assets/a/b.webp')
  })

  it('refuses everything that is not a file of the widget', () => {
    for (const src of ['https://x.io/assets/a.png', '/assets/a.png', 'assets/../index.js', 'assets//a.png', 'lib/a.png', '', null, undefined]) {
      expect(docAssetRef(src as string)).toBeNull()
    }
  })

  it('tells a video from a picture by its extension', () => {
    expect(docAssetKind('assets/demo.mp4')).toBe('video')
    expect(docAssetKind('assets/demo.WEBM')).toBe('video')
    expect(docAssetKind('assets/board.png')).toBe('image')
    expect(docAssetKind('assets/notes')).toBeNull()
  })
})

describe('docAssetRefs — every file a page embeds', () => {
  it('collects image and link targets once, in order', () => {
    const md = [
      '# Board',
      '![The board](assets/board.png "Title")',
      'Watch [the demo](assets/demo.mp4) or ![again](<assets/demo.mp4>)',
      '[docs](https://example.com/assets/x.png)'
    ].join('\n')
    expect(docAssetRefs(md)).toEqual(['assets/board.png', 'assets/demo.mp4'])
  })
})

describe('the editor round trip', () => {
  it('swaps assets/ paths for loadable URLs and back, exactly', () => {
    const md = '![Board](assets/board.png)\n\n![Clip](assets/clip.mp4)\n\n[site](https://nexow.ai)'
    const urls: Record<string, string> = {
      'assets/board.png': 'blob:http://localhost/1234',
      'assets/clip.mp4': 'data:image/svg+xml;base64,AAAA'
    }
    const { markdown, urls: map } = toEditorMarkdown(md, (p) => urls[p])
    expect(markdown).toContain('](blob:http://localhost/1234)')
    expect(markdown).toContain('](data:image/svg+xml;base64,AAAA)')
    expect(markdown).not.toContain('assets/')
    expect(fromEditorMarkdown(markdown, map)).toBe(md)
  })

  it('leaves a reference it has no URL for as it is', () => {
    const { markdown, urls } = toEditorMarkdown('![x](assets/gone.png)', () => null)
    expect(markdown).toBe('![x](assets/gone.png)')
    expect(urls.size).toBe(0)
  })

  it('maps a URL back even when one URL is a prefix of another', () => {
    const map = new Map([['blob:x/1', 'assets/a.png'], ['blob:x/12', 'assets/b.png']])
    expect(fromEditorMarkdown('![](blob:x/12) ![](blob:x/1)', map)).toBe('![](assets/b.png) ![](assets/a.png)')
  })
})

describe('small helpers', () => {
  it('knows a mermaid fence', () => {
    expect(isMermaidLang('mermaid')).toBe(true)
    expect(isMermaidLang(' Mermaid ')).toBe(true)
    expect(isMermaidLang('js')).toBe(false)
    expect(isMermaidLang(undefined)).toBe(false)
  })
})
