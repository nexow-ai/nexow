// @vitest-environment node
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { mobileShellWorker } from '../../server/routes/embed/mobile/sw.js.get'

const ORIGIN = 'https://x.nexow.ai'
// Native fetch/cache responses retain their source URL, unlike new Response().
function fetchedResponse(body: BodyInit | null, init: ResponseInit, url: string): Response {
  const response = new Response(body, init)
  Object.defineProperty(response, 'url', { value: url })
  const clone = response.clone.bind(response)
  response.clone = () => fetchedResponse(clone().body, init, url)
  return response
}
function worker(sources: Record<string, string>, localeContentType = 'application/json') {
  const listeners: Record<string, (event: any) => void> = {}
  const saved = new Map<string, Response>()
  const fetched: string[] = []
  const network = { offline: false, stalled: false }
  const cache = {
    match: async (key: string) => saved.get(key)?.clone(),
    put: async (key: string, response: Response) => { saved.set(key, response.clone()) },
  }
  const self = { location: new URL(ORIGIN), addEventListener: (name: string, callback: (event: any) => void) => { listeners[name] = callback } }
  runInNewContext(mobileShellWorker, {
    self, URL, Headers, Response, AbortController, setTimeout: (callback: () => void, delay: number) => setTimeout(callback, Math.min(delay, 10)), clearTimeout, caches: { open: async () => cache },
    fetch: async (input: string, options: RequestInit) => {
      expect(options.credentials).toBe('omit')
      if (network.offline) throw new Error('Offline')
      if (network.stalled) return new Promise<Response>((_resolve, reject) => { options.signal?.addEventListener('abort', () => reject(new Error('Timed out'))) })
      const path = new URL(input, ORIGIN).pathname
      fetched.push(path)
      if (path === '/embed/mobile/__shell') return fetchedResponse(sources[path] ?? '<html>public shell</html>', { headers: { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': '999', 'content-security-policy': "default-src 'self'" } }, ORIGIN + path)
      if (!(path in sources)) throw new Error('Unexpected resource ' + path)
      return new Response(sources[path]!, { headers: { 'content-type': path.endsWith('.json') ? localeContentType : path.endsWith('.css') ? 'text/css' : 'application/javascript' } })
    },
  })
  return { listeners, fetched, saved, network }
}
async function warm(target: ReturnType<typeof worker>, resources: string[]) {
  let pending: Promise<void> = Promise.resolve(), answer: unknown
  target.listeners.message!({ data: { type: 'warm', resources }, ports: [{ postMessage: (value: unknown) => { answer = value } }], waitUntil: (value: Promise<void>) => { pending = value } })
  await pending
  return answer
}
async function navigateResponse(target: ReturnType<typeof worker>) {
  let response: Promise<Response> | undefined
  target.listeners.fetch!({ request: { method: 'GET', mode: 'navigate', url: ORIGIN+'/embed/mobile/water' }, respondWith: (value: Promise<Response>) => { response = value } })
  return await response!
}
async function navigate(target: ReturnType<typeof worker>) { return (await navigateResponse(target)).text() }
async function resource(target: ReturnType<typeof worker>, path: string) {
  let response: Promise<Response> | undefined
  target.listeners.fetch!({ request: { method: 'GET', mode: 'cors', url: ORIGIN + path }, respondWith: (value: Promise<Response>) => { response = value } })
  return await response!
}

describe('public mobile shell worker', () => {
  it('prepares only exact supported public hashed language assets and serves them offline', async () => {
    const framework = '/_i18n/1234abcd/fr/messages.json', remote = '/i18n/fr.0123456789.json'
    const target = worker({ [framework]: '{"fr":{"loading":"Chargement"}}', [remote]: '{"widget":{"saved":"Enregistré"}}' })
    expect(await warm(target, [framework, remote,
      '/api/private/messages.json', '/_nuxt/private.json', '/_i18n/latest/fr/messages.json', '/_i18n/1234abcd/xx/messages.json',
      framework + '?token=private', remote + '#private', '/i18n/fr.json', '/i18n/en.0123456789.json', 'https://evil.test' + framework
    ])).toEqual({ ok: true })
    expect(target.fetched).toEqual(['/embed/mobile/__shell', framework, remote])
    target.network.offline = true
    expect(await (await resource(target, framework)).json()).toEqual({ fr: { loading: 'Chargement' } })
    expect(await (await resource(target, remote)).json()).toEqual({ widget: { saved: 'Enregistré' } })
    expect(target.fetched).toHaveLength(3)
  })

  it.each(['<html>not messages</html>', 'null', '[]'])('preserves the last working shell when a language asset is invalid: %s', async invalid => {
    const path = '/_i18n/1234abcd/en/messages.json'
    const sources = { [path]: '{}' } as Record<string, string>
    const target = worker(sources)
    expect(await warm(target, [])).toEqual({ ok: true })
    sources['/embed/mobile/__shell'] = '<html>next build</html>'
    sources[path] = invalid
    expect(await warm(target, [path])).toEqual({ ok: false })
    expect(await target.saved.get('/embed/mobile/__shell')!.clone().text()).toBe('<html>public shell</html>')
    expect(target.saved.has(ORIGIN + path)).toBe(false)
  })

  it('does not accept an HTML response with a public locale filename as offline JSON', async () => {
    const path = '/_i18n/1234abcd/en/messages.json'
    const target = worker({ [path]: '{}' }, 'text/html')
    expect(await warm(target, [path])).toEqual({ ok: false })
    expect(target.saved.size).toBe(0)
  })

  it('retains the widget navigation identity and decoded body online and from cache', async () => {
    const target = worker({})
    expect(await warm(target, [])).toEqual({ ok: true })
    expect(target.saved.get('/embed/mobile/__shell')!.url).toBe(ORIGIN + '/embed/mobile/__shell')
    for (const offline of [false, true]) {
      target.network.offline = offline
      const response = await navigateResponse(target)
      expect(response.url).toBe('')
      expect(response.headers.get('content-encoding')).toBeNull()
      expect(response.headers.get('content-length')).toBeNull()
      expect(response.headers.get('content-type')).toBe('text/html')
      expect(response.headers.get('content-security-policy')).toBe("default-src 'self'")
      expect(await response.text()).toBe('<html>public shell</html>')
    }
  })
  it('warms only the loaded route assets, without following hundreds of unrelated lazy routes', async () => {
    const routes = Array.from({ length: 900 }, (_, index) => `()=>import('./unrelated-${index}.js')`).join(',')
    const target = worker({
      '/_nuxt/entry.js': `import './runtime.js';const routes=[${routes}];`,
      '/_nuxt/runtime.js': 'export const ready=true;',
      '/_nuxt/mobile.js': 'export const widget=true;',
      '/_nuxt/mobile.css': '@import "./theme.css";body{font-family:widget;src:url("./widget.woff2")}',
      '/_nuxt/theme.css': 'body{color:black}',
      '/_nuxt/widget.woff2': 'font',
    })
    expect(await warm(target, ['/_nuxt/entry.js', '/_nuxt/runtime.js', '/_nuxt/mobile.js', '/_nuxt/mobile.css'])).toEqual({ ok: true })
    expect(target.fetched).toEqual(['/embed/mobile/__shell', '/_nuxt/entry.js', '/_nuxt/runtime.js', '/_nuxt/mobile.js', '/_nuxt/mobile.css', '/_nuxt/theme.css', '/_nuxt/widget.woff2'])
    expect(await warm(target, ['/_nuxt/mobile.js'])).toEqual({ ok: true })
    expect(target.fetched.filter(path => path === '/_nuxt/mobile.js')).toHaveLength(1)
  })
  it('never caches private API, authenticated embed pages or another origin', async () => {
    const target = worker({})
    expect(await warm(target, ['/api/mobile/widgets/private/embed', '/embed/w/private', 'https://evil.test/_nuxt/fake.js', '/_nuxt/latest.json'])).toEqual({ ok: true })
    expect(target.fetched).toEqual(['/embed/mobile/__shell'])
    expect([...target.saved.keys()]).toEqual(['/embed/mobile/__shell'])
  })
  it('preserves the last prepared shell if an asset fails or a deployment races its loaded resources', async () => {
    const sources: Record<string,string> = {'/_nuxt/ready.js':'export const ready=true;'}
    const target=worker(sources)
    expect(await warm(target,['/_nuxt/ready.js'])).toEqual({ok:true})
    sources['/embed/mobile/__shell']='<html><script src="/_nuxt/new-build.js"></script></html>'
    expect(await warm(target,['/_nuxt/ready.js'])).toEqual({ok:false})
    expect(await target.saved.get('/embed/mobile/__shell')!.clone().text()).toBe('<html>public shell</html>')
    expect(await warm(target,['/_nuxt/missing.js'])).toEqual({ok:false})
    expect(await target.saved.get('/embed/mobile/__shell')!.clone().text()).toBe('<html>public shell</html>')
  })
  it('uses the current public shell online and the last ready shell offline or after a bounded network stall', async () => {
    const sources: Record<string,string> = {'/_nuxt/ready.js':'export const ready=true;'}
    const target=worker(sources)
    expect(await warm(target,['/_nuxt/ready.js'])).toEqual({ok:true})
    sources['/embed/mobile/__shell']='<html><script src="/_nuxt/new-build.js"></script></html>'
    expect(await navigate(target)).toContain('new-build.js')
    expect(await target.saved.get('/embed/mobile/__shell')!.clone().text()).toBe('<html>public shell</html>')
    expect(await warm(target,['/_nuxt/ready.js'])).toEqual({ok:false})
    target.network.offline=true
    expect(await navigate(target)).toBe('<html>public shell</html>')
    target.network.offline=false;target.network.stalled=true
    expect(await navigate(target)).toBe('<html>public shell</html>')
  })
})
