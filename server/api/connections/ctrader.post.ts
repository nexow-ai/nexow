// cTrader Open API proxy. The user's Open API application (client id + secret)
// and the OAuth access token transit this route and are never persisted; the
// socket work happens in server/utils/ctrader.ts. Three operations:
//   - exchange: consent code → access token (guided connect flow, /oauth/ctrader)
//   - accounts: the trading accounts the token was granted
//   - snapshot: trader state + open positions of one account
// READ-ONLY: the connect flow asks only for the `accounts` scope and no trading
// message is ever sent.

import { ctraderAccounts, ctraderExchangeCode, ctraderSnapshot } from '../../utils/ctrader'
import { proxyErrorResponse } from '../../utils/proxyError'

interface CtraderProxyBody {
  /** Open API client id — the connection's apiKey slot. */
  apiKey?: string
  secret?: string
  accessToken?: string
  op?: 'exchange' | 'accounts' | 'snapshot'
  code?: string
  redirectUri?: string
  accountId?: string | number
  isLive?: boolean
}

export default defineEventHandler(async (event) => {
  const body = await readBody<CtraderProxyBody>(event)
  const clientId = body?.apiKey?.trim()
  const clientSecret = body?.secret?.trim()
  const op = body?.op
  if (!clientId || !clientSecret) {
    throw createError({ statusCode: 400, statusMessage: 'Missing cTrader Open API client id or secret' })
  }
  if (op !== 'exchange' && op !== 'accounts' && op !== 'snapshot') {
    throw createError({ statusCode: 400, statusMessage: 'Invalid cTrader operation' })
  }

  if (op === 'exchange') {
    const code = body?.code?.trim()
    const redirectUri = body?.redirectUri?.trim() ?? ''
    // The redirect must be our own /oauth/ctrader landing page — it is echoed to
    // cTrader, which only accepts URIs registered on the user's application.
    if (!code || !/^https:\/\/[^/]+\/oauth\/ctrader$/.test(redirectUri)) {
      throw createError({ statusCode: 400, statusMessage: 'Invalid cTrader authorization code or redirect' })
    }
    try {
      return await ctraderExchangeCode({ code, redirectUri, clientId, clientSecret })
    } catch (err: unknown) {
      throw createError(proxyErrorResponse(err, 'cTrader'))
    }
  }

  const accessToken = body?.accessToken?.trim()
  if (!accessToken) {
    throw createError({ statusCode: 400, statusMessage: 'Missing cTrader access token — authorize the account first' })
  }
  const creds = { clientId, clientSecret, accessToken }
  const accountId = Number(body?.accountId)
  if (op === 'snapshot' && (!Number.isSafeInteger(accountId) || accountId <= 0)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid cTrader account id' })
  }

  try {
    return op === 'accounts' ? await ctraderAccounts(creds) : await ctraderSnapshot(creds, accountId, body?.isLive === true)
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'cTrader'))
  }
})
