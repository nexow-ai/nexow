// @vitest-environment happy-dom
//
// A self-contained HTML page (a Claude artifact) becomes a widget whose render() replays
// it in the mount: styles, markup, scripts in order, lifecycle events and storage.
import { describe, expect, it, vi } from 'vitest'
import { htmlTitle, htmlToWidgetCode, looksLikeHtml } from '~/widgets/htmlArtifact'

describe('looksLikeHtml', () => {
  it('tells HTML pages from widget modules', () => {
    expect(looksLikeHtml('<!DOCTYPE html><html></html>')).toBe(true)
    expect(looksLikeHtml('  <html lang="fr">')).toBe(true)
    expect(looksLikeHtml('<div id="app"></div><script>1</script>')).toBe(true)
    expect(looksLikeHtml('export async function render(ctx) {}')).toBe(false)
    expect(looksLikeHtml('import x from "./a.js"\n<div>')).toBe(false)
    expect(looksLikeHtml('// comment\nconst a = 1')).toBe(false)
  })

  it('reads the page title', () => {
    expect(htmlTitle('<title>  Minuteur\n Pomodoro </title>')).toBe('Minuteur Pomodoro')
    expect(htmlTitle('<body></body>')).toBeNull()
  })
})

describe('htmlToWidgetCode', () => {
  async function run(html: string, state: Record<string, unknown> = {}) {
    const code = htmlToWidgetCode(html)
    const url = 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
    const mod = await import(/* @vite-ignore */ url)
    const mount = document.createElement('div')
    document.body.appendChild(mount)
    const setState = vi.fn((patch: Record<string, unknown>) => Object.assign(state, patch))
    await mod.render({ mount, state, setState })
    return { mount, setState }
  }

  it('escapes the page so it can never close a surrounding script tag', () => {
    expect(htmlToWidgetCode('<script>a</script>')).not.toContain('</script>')
  })

  // Script EXECUTION is verified in a real browser (starter smoke harness on a converted
  // Claude artifact); happy-dom does not run scripts. Here: what lands where, in order.
  it('replays styles, markup and body classes, re-creates scripts in order, then fires the load events', async () => {
    const page = `<!doctype html><html><head><title>T</title><style>.x{color:red}</style>
      <script>/*head*/</script></head>
      <body class="dark"><p id="p">static</p><script>/*body*/</script></body></html>`
    const ready = vi.fn()
    const loaded = vi.fn()
    document.addEventListener('DOMContentLoaded', ready)
    window.addEventListener('load', loaded)
    const { mount } = await run(page)
    expect(mount.querySelector('#p')?.textContent).toBe('static')
    expect(document.body.classList.contains('dark')).toBe(true)
    expect([...document.head.querySelectorAll('style')].some((s) => s.textContent?.includes('.x{color:red}'))).toBe(true)
    expect([...document.head.querySelectorAll('script')].some((s) => s.textContent === '/*head*/')).toBe(true)
    expect(mount.querySelector('script')?.textContent).toBe('/*body*/')
    expect(ready).toHaveBeenCalledTimes(1)
    expect(loaded).toHaveBeenCalledTimes(1)
  })

  it('backs localStorage with the widget state when the sandbox refuses it', async () => {
    const state: Record<string, unknown> = { __storage: { saved: '3' } }
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError') } })
    const { setState } = await run('<body><script></script></body>', state)
    expect(window.localStorage.getItem('saved')).toBe('3')
    window.localStorage.setItem('n', '4')
    expect(setState).toHaveBeenLastCalledWith({ __storage: { saved: '3', n: '4' } })
  })
})
