// Match-Trader proxy. The platform URL, e-mail, password and (optional) broker id
// transit this route, are exchanged server-side for a session
// (server/utils/matchTrader.ts) and are never persisted; the session tokens never
// reach the browser. The upstream host is the user's platform URL, so it passes
// the SSRF gate in brokerOrigin before any request. READ-ONLY: list accounts or
// snapshot one (balance + open positions); no trading route is reachable.

import { matchTraderAccounts, matchTraderSnapshot } from '../../utils/matchTrader'
import { proxyErrorResponse } from '../../utils/proxyError'

interface MatchTraderProxyBody {
  /** Login e-mail — the connection's apiKey slot. */
  apiKey?: string
  password?: string
  platformUrl?: string
  brokerId?: string
  op?: 'accounts' | 'snapshot'
  accountId?: string
}

export default defineEventHandler(async (event) => {
  const body = await readBody<MatchTraderProxyBody>(event)
  const email = body?.apiKey?.trim()
  const password = body?.password ?? ''
  const platformUrl = body?.platformUrl?.trim()
  if (!email || !password || !platformUrl) {
    throw createError({ statusCode: 400, statusMessage: 'Missing Match-Trader platform URL, e-mail or password' })
  }
  const op = body?.op
  const accountId = body?.accountId?.trim() ?? ''
  if (op !== 'accounts' && op !== 'snapshot') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Match-Trader operation' })
  }
  if (op === 'snapshot' && !/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Match-Trader account id' })
  }
  const creds = { platformUrl, email, password, brokerId: body?.brokerId?.trim() || undefined }

  try {
    return op === 'accounts'
      ? (await matchTraderAccounts(creds)).map((a) => ({
          tradingAccountId: a.tradingAccountId,
          name: a.offer?.name,
          currency: a.offer?.currency,
          demo: a.offer?.demo ?? a.offer?.system?.demo
        }))
      : await matchTraderSnapshot(creds, accountId)
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'Match-Trader'))
  }
})
