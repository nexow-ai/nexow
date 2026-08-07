// Anchor Browser — cloud browsers for AI agents (docs.anchorbrowser.io). Thin
// key holder: the API authenticates with an anchor-api-key header only (probed
// live — a ?apiKey= query param is ignored and still 401s), which the open-HTTP
// proxy strips and pingOpenHttp cannot send, so there is deliberately NO
// connect-time validate (same stance as Browserbase). The stored key is consumed
// by remote-browser embeds and agent tools, never by ctx.data.http().

import { openDataProvider } from './lib/openData'

export const anchorBrowser = openDataProvider({
  id: 'anchor_browser',
  name: 'Anchor Browser',
  description:
    'Cloud browser infrastructure for AI agents — persistent sessions, stealth, and automation APIs. Add your Anchor Browser API key here so remote-browser embeds and agent tools can use your own sessions — the key is not reachable from ctx.data.http().',
  requiresKey: true
})
