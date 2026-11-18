// Cloudflare Worker in front of the WhatsApp container: ONE always-on container (the sockets
// must stay connected with or without requests), reached by the Nexow server with a shared
// secret. Only /op and /health are forwarded; the container checks the secret again.

import { Container, getContainer } from '@cloudflare/containers'

interface Env {
  WHATSAPP: DurableObjectNamespace<WhatsappWorker>
  SUPABASE_URL: string
  SUPABASE_SERVICE_ROLE_KEY: string
  WHATSAPP_WORKER_SECRET: string
}

export class WhatsappWorker extends Container<Env> {
  override defaultPort = 3000
  override enableInternet = true
  override sleepAfter = '1h'

  constructor(...args: ConstructorParameters<typeof Container<Env>>) {
    super(...args)
    const env = args[1]
    this.envVars = {
      SUPABASE_URL: env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
      WHATSAPP_WORKER_SECRET: env.WHATSAPP_WORKER_SECRET
    }
  }

  // The sockets must stay connected with or without requests: never sleep.
  override async onActivityExpired() {}
}

const worker = (env: Env) => getContainer(env.WHATSAPP, 'whatsapp')

async function sameSecret(given: string | null, expected: string | undefined) {
  if (!given || !expected) return false
  const [a, b] = [new TextEncoder().encode(given), new TextEncoder().encode(expected)]
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b)
}

export default {
  async fetch(request: Request, env: Env) {
    const { pathname } = new URL(request.url)
    if (pathname !== '/op' && pathname !== '/health') return new Response('Not found', { status: 404 })
    if (pathname === '/op' && !await sameSecret(request.headers.get('x-worker-secret'), env.WHATSAPP_WORKER_SECRET)) {
      return new Response('Forbidden', { status: 403 })
    }
    return worker(env).fetch(request)
  },

  // Every minute: brings the container back after a rollout or a host move.
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(worker(env).fetch('http://worker/health').then((res) => res.body?.cancel()))
  }
}
