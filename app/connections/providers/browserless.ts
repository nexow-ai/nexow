// Browserless — headless Chrome as a service (docs.browserless.io). Thin key
// holder for remote-browser embeds and agent tools, but unlike the header-auth
// browser SaaS venues its REST accepts the token as a ?token= query param, so we
// CAN ping it through the open-HTTP proxy at connect time. /pressure is the
// cheap monitoring endpoint: a bad token gets 401 "Invalid API key" (verified
// live against production-sfo.browserless.io), which pingOpenHttp turns into a
// thrown error. Note the ping targets the SFO regional host — Browserless cloud
// also runs London/Amsterdam regions; the token is account-scoped, but if a
// region-pinned plan ever rejects cross-region calls this validate would
// false-negative and should be relaxed to a stored-only key.

import { openDataProvider, pingOpenHttp } from './lib/openData'

export const browserless = openDataProvider({
  id: 'browserless',
  name: 'Browserless',
  description:
    'Headless Chrome as a service (Puppeteer/Playwright compatible). Add your Browserless API token here so remote-browser embeds and agent tools can drive your own units — the token is not reachable from ctx.data.http().',
  requiresKey: true,
  async validate({ apiKey }) {
    if (!apiKey?.trim()) throw new Error('Browserless API token is required')
    const url =
      `https://production-sfo.browserless.io/pressure?token=${encodeURIComponent(apiKey.trim())}`
    await pingOpenHttp(url)
    return {}
  }
})
