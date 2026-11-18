import { describe, expect, it } from 'vitest'
import worker from '../../workers/sandbox-host/src/index'
import { SANDBOX_SRCDOC, frameHtml, splitSandboxDocument } from '~/widgets/sandbox/document'
import { frameLabel, frameOrigin, frameTarget } from '~/widgets/sandbox/origin'

const env = { APP_ORIGINS: 'https://x.nexow.ai,https://apps.nexow.ai' }
const call = (path: string) => worker.fetch(new Request(`https://abc.nexowsandbox.com${path}`), env)
const registrable = (host: string) => host.split('.').slice(-2).join('.')

describe('sandbox document split', () => {
  it('cuts the srcdoc into a shell and the single bridge script, round-trippable', () => {
    const { shell, script } = splitSandboxDocument()
    expect(script.length).toBeGreaterThan(10_000)
    expect(script).toContain("type:'ready'")
    expect(shell).not.toContain('<script')
    expect(shell).toContain('<div id="root">')
    // Same document apart from the CSP meta (header-delivered on the host) and the script src.
    expect(SANDBOX_SRCDOC.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')).toBe(shell + '<script>' + script + '<\/script></body></html>')
  })

  it('drops the CSP meta so it cannot intersect with the header policy', () => {
    expect(SANDBOX_SRCDOC).toContain('Content-Security-Policy')
    expect(frameHtml('/b/x.js')).not.toContain('Content-Security-Policy')
    expect(frameHtml('https://bridge.nexowsandbox.com/b/x.js')).toContain('<script src="https://bridge.nexowsandbox.com/b/x.js" crossorigin="anonymous"></script>')
  })
})

describe('sandbox-host worker', () => {
  it('serves f.html with a header CSP naming the app, framing only by app origins, and no cookies', async () => {
    const res = await call('/f.html?app=' + encodeURIComponent('https://x.nexow.ai'))
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toBeNull()
    const csp = res.headers.get('content-security-policy')!
    expect(csp).toContain('connect-src blob:')
    expect(csp).toContain('https://x.nexow.ai')
    // The bridge is external, so its exact hashed path must be allowed (and only that path).
    expect(csp).toMatch(/script-src https:\/\/bridge\.nexowsandbox\.com\/b\/sandbox\.[0-9a-f]{16}\.js 'unsafe-inline'/)
    expect(csp).toContain('frame-ancestors https://x.nexow.ai https://apps.nexow.ai')
    const html = await res.text()
    expect(html).not.toContain('Content-Security-Policy')
    // One shared bridge URL for every label, so the HTTP cache keeps a single copy.
    expect(html).toMatch(/<script src="https:\/\/bridge\.nexowsandbox\.com\/b\/sandbox\.[0-9a-f]{16}\.js" crossorigin="anonymous"><\/script>/)
  })

  it('points every label of an environment at the same bridge host', async () => {
    const bridgeOf = async (host: string) => {
      const res = await worker.fetch(new Request(`https://${host}/f.html?app=${encodeURIComponent('https://x.nexow.ai')}`), env)
      return new URL(/src="([^"]+)"/.exec(await res.text())![1]!).host
    }
    expect(await bridgeOf('aaaa.nexowsandbox.com')).toBe('bridge.nexowsandbox.com')
    expect(await bridgeOf('bbbb.nexowsandbox.com')).toBe('bridge.nexowsandbox.com')
    expect(await bridgeOf('cccc-dev.nexowsandbox.com')).toBe('bridge-dev.nexowsandbox.com')
    expect(await bridgeOf('dddd-stg.nexowsandbox.com')).toBe('bridge-stg.nexowsandbox.com')
  })

  it('rejects an app origin that is not allow-listed', async () => {
    expect((await call('/f.html?app=' + encodeURIComponent('https://evil.example'))).status).toBe(400)
    expect((await call('/f.html')).status).toBe(400)
  })

  it('only accepts a Supabase-style https storage origin for img/media', async () => {
    const q = (sb: string) => `/f.html?app=${encodeURIComponent('https://x.nexow.ai')}&sb=${encodeURIComponent(sb)}`
    expect((await call(q('https://abcd.supabase.co'))).headers.get('content-security-policy')).toContain('https://abcd.supabase.co')
    expect((await call(q('https://evil.example'))).headers.get('content-security-policy')).not.toContain('evil.example')
    expect((await call(q('http://abcd.supabase.co'))).headers.get('content-security-policy')).not.toContain('abcd.supabase.co')
  })

  it('serves the bridge immutably under its content hash, and 404s a stale hash', async () => {
    const html = await (await call('/f.html?app=' + encodeURIComponent('https://x.nexow.ai'))).text()
    const path = new URL(/src="([^"]+)"/.exec(html)![1]!).pathname
    const res = await call(path)
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(await res.text()).toBe(splitSandboxDocument().script)
    expect((await call('/b/sandbox.0000000000000000.js')).status).toBe(404)
  })

  it('clears only cookies+storage on /clear (never the shared HTTP cache)', async () => {
    const res = await call('/clear')
    expect(res.headers.get('clear-site-data')).toBe('"cookies", "storage"')
  })
})

describe('frame origin helpers', () => {
  it('gives every id its own stable label, valid as a DNS label', () => {
    const a = frameLabel('w1'), b = frameLabel('w2')
    expect(a).not.toBe(b)
    expect(frameLabel('w1')).toBe(a)
    expect(a).toMatch(/^[a-z2-7]{26}$/)
    expect(a.length).toBeLessThanOrEqual(63 - '-stg'.length)
  })

  it('the sandbox registrable domain differs from every app origin (same-site trap)', () => {
    const sandbox = new URL('https://abc.nexowsandbox.com').hostname
    for (const app of env.APP_ORIGINS.split(',')) expect(registrable(new URL(app).hostname)).not.toBe(registrable(sandbox))
  })

  it('targets a real origin for sandbox-host frames and "*" only for srcdoc', () => {
    const real = { getAttribute: () => 'https://abc.nexowsandbox.com/f.html?app=x' } as unknown as HTMLIFrameElement
    const doc = { getAttribute: () => null } as unknown as HTMLIFrameElement
    expect(frameOrigin(real)).toBe('https://abc.nexowsandbox.com')
    expect(frameTarget(real)).toBe('https://abc.nexowsandbox.com')
    expect(frameOrigin(doc)).toBe('null')
    expect(frameTarget(doc)).toBe('*')
  })
})
