import type { DataRpcClient } from './contracts'

export interface MobileDataSession { id: string; viewerId: string }

/** Session scope only; the server verifies the JWT and all permissions. */
export function mobileTokenOwner(token: string | null): string | null {
  try {
    const part = token?.split('.')[1]
    if (!part) return null
    const value = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
    return typeof value.sub === 'string' ? value.sub : null
  } catch { return null }
}

export function mobileDataTransport(session: MobileDataSession, token: () => string | null): DataRpcClient {
  return { async rpc(name, params) {
    const methods: Record<string, string> = { widget_data_info: 'info', widget_data_accessible: 'accessible', widget_data_write: 'write' }
    const method = methods[name]
    const bearer = token()
    if (!Object.hasOwn(methods, name) || params?.p_session !== session.id || mobileTokenOwner(bearer) !== session.viewerId) return { data: null, error: { message: 'access_revoked' } }
    try {
      const data = await $fetch<{ result: unknown }>(`/api/mobile/widget-data/${encodeURIComponent(session.id)}/rpc`, {
        method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: { method, updates: params?.p_updates }
      })
      if (mobileTokenOwner(token()) !== session.viewerId) return { data: null, error: { message: 'access_revoked' } }
      return { data: data.result, error: null }
    } catch (error) {
      const failure = error as { statusCode?: number; data?: { statusMessage?: string; data?: { code?: string } } }
      return { data: null, error: { message: failure.statusCode === 401 || failure.statusCode === 403 ? 'access_revoked' : failure.data?.statusMessage ?? 'Shared data unavailable', code: failure.data?.data?.code } }
    }
  } }
}
