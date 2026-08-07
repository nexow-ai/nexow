// Uptime probe. Deliberately the cheapest thing in the app: no database, no
// auth, no config read — just proof that the worker is up and routing.
//
// This file was empty for a while, which is worse than it sounds. Nitro still
// registers the route from an empty module, and h3's lazy handler then throws
// "Invalid lazy handler result. It should be a function" on every request — so
// /api/health, the one path an external monitor is pointed at, and the one
// carved out of BOTH the IP block list (server/middleware/1.ipblock.ts) and the
// request guards (server/utils/requestGuards.ts) precisely so a probe can always
// reach it, answered 500 to every probe.
export default defineEventHandler((event) => {
  // A probe answer that could be served from a cache is not a probe answer.
  setResponseHeader(event, 'cache-control', 'no-store')
  return { ok: true }
})
