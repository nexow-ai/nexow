// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACT_SCRIPT, READ_SCRIPT, DriveError, attachOwnedSession, forgetDriveHandle, openTab, runDriveAction, samePage, switchToPage } from '~~/server/utils/webBrowserDriver'
import { BROWSERBASE_OWNER_KEY } from '~~/server/utils/webEmbeds'

const CONFIG = { browserbaseApiKey: 'bb-key' }
const SESSION = 'sess_abcdefgh12345'

/** A scripted Browserbase + WebDriver: records every call, answers by path. */
function fakeNet(opts: { owner?: string | null, status?: string, scriptResult?: unknown, missingUrls?: boolean } = {}) {
  const calls: Array<{ method: string, url: string, body?: unknown }> = []
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ method, url, body })
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
    if (url.endsWith(`/sessions/${SESSION}`) && method === 'GET') {
      return json({
        id: SESSION, status: opts.status ?? 'RUNNING',
        userMetadata: opts.owner === null ? {} : { [BROWSERBASE_OWNER_KEY]: opts.owner ?? 'u1' },
        ...(opts.missingUrls ? {} : { seleniumRemoteUrl: 'https://wd.example/wd/hub', signingKey: 'sig' })
      })
    }
    if (url.endsWith('/wd/hub/session') && method === 'POST') return json({ value: { sessionId: 'wd1' } })
    if (url.endsWith('/execute/sync')) return json({ value: opts.scriptResult ?? { url: 'https://example.com/', title: 'Example', text: 'hello' } })
    if (url.endsWith('/screenshot')) return json({ value: 'iVBORw0KGgo=' })
    return json({ value: null })
  })
  vi.stubGlobal('fetch', f)
  return { calls, f }
}

beforeEach(() => forgetDriveHandle(SESSION))
afterEach(() => vi.unstubAllGlobals())

describe('attachOwnedSession', () => {
  it('attaches for the owner, driving over the session\'s own WebDriver URL and signing key', async () => {
    const { calls } = fakeNet()
    const s = await attachOwnedSession(SESSION, CONFIG, 'u1')
    expect(s.wd.id).toBe('wd1')
    expect(calls[0]!.url).toContain(`/sessions/${SESSION}`)
    expect(s.wd.headers['x-bb-signing-key']).toBe('sig')
  })

  it('refuses another account\'s session and one with no owner stamp, before opening WebDriver', async () => {
    const a = fakeNet({ owner: 'someone-else' })
    await expect(attachOwnedSession(SESSION, CONFIG, 'u1')).rejects.toMatchObject({ statusCode: 403 })
    expect(a.calls.some((c) => c.url.endsWith('/wd/hub/session'))).toBe(false)
    fakeNet({ owner: null })
    await expect(attachOwnedSession(SESSION, CONFIG, 'u1')).rejects.toMatchObject({ statusCode: 403 })
    fakeNet()
    await expect(attachOwnedSession(SESSION, CONFIG, '')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('reports ended sessions, bad ids, no key and a provider that hands over no control URL', async () => {
    fakeNet({ status: 'COMPLETED' })
    await expect(attachOwnedSession(SESSION, CONFIG, 'u1')).rejects.toMatchObject({ statusCode: 410 })
    await expect(attachOwnedSession('../etc', CONFIG, 'u1')).rejects.toBeInstanceOf(DriveError)
    await expect(attachOwnedSession(SESSION, {}, 'u1')).rejects.toMatchObject({ statusCode: 503 })
    fakeNet({ missingUrls: true })
    await expect(attachOwnedSession(SESSION, CONFIG, 'u1')).rejects.toMatchObject({ statusCode: 502 })
  })

  it('reuses the WebDriver handle on the next call', async () => {
    const { calls } = fakeNet()
    await attachOwnedSession(SESSION, CONFIG, 'u1')
    await attachOwnedSession(SESSION, CONFIG, 'u1')
    expect(calls.filter((c) => c.url.endsWith('/wd/hub/session'))).toHaveLength(1)
  })
})

describe('runDriveAction', () => {
  async function wd() {
    const net = fakeNet()
    return { net, wd: (await attachOwnedSession(SESSION, CONFIG, 'u1')).wd }
  }

  it('navigates through the URL gate and never sends a refused URL to the browser', async () => {
    const { net, wd: d } = await wd()
    const r = await runDriveAction(d, { op: 'navigate', url: 'https://example.com/a' })
    expect(r.title).toBe('Example')
    expect(net.calls.find((c) => c.url.endsWith('/url'))!.body).toEqual({ url: 'https://example.com/a' })
    const before = net.calls.length
    for (const url of ['http://example.com', 'https://localhost/x', 'https://169.254.169.254/', 'javascript:alert(1)', 'https://u:p@example.com/']) {
      await expect(runDriveAction(d, { op: 'navigate', url })).rejects.toBeInstanceOf(DriveError)
    }
    expect(net.calls).toHaveLength(before)
  })

  it('goes back, forward and reload with the right WebDriver commands', async () => {
    const { net, wd: d } = await wd()
    await runDriveAction(d, { op: 'back' })
    await runDriveAction(d, { op: 'forward' })
    await runDriveAction(d, { op: 'reload' })
    const posts = net.calls.map((c) => c.url.split('/').pop())
    expect(posts).toEqual(expect.arrayContaining(['back', 'forward', 'refresh']))
  })

  it('reads capped text and a clean element list', async () => {
    const net = fakeNet({ scriptResult: { url: 'https://e.com/', title: 'T', text: 'x'.repeat(9000), elements: Array.from({ length: 80 }, (_, i) => ({ i, tag: 'a', label: 'L'.repeat(200), href: 'https://e.com/' + i })) } })
    const d = (await attachOwnedSession(SESSION, CONFIG, 'u1')).wd
    const r = await runDriveAction(d, { op: 'read' })
    expect(r.text!.length).toBe(6000)
    expect(r.elements).toHaveLength(45)
    expect(r.elements![0]!.label.length).toBe(80)
    expect(net.calls.some((c) => c.url.endsWith('/execute/sync'))).toBe(true)
  })

  it('returns needsConfirm WITHOUT acting, and sends confirmed through to the page script', async () => {
    const { net, wd: d } = await wd()
    net.f.mockImplementationOnce(async () => new Response(JSON.stringify({ value: { needsConfirm: true, label: 'Pay now', kind: 'button' } })))
    const r = await runDriveAction(d, { op: 'click', index: 3 })
    expect(r.needsConfirm).toEqual({ label: 'Pay now', kind: 'button' })
    await runDriveAction(d, { op: 'click', index: 3, confirmed: true })
    const lastScript = net.calls.filter((c) => c.url.endsWith('/execute/sync')).at(-2)!.body as { args: unknown[] }
    expect(lastScript.args).toEqual(['click', 3, '', false, true])
  })

  it('validates click / type arguments and surfaces page-side refusals', async () => {
    const { wd: d } = await wd()
    await expect(runDriveAction(d, { op: 'click' })).rejects.toThrow(/index/)
    await expect(runDriveAction(d, { op: 'type', index: 1 })).rejects.toThrow(/text/)
    fakeNet({ scriptResult: { error: 'password', message: 'Passwords are never typed' } })
    const d2 = (await attachOwnedSession(SESSION, CONFIG, 'u1')).wd
    await expect(runDriveAction(d2, { op: 'type', index: 1, text: 'secret' })).rejects.toMatchObject({ statusCode: 422 })
    fakeNet({ scriptResult: { error: 'stale', message: 'gone' } })
    const d3 = (await attachOwnedSession(SESSION, CONFIG, 'u1')).wd
    await expect(runDriveAction(d3, { op: 'click', index: 1 })).rejects.toMatchObject({ statusCode: 409 })
  })

  it('scrolls and screenshots', async () => {
    const { wd: d } = await wd()
    const s = await runDriveAction(d, { op: 'scroll', dir: 'sideways' })
    expect(s.note).toMatch(/Scrolled/)
    expect((await runDriveAction(d, { op: 'screenshot' })).screenshot).toBe('iVBORw0KGgo=')
  })
})

// The page scripts run inside whatever site the browser is on — exercise them for real.
describe('page scripts', () => {
  const run = (script: string, args: unknown[]) => new Function(script).apply(null, args as never[]) as Record<string, unknown>

  beforeEach(() => {
    document.body.innerHTML = ''
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 100, height: 20, top: 10, bottom: 30, left: 0, right: 100, x: 0, y: 10, toJSON() {} } as DOMRect)
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => vi.restoreAllMocks())

  function page(html: string) {
    document.body.innerHTML = html
    return run(READ_SCRIPT, [45, 6000]) as { elements: Array<{ i: number, tag: string, label: string, href: string }>, text: string }
  }

  it('numbers visible interactive elements, masks password labels and skips hidden ones', () => {
    const r = page('<a href="https://x.dev/a">Docs</a><button>Go</button><input type="password" value="hunter2"><input type="hidden" name="t"><button style="display:none">Hidden</button><p>Hello world</p>')
    expect(r.elements.map((e) => `${e.i}:${e.tag}:${e.label}`)).toEqual(['0:a:Docs', '1:button:Go', '2:input:password field'])
    expect(JSON.stringify(r)).not.toContain('hunter2')
    expect(r.elements[0]!.href).toBe('https://x.dev/a')
    expect(r.text).toContain('Hello world')
    expect(document.querySelector('[data-nx="1"]')!.textContent).toBe('Go')
  })

  it('re-numbers from zero on every read (no stale tags)', () => {
    page('<a href="/1">A</a><a href="/2">B</a>')
    const r = page('<a href="/3">C</a>')
    expect(r.elements).toHaveLength(1)
    expect(document.querySelectorAll('[data-nx]')).toHaveLength(1)
  })

  const act = (mode: string, index: number, text = '', submit = false, confirmed = false) => run(ACT_SCRIPT, [mode, index, text, submit, confirmed]) as Record<string, unknown>

  it('clicks plain links and harmless buttons freely', () => {
    const onClick = vi.fn()
    page('<a href="#x" id="l">Read more</a><button id="m">Menu</button>')
    document.getElementById('l')!.addEventListener('click', onClick)
    document.getElementById('m')!.addEventListener('click', onClick)
    expect(act('click', 0)).toEqual({ ok: true })
    expect(act('click', 1)).toEqual({ ok: true })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('holds consequential clicks until confirmed: form buttons and risky labels', () => {
    const onClick = vi.fn()
    page('<form><button id="f">Next</button></form><button id="b">Buy now</button>')
    document.getElementById('f')!.addEventListener('click', (e) => { e.preventDefault(); onClick() })
    document.getElementById('b')!.addEventListener('click', onClick)
    expect(act('click', 0)).toMatchObject({ needsConfirm: true, label: 'Next' })
    expect(act('click', 1)).toMatchObject({ needsConfirm: true, label: 'Buy now' })
    expect(onClick).not.toHaveBeenCalled()
    expect(act('click', 1, '', false, true)).toEqual({ ok: true })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('types into fields with input/change events, refuses passwords and non-fields, and holds submit', () => {
    const onInput = vi.fn()
    page('<input id="q" placeholder="Search"><input type="password" id="p"><a href="#">Link</a>')
    document.getElementById('q')!.addEventListener('input', onInput)
    expect(act('type', 0, 'cats')).toEqual({ ok: true })
    expect((document.getElementById('q') as HTMLInputElement).value).toBe('cats')
    expect(onInput).toHaveBeenCalled()
    expect(act('type', 1, 'secret')).toMatchObject({ error: 'password' })
    expect((document.getElementById('p') as HTMLInputElement).value).toBe('')
    expect(act('type', 2, 'x')).toMatchObject({ error: 'not_input' })
    expect(act('type', 0, 'cats', true)).toMatchObject({ needsConfirm: true, kind: 'submit' })
  })

  it('reports a stale element instead of clicking something else', () => {
    page('<a href="#">A</a>')
    expect(act('click', 7)).toMatchObject({ error: 'stale' })
  })
})

describe('tabs', () => {
  it('names the same tab whether WebDriver prefixes its handle or not', () => {
    expect(samePage('CDwindow-6A1F0B2C', '6A1F0B2C')).toBe(true)
    expect(samePage('6a1f0b2c', '6A1F0B2C')).toBe(true)
    expect(samePage('6A1F0B2D', '6A1F0B2C')).toBe(false)
    expect(samePage('', '')).toBe(false)
  })

  it('opens a tab, switches to it, THEN navigates — so the old tab keeps its page', async () => {
    const { calls, f } = fakeNet()
    const s = await attachOwnedSession(SESSION, CONFIG, 'u1')
    f.mockImplementationOnce(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', url: String(input), body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ value: { handle: 'TAB-2' } }), { status: 200 })
    })
    calls.length = 0
    await expect(openTab(s.wd, new URL('https://example.com/next'))).resolves.toBe('TAB-2')
    expect(calls.map((c) => [c.url.replace('https://wd.example/wd/hub/session/wd1', ''), c.body])).toEqual([
      ['/window/new', { type: 'tab' }],
      ['/window', { handle: 'TAB-2' }],
      ['/url', { url: 'https://example.com/next' }]
    ])
  })

  it('switches to the tab a page id names, and says so when it is gone', async () => {
    const { calls, f } = fakeNet()
    const s = await attachOwnedSession(SESSION, CONFIG, 'u1')
    const handles = () => new Response(JSON.stringify({ value: ['CDwindow-AAAA1111', 'BBBB2222'] }), { status: 200 })
    f.mockImplementationOnce(async () => handles())
    calls.length = 0
    await switchToPage(s.wd, 'AAAA1111')
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { handle: 'CDwindow-AAAA1111' } })

    f.mockImplementationOnce(async () => handles())
    await expect(switchToPage(s.wd, 'CCCC3333')).rejects.toMatchObject({ statusCode: 409 })
  })
})
