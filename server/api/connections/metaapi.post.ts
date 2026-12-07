// MetaApi proxy — the cloud bridge that reaches MetaTrader 4/5 accounts (the
// platform almost every forex/CFD prop firm runs: FTMO, FundedNext, The5ers,
// FundingPips, …). MetaTrader itself has no client REST API; MetaApi
// (metaapi.cloud) logs a cloud terminal into the user's MT account and exposes
// its state over REST. Verified against metaapi.cloud/docs:
//
//   Provisioning (account list):
//     GET https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts
//   Client API (per account, on the account's REGION host):
//     GET https://mt-client-api-v1.<region>.agiliumtrade.ai/users/current/accounts/<id>/account-information
//     GET https://mt-client-api-v1.<region>.agiliumtrade.ai/users/current/accounts/<id>/positions
//   Auth: header `auth-token: <MetaApi token>` on every call.
//
// The token is the user's own MetaApi API token (app.metaapi.cloud → API
// access); it transits this route and is never persisted. Hosts are fixed in
// code: the region and account id are validated against tight patterns before
// they are put in a URL, so the proxy cannot be pointed anywhere else.
// READ-ONLY: no trade endpoint is reachable.

import { proxyErrorResponse } from '../../utils/proxyError'

interface MetaapiProxyBody {
  /** MetaApi API token — the connection's apiKey slot. */
  apiKey?: string
  op?: 'accounts' | 'account-information' | 'positions'
  region?: string
  accountId?: string
}

const METAAPI_PROVISIONING = 'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai'
const REGION_RE = /^[a-z][a-z0-9-]{1,31}$/
const ACCOUNT_RE = /^[A-Za-z0-9-]{1,64}$/

function metaapiClientHost(region: string): string {
  return `https://mt-client-api-v1.${region}.agiliumtrade.ai`
}

export default defineEventHandler(async (event) => {
  const body = await readBody<MetaapiProxyBody>(event)
  const token = body?.apiKey?.trim()
  const op = body?.op
  if (!token) throw createError({ statusCode: 400, statusMessage: 'Missing MetaApi API token' })

  let url: string
  if (op === 'accounts') {
    url = `${METAAPI_PROVISIONING}/users/current/accounts`
  } else if (op === 'account-information' || op === 'positions') {
    const region = body?.region?.trim() ?? ''
    const accountId = body?.accountId?.trim() ?? ''
    if (!REGION_RE.test(region) || !ACCOUNT_RE.test(accountId)) {
      throw createError({ statusCode: 400, statusMessage: 'Invalid MetaApi account reference — reconnect the provider' })
    }
    url = `${metaapiClientHost(region)}/users/current/accounts/${accountId}/${op}`
  } else {
    throw createError({ statusCode: 400, statusMessage: 'Invalid MetaApi operation' })
  }

  try {
    return await $fetch<unknown>(url, {
      method: 'GET',
      headers: { 'auth-token': token, Accept: 'application/json' },
      query: op === 'accounts' ? { limit: 1000 } : undefined
    })
  } catch (err: unknown) {
    throw createError(proxyErrorResponse(err, 'MetaApi'))
  }
})
