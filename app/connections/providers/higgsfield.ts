// Higgsfield — generative image and video (Higgsfield Cloud API). The credential is
// a key ID (stored as apiKey) plus a key secret (the `secret` field), sent together
// as `Authorization: Key <id>:<secret>`. Higgsfield asks that it never be used from
// browser code, which the server-side check in ./lib/ai already honours.

import { aiProvider } from './lib/ai'

export const higgsfield = aiProvider({
  id: 'higgsfield',
  name: 'Higgsfield',
  description: 'Higgsfield Cloud API credential (key ID + secret) for "Generate with Higgsfield…" on the canvas (Soul images, Kling video). Verified on add without spending credits; never exposed to widget code.',
  secretLabel: 'API key secret'
})
