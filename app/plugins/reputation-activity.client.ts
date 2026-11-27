// Observe the Supabase client's REST fetch for writes that can move a badge stat, and
// signal them (see utils/reputationActivity.ts for why it is done here, once).
//
// PostgrestClient hands `this.fetch` to every query builder it creates, so wrapping
// `rest.fetch` once covers every later `.from(...)` / `.rpc(...)` call, whichever
// composable makes it. The wrapper only looks: it returns the original response untouched
// and never delays or alters a request.
import { emitReputationActivity, isReputationWrite } from '~/utils/reputationActivity'

type RestFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export default defineNuxtPlugin(() => {
  const client = useSupabaseClient() as unknown as { rest?: { fetch?: RestFetch & { __reputationObserved?: true } } }
  const rest = client.rest
  const original = rest?.fetch
  if (!rest || typeof original !== 'function' || original.__reputationObserved) return

  const observed: RestFetch & { __reputationObserved?: true } = async (input, init) => {
    const res = await original(input, init)
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : undefined)
      if (res.ok && isReputationWrite(url, method)) emitReputationActivity()
    } catch {
      // Observation only: never let it affect the request.
    }
    return res
  }
  observed.__reputationObserved = true
  rest.fetch = observed
})
