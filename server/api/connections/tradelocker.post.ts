// TradeLocker proxy. E-mail + password + server name transit this route, are
// exchanged server-side for a JWT (server/utils/tradelocker.ts, cached by
// credential hash) and are never persisted; the JWT never reaches the browser.
// READ-ONLY: two operations only — list the accounts, or snapshot one account
// (state + open positions). No order route is reachable.

import { tradelockerAccounts, tradelockerSnapshot } from '../../utils/tradelocker'
import { proxyErrorResponse } from '../../utils/proxyError'

interface TradelockerProxyBody {
  /** Login e-mail — the connection's apiKey slot. */
  apiKey?: string
  password?: string
  server?: string
  environment?: 'practice' | 'live'
  op?: 'accounts' | 'snapshot'
  accountId?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<TradelockerProxyBody>(event)
  const email = body?.apiKey?.trim()
  const password = body?.password ?? ''
  const server = body?.server?.trim()
  const environment = body?.environment === 'live' ? 'live' : 'practice'
  if (!email || !password || !server) {
    throw createError({ statusCode: 400, statusMessage: 'Missing TradeLocker e-mail, password or server name' })
  }
  const creds = { environment, email, password, server } as const
  const op = body?.op
  const accountId = body?.accountId?.trim() ?? ''
  if (op !== 'accounts' && op !== 'snapshot') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid TradeLocker operation' })
  }
  if (op === 'snapshot' && !/^[A-Za-z0-9_-]{1,40}$/.test(accountId)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid TradeLocker account id' })
  }

  try {
    return op === 'accounts' ? await tradelockerAccounts(creds) : await tradelockerSnapshot(creds, accountId)
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'TradeLocker'))
  }
})
