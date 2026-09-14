// Minting and revoking the `nxw_` tokens that let something other than a browser
// call a widget API.
//
// The `user` tier has to be reachable from curl, a CI job or another app, and a
// Supabase access token is not the instrument for that: it is short-lived, it is
// the WHOLE session, and it carries every privilege the account has. A token here
// reaches widget API endpoints and nothing else, can be scoped to one widget, and
// can be revoked.
//
// THE PLAINTEXT NEVER LEAVES THE BROWSER. The token is generated here from
// crypto.getRandomValues, hashed here with SHA-256, and only the HASH is sent to
// create_widget_api_token. So the server cannot leak a token it was never given,
// and it cannot appear in a query log or a database backup — the same reasoning
// that keeps a password out of an auth table.
//
// It is shown to the author exactly once, for the same reason.

import { API_TOKEN_PREFIX } from '~~/server/utils/widgetApi/request'

export interface ApiTokenRow {
  id: string
  name: string
  prefix: string
  lineageId: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
}

/** hex(sha256(token)) — the only form of a token the server ever sees. Uses
 *  crypto.subtle rather than the node:crypto helper the server shares, because
 *  this runs in a browser. Both must produce the same digest; the round trip is
 *  covered in test/composables/widgets/useWidgetApiTokens.test.ts. */
export async function hashTokenInBrowser(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** A fresh token: 32 random bytes, base64url, behind the `nxw_` marker that makes
 *  a leaked one greppable in a repository scan. */
export function generateToken(random: Uint8Array = crypto.getRandomValues(new Uint8Array(32))): string {
  let binary = ''
  for (const byte of random) binary += String.fromCharCode(byte)
  const body = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${API_TOKEN_PREFIX}${body}`
}

export function useWidgetApiTokens() {
  const client = useSupabaseClient()
  // 0148 is applied by hand, so database.types.ts does not know these RPCs until
  // it is regenerated — the sharedRateLimit.ts escape hatch.
  const supabase = client as unknown as {
    from: (t: string) => {
      select: (c: string) => { order: (c: string, o: { ascending: boolean }) => PromiseLike<{ data: unknown[] | null; error: unknown }> }
    }
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>
  }

  const tokens = ref<ApiTokenRow[]>([])
  const loading = ref(false)
  /** Shown ONCE, right after minting. Cleared as soon as the author dismisses it. */
  const freshToken = ref<string | null>(null)
  const error = ref<string | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const { data } = await supabase
        .from('widget_api_tokens')
        .select('id, name, prefix, lineage_id, created_at, last_used_at, expires_at, revoked_at')
        .order('created_at', { ascending: false })
      tokens.value = ((data ?? []) as Record<string, unknown>[]).map((r) => ({
        id: String(r.id),
        name: String(r.name ?? ''),
        prefix: String(r.prefix ?? ''),
        lineageId: (r.lineage_id as string | null) ?? null,
        createdAt: String(r.created_at ?? ''),
        lastUsedAt: (r.last_used_at as string | null) ?? null,
        expiresAt: (r.expires_at as string | null) ?? null,
        revokedAt: (r.revoked_at as string | null) ?? null
      }))
    } catch (e) {
      error.value = (e as Error)?.message ?? 'Could not load your tokens'
    } finally {
      loading.value = false
    }
  }

  /**
   * Mint a token, optionally scoped to one widget.
   *
   * Scoping is the default the UI offers: a token that can only call THIS
   * widget's API is the smallest thing that does the job, and a leaked one is
   * then worth much less than an account-wide key.
   */
  async function create(name: string, lineageId: string | null): Promise<string | null> {
    error.value = null
    const token = generateToken()
    const hash = await hashTokenInBrowser(token)
    const { error: rpcError } = await supabase.rpc('create_widget_api_token', {
      p_name: name.trim().slice(0, 80) || 'API token',
      p_hash: hash,
      p_prefix: token.slice(0, 12),
      p_lineage: lineageId,
      p_expires: null
    })
    if (rpcError) {
      error.value = rpcError.message
      return null
    }
    freshToken.value = token
    await load()
    return token
  }

  async function revoke(id: string): Promise<void> {
    await supabase.rpc('revoke_widget_api_token', { p_id: id })
    await load()
  }

  function dismissFresh(): void {
    freshToken.value = null
  }

  const active = computed(() => tokens.value.filter((t) => !t.revokedAt))

  return { tokens, active, loading, error, freshToken, load, create, revoke, dismissFresh }
}
