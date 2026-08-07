// Browser Use — AI browser-agent SaaS (docs.browser-use.com). Thin key holder:
// the API authenticates with a Bearer header, which the open-HTTP proxy strips
// and pingOpenHttp cannot send, so there is deliberately NO connect-time validate
// (same stance as Browserbase). The stored key is consumed by remote-browser
// embeds and agent tools, never by widget-side ctx.data.http() calls.

import { openDataProvider } from './lib/openData'

export const browserUse = openDataProvider({
  id: 'browser_use',
  name: 'Browser Use',
  description:
    'AI browser agent that navigates sites, fills forms, and completes multi-step web tasks. Add your Browser Use API key here so remote-browser embeds and agent tools can run on your own account — the key is not reachable from ctx.data.http().',
  requiresKey: true
})
