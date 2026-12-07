// DXtrade proxy. Server URL, username, domain and password transit this route,
// are exchanged server-side for a session token (server/utils/dxtrade.ts) and are
// never persisted; the token never reaches the browser. The host is the user's
// own DXtrade server, so it passes the SSRF gate in brokerOrigin first.
// READ-ONLY: list accounts or read one account's metrics; no trading route.

import { dxtradeAccounts, dxtradeMetrics } from '../../utils/dxtrade'
import { proxyErrorResponse } from '../../utils/proxyError'

interface DxtradeProxyBody {
  /** DXtrade login — the connection's apiKey slot. */
  apiKey?: string
  password?: string
  domain?: string
  serverUrl?: string
  op?: 'accounts' | 'metrics'
  account?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<DxtradeProxyBody>(event)
  const username = body?.apiKey?.trim()
  const password = body?.password ?? ''
  const serverUrl = body?.serverUrl?.trim()
  const domain = body?.domain?.trim() || 'default'
  if (!username || !password || !serverUrl) {
    throw createError({ statusCode: 400, statusMessage: 'Missing DXtrade server URL, username or password' })
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(domain)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid DXtrade domain' })
  }
  const op = body?.op
  const account = body?.account?.trim() ?? ''
  if (op !== 'accounts' && op !== 'metrics') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid DXtrade operation' })
  }
  if (op === 'metrics' && (!account || account.length > 100)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid DXtrade account code' })
  }
  const creds = { serverUrl, username, domain, password }

  try {
    return op === 'accounts' ? await dxtradeAccounts(creds) : await dxtradeMetrics(creds, account)
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'DXtrade'))
  }
})
