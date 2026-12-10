// The keyed half of the API connectors (app/assets/connections/api_connectors.json):
// one read-only ServiceRestSpec per entry, built from the same data the catalog row,
// the browser adapter and the model's reference doc come from, so the four cannot
// drift apart.
//
// What each spec allows is what its entry declares, nothing wider:
//   - ONE fixed vendor host (`api.base`), or a vendor domain whose only variable part is
//     the user's account as a single DNS label ('https://{account}.zendesk.com');
//   - GET under the API families its documented reads live in (`api.getPrefixes`);
//   - POST only to the read queries it lists (`api.postRoutes`: a search, a stats query,
//     a translation) — every create/update/delete the vendor offers stays unreachable;
//   - the user's credential attached here, as the vendor wants it (a header, Basic auth
//     or a query parameter set AFTER the caller's params, so a widget cannot replace it).

import catalog from '../../app/assets/connections/api_connectors.json'
import type { ServiceRestSpec } from './serviceRest'

/** How an entry's credential travels (see api_connectors.json). */
export interface ApiConnectorAuth {
  in: 'header' | 'query' | 'basic'
  /** Header or query parameter name (not for basic). */
  name?: string
  prefix?: string
  /** A second credential (the `secret` field) in this header / query parameter. */
  second?: string
  secondPrefix?: string
  /** Basic: fixed user name, the key being the password. */
  user?: string
  /** Basic: fixed password, the key being the user name. */
  password?: string
  /** Basic: the user name is `apiKey`, the password `secret`. */
  pair?: boolean
  /** Basic: the user name is the connection's account (Twilio's account SID). */
  userFromAccount?: boolean
  /** Basic: appended to the user name (Zendesk's "<email>/token"). */
  userSuffix?: string
  keyUrl: string
  fields: { key: string; label: string; type: string; placeholder?: string }[]
}

export interface ApiConnectorApi {
  /** https://host, or https://{account}.vendor-domain */
  base: string
  getPrefixes: string[]
  /** Regex sources over the path; `\{account\}` stands for the filled-in account. */
  postRoutes?: string[]
  /** Fixed headers (versions, Accept), `{account}` filled in. */
  headers?: Record<string, string>
  /** Query parameters carrying the account, e.g. { cx: '{account}' }. */
  query?: Record<string, string>
  arrayBody?: boolean
  ping: { path: string; params?: Record<string, string> }
}

export interface ApiConnectorDef {
  id: string
  name: string
  category: string
  site: string
  description: { en: string; es: string }
  actions: unknown[]
  auth?: ApiConnectorAuth
  api?: ApiConnectorApi
}

export const API_CONNECTORS = (catalog as unknown as { connectors: ApiConnectorDef[] }).connectors

const fillAccount = (v: string, account: string) => v.split('{account}').join(account)

/** Basic auth's "user:password", as each vendor wants it. */
export function basicPair(auth: ApiConnectorAuth, apiKey: string, secret: string, account: string): string {
  if (auth.pair) return `${apiKey}${auth.userSuffix ?? ''}:${secret}`
  if (auth.userFromAccount) return `${account}:${apiKey}`
  if (auth.user !== undefined) return `${auth.user}:${apiKey}`
  return apiKey.includes(':') ? apiKey : `${apiKey}:${auth.password ?? ''}`
}

const utf8Base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))

export function apiConnectorSpec(def: ApiConnectorDef): ServiceRestSpec {
  const auth = def.auth!
  const api = def.api!
  const accountField = auth.fields.find((f) => f.key === 'account')
  const hostAccount = api.base.includes('{account}')
  return {
    label: def.name,
    ...(hostAccount ? { accountBase: api.base } : { regions: { api: api.base } }),
    ...(accountField ? { account: { label: accountField.label, host: hostAccount } } : {}),
    getPrefixes: api.getPrefixes,
    ...(api.postRoutes?.length
      ? { postRoutes: api.postRoutes.map((r) => new RegExp(r.split('\\{account\\}').join('[^/]+'))) }
      : {}),
    keyRequired: true,
    secretRequired: !!(auth.pair || auth.second),
    ...(api.arrayBody ? { allowArrayBody: true } : {}),
    headers: (apiKey, secret, _region, account) => {
      const h: Record<string, string> = {}
      for (const [k, v] of Object.entries(api.headers ?? {})) h[k] = fillAccount(v, account)
      if (auth.in === 'basic') h.Authorization = `Basic ${utf8Base64(basicPair(auth, apiKey, secret, account))}`
      if (auth.in === 'header') {
        h[auth.name!] = `${auth.prefix ?? ''}${apiKey}`
        if (auth.second) h[auth.second] = `${auth.secondPrefix ?? ''}${secret}`
      }
      return h
    },
    query: (apiKey, secret, account) => {
      const q: Record<string, string> = {}
      for (const [k, v] of Object.entries(api.query ?? {})) q[k] = fillAccount(v, account)
      if (auth.in === 'query') {
        q[auth.name!] = `${auth.prefix ?? ''}${apiKey}`
        if (auth.second) q[auth.second] = `${auth.secondPrefix ?? ''}${secret}`
      }
      return q
    }
  }
}

export const API_CONNECTOR_SPECS: Record<string, ServiceRestSpec> = Object.fromEntries(
  API_CONNECTORS.filter((d) => d.auth && d.api).map((d) => [d.id, apiConnectorSpec(d)])
)
