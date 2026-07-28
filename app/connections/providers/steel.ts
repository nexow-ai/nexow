// Steel — remote Chromium sessions as a service (docs.steel.dev). Thin key
// holder: the API authenticates with an x-api-key header, which the open-HTTP
// proxy strips and pingOpenHttp cannot send, so there is deliberately NO
// connect-time validate (same stance as Browserbase). The stored key is consumed
// by remote-browser embeds and agent tools, never by ctx.data.http().

import { openDataProvider } from './lib/openData'

export const steel = openDataProvider({
  id: 'steel',
  name: 'Steel',
  description:
    'Open-source browser API for hosting and controlling remote Chromium sessions. Add your Steel API key here so remote-browser embeds and agent tools can use your own sessions — the key is not reachable from ctx.data.http().',
  requiresKey: true
})
