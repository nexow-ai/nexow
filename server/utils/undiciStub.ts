// Cloudflare Workers stub for `undici`.
//
// undici is a Node.js HTTP client that isn't available on workerd. When its real
// implementation is bundled for Workers, `class Dispatcher extends EventEmitter`
// crashes worker init — workerd's `node:events` exposes no default export for
// undici's default import, so the base class resolves to the module namespace
// (`Class extends value [object Module] is not a constructor`).
//
// The only consumer is the Interactive Brokers connector (server/utils/
// interactiveBrokers.ts + the connector route), which dispatches through an
// undici Agent to a self-signed `https://localhost:5000` gateway running on the
// user's own machine. A Worker can't reach that loopback host, so the connector
// is inert on Workers regardless. These stubs keep the bundle valid: `Agent` is a
// no-op (its `dispatcher` option is simply ignored by native fetch) and `fetch`
// falls through to the platform fetch.
export class Agent {
  constructor(_options?: unknown) {}
}

export const fetch: typeof globalThis.fetch = (...args) => globalThis.fetch(...args)

export default { Agent, fetch }
