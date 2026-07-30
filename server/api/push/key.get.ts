// The server's VAPID public key, which the browser needs to create a
// subscription (applicationServerKey).
//
// A route rather than public runtimeConfig on purpose: `ssr: false` inlines
// public config at BUILD time, so a key set as a Workers runtime secret would
// reach the bundle as an empty string and every subscribe call would fail with
// an opaque InvalidStateError. Fetching it means the key follows the deployment.
//
// Unauthenticated: it is a public key, and the client needs it before it can
// decide whether to offer push at all.

import { readVapidKeys } from '../../utils/webPush'

export default defineEventHandler((event) => {
  const keys = readVapidKeys(event)
  // Not a 503: "this deployment has no push" is a normal answer the UI renders
  // as an absent feature, not an error it should report.
  return { publicKey: keys?.publicKey ?? null }
})
