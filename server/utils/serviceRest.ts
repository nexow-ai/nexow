// Shared read-only proxy for the keyed monitoring and analytics services
// (Grafana, Prometheus, Datadog, Sentry, PagerDuty, PostHog, Amplitude,
// Metabase). Same contract as ./simpleKeyedProxy — the caller's OWN credential
// is attached server-side and never persisted — plus what these services need
// and that one cannot do:
//   - REGION hosts picked from a fixed table (Datadog sites, EU instances), so a
//     cloud venue can never be pointed anywhere else;
//   - a user BASE URL for self-hosted tools (Grafana, Prometheus, Metabase):
//     https only, no credentials or query in it, never a private/local host,
//     and redirects are refused (a public host must not bounce the request
//     into our network);
//   - auth schemes beyond one header (Bearer, PagerDuty's `Token token=`,
//     Datadog's key pair, Amplitude's Basic);
//   - POST only to an explicit list of READ queries (HogQL, a saved Metabase
//     question, Grafana's datasource query, Datadog log/metric search), with the
//     JSON body passed as params.body — the Google pack's convention. Everything
//     else is GET under the service's API prefix.
// The warehouses ride the same route: Databricks SQL (workspace hosts only,
// read-only SQL checked in ./readOnlySql) and the Redshift Data API (an
// action allow-list, SigV4-signed in ./awsSigV4 with the user's IAM keys).

import { API_CONNECTOR_SPECS } from './apiConnectorSpecs'
import { signAwsV4 } from './awsSigV4'
import { hexBytes, hs256Jwt, rs256Jwt } from './jwtSign'
import { isRefusedDbHost } from './net/privateHost'
import { proxyErrorResponse } from './proxyError'
import { readOnlySqlRefusal } from './readOnlySql'

export interface ServiceRestBody {
  apiKey?: string
  /** Second credential (Datadog application key, Amplitude secret key). */
  secret?: string
  /** Self-hosted services: the instance URL. */
  baseUrl?: string
  /** Cloud services: a key of the spec's `regions` table. */
  region?: string
  /** Microsoft Entra tenant (directory) ID or domain, for Microsoft Graph. */
  tenant?: string
  /** Revolut Business: the refresh token from the one-time consent. */
  refreshToken?: string
  /** Revolut Business: the JWT issuer — the domain of the app's redirect URI. */
  issuer?: string
  /** The user's own account on a multi-tenant API (subdomain, store hash, site id…),
   *  for specs with `account`: never a credential, only WHERE the key applies. */
  account?: string
  path?: string
  params?: Record<string, string | number>
}

export interface ServiceRestSpec {
  label: string
  /** Fixed cloud hosts by region (first entry is the default). Absent → baseUrl. */
  regions?: Record<string, string>
  /** GET paths must start with one of these (or equal one, with exactPaths). */
  getPrefixes: string[]
  exactPaths?: boolean
  /** The only paths a POST may target (read queries). */
  postRoutes?: RegExp[]
  keyRequired: boolean
  secretRequired?: boolean
  /** Extra read-only check on a POST body (e.g. refuse GraphQL mutations). */
  checkBody?: (path: string, body: Record<string, unknown>) => void
  /** `region` is the resolved region key ('' for user-URL services); `account` the
   *  validated account for specs with `account` ('' otherwise). */
  headers: (apiKey: string, secret: string, region: string, account: string) => Record<string, string>
  /** Query parameters the SERVER adds (a key sent as ?api_key=, an account id). Set
   *  after the caller's params, so a widget can never replace them. */
  query?: (apiKey: string, secret: string, account: string) => Record<string, string>
  /** The connection carries an account (see ServiceRestBody.account). `host`: it is a
   *  DNS label in `accountBase`; otherwise it fills `{account}` in a path, a header or
   *  the query, URL-encoded. */
  account?: { label: string; host: boolean }
  /** The API host for `account.host` specs, e.g. 'https://{account}.zendesk.com': a
   *  vendor domain with the account as ONE label, so it can only ever reach that vendor. */
  accountBase?: string
  /** A read POST whose JSON body is an array (17TRACK's tracking-number list). */
  allowArrayBody?: boolean
  /** Keyless multi-host APIs (DefiLlama): a first path segment listed here
   *  selects that host and is stripped, e.g. '/coins/prices/…' → coins host. */
  pathHosts?: Record<string, string>
  /** User base URL services: the host must end with one of these (the
   *  vendor's own cloud domains), so the proxy only ever reaches that vendor. */
  hostSuffixes?: string[]
  /** AWS JSON-protocol APIs: the path is '/<Action>' from `actions`, sent as a
   *  POST to '/' with X-Amz-Target and SigV4-signed with apiKey (access key id)
   *  and secret (secret access key). */
  aws?: { service: string; targetPrefix: string; actions: string[] }
  /** OAuth client credentials (PayPal): apiKey/secret are the app's client ID
   *  and secret, exchanged at this path for a short-lived Bearer token. A
   *  `tokenUrl` (Microsoft: a per-tenant host) replaces the path on the API host. */
  clientCredentials?: {
    tokenPath?: string
    tokenUrl?: (tenant: string) => string
    scope?: string
    /** How the client authenticates at the token endpoint: HTTP Basic (RFC 6749's
     *  default), `form` — client_id/client_secret in the form body (Looker) — or
     *  `revolut` — a refresh_token grant with an RS256 client assertion signed by
     *  the app's private key (the `secret`), issued for `body.issuer`. */
    clientAuth?: 'basic' | 'form' | 'revolut'
    /** Authorization scheme of the API calls (default Bearer; Looker: `token`). */
    scheme?: string
  }
  /** Paths may hold '..' inside a segment (GitHub's /compare/main...dev); a '..' segment never. */
  rangePaths?: boolean
  /** Headers signed per request (Bloomberg Data License's JWT). */
  signRequest?: (r: { method: string; url: string; apiKey: string; secret: string }) => Promise<Record<string, string>>
}

/** For a token-exchange service with no cheap read: `validate` sends this path and
 *  gets `{ ok: true }` once the credentials have been exchanged for a token. */
export const SERVICE_AUTH_CHECK_PATH = '/_nexow/auth-check'

/** Bloomberg Data License (BEAP) per-request JWT, as Bloomberg's own beap_auth
 *  sample builds it: HS256 over the method/host/path, keyed by the hex secret. */
export async function bloombergJwtHeaders(r: { method: string; url: string; apiKey: string; secret: string }): Promise<Record<string, string>> {
  let key: Uint8Array<ArrayBuffer>
  try {
    key = hexBytes(r.secret)
  } catch {
    throw new ServiceRestError('Paste the Bloomberg client_secret exactly as in your credential file (a hex string)')
  }
  const u = new URL(r.url)
  const now = Math.floor(Date.now() / 1000)
  const token = await hs256Jwt(
    {
      iss: r.apiKey,
      exp: now + 25,
      nbf: now - 25,
      iat: now - 25,
      jti: crypto.randomUUID(),
      region: 'default',
      method: r.method.toUpperCase(),
      path: u.pathname,
      host: u.hostname,
      client_id: r.apiKey
    },
    key
  )
  return { JWT: token, 'api-version': '2' }
}

/** Revolut Business endpoints that read (all GET). */
export const REVOLUT_READ_PREFIXES = [
  '/api/1.0/accounts',
  '/api/1.0/counterparties',
  '/api/1.0/counterparty/',
  '/api/1.0/transactions',
  '/api/1.0/transaction/',
  '/api/1.0/rate',
  '/api/1.0/expenses',
  '/api/1.0/expense/',
  '/api/1.0/cards',
  '/api/1.0/team-members'
]

/** A Looker inline query run: a read whose body is a query definition, nothing else. */
const LOOKER_QUERY_FIELDS = new Set(['model', 'view', 'fields', 'pivots', 'fill_fields', 'filters', 'filter_expression', 'sorts', 'limit', 'column_limit', 'total', 'row_total', 'subtotals', 'dynamic_fields', 'query_timezone'])
export function assertLookerQuery(body: Record<string, unknown>): void {
  for (const k of Object.keys(body)) {
    if (!LOOKER_QUERY_FIELDS.has(k)) throw new ServiceRestError(`Looker query field '${k}' is not allowed`)
  }
  if (typeof body.model !== 'string' || typeof body.view !== 'string') {
    throw new ServiceRestError('A Looker query needs a model and a view (explore)')
  }
}

/** A Microsoft Entra tenant: a GUID or a domain (contoso.onmicrosoft.com). */
/** Revolut Business: the refresh token and the JWT issuer (redirect-URI domain). */
export function revolutGrant(body: ServiceRestBody): { refreshToken: string; issuer: string } {
  const refreshToken = (body?.refreshToken ?? '').trim()
  const issuer = (body?.issuer ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()
  if (!/^[A-Za-z0-9._~-]{10,400}$/.test(refreshToken)) {
    throw new ServiceRestError('Paste the Revolut Business refresh token from the one-time consent (oa_prod_… or oa_sand_…)')
  }
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(issuer)) {
    throw new ServiceRestError('Enter the JWT issuer: the domain of the redirect URI set on your Revolut Business API certificate')
  }
  return { refreshToken, issuer }
}

export function msTenant(raw: string | undefined): string {
  const t = (raw ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{1,99}$/.test(t) || t.includes('..')) {
    throw new ServiceRestError('Enter your Microsoft Entra tenant ID (a GUID) or primary domain')
  }
  return t
}

const MAX_PARAMS = 40
/** Pinned Notion API version (the stable databases-era contract). */
export const NOTION_VERSION = '2022-06-28'

/** Slack Web API methods that only read. A path must equal /api/<method>. */
export const SLACK_READ_METHODS = [
  'auth.test',
  'team.info',
  'conversations.list',
  'conversations.info',
  'conversations.history',
  'conversations.replies',
  'conversations.members',
  'users.list',
  'users.info',
  'users.profile.get',
  'usergroups.list',
  'reactions.get',
  'pins.list',
  'bookmarks.list',
  'emoji.list',
  'search.messages'
]

/** A GraphQL body that can only read: a query string with no mutation or
 *  subscription operation. Fails closed — the word anywhere in the document
 *  (even in a comment) is refused rather than parsed around. */
export function assertGraphqlRead(body: Record<string, unknown>, label: string): void {
  const query = body.query
  if (typeof query !== 'string' || !query.trim()) throw new ServiceRestError(`${label} params.body needs a GraphQL query string`)
  if (/\b(mutation|subscription)\b/i.test(query)) {
    throw new ServiceRestError(`${label} is read-only: mutations and subscriptions are not allowed`)
  }
  for (const k of Object.keys(body)) {
    if (!['query', 'variables', 'operationName'].includes(k)) throw new ServiceRestError(`${label} body field '${k}' is not allowed`)
  }
}

const MAX_PARAM_LEN = 2000
const MAX_BODY_LEN = 32_000

const bearer = (k: string): Record<string, string> => (k ? { Authorization: `Bearer ${k}` } : {})

/** Databricks workspace domains: AWS, Azure, GCP and the government clouds. */
export const DATABRICKS_HOST_SUFFIXES = [
  '.cloud.databricks.com',
  '.azuredatabricks.net',
  '.gcp.databricks.com',
  '.cloud.databricks.us',
  '.databricks.azure.us',
  '.databricks.azure.cn'
]

/** Fields a Databricks SQL statement may carry. Results come back inline as
 *  JSON arrays; EXTERNAL_LINKS and Arrow are not used. */
const DATABRICKS_STATEMENT_FIELDS = [
  'statement',
  'warehouse_id',
  'catalog',
  'schema',
  'parameters',
  'row_limit',
  'byte_limit',
  'wait_timeout',
  'on_wait_timeout',
  'disposition',
  'format'
]

export function assertDatabricksStatement(body: Record<string, unknown>): void {
  for (const k of Object.keys(body)) {
    if (!DATABRICKS_STATEMENT_FIELDS.includes(k)) throw new ServiceRestError(`Databricks statement field '${k}' is not allowed`)
  }
  const refusal = readOnlySqlRefusal(body.statement)
  if (refusal) throw new ServiceRestError(`Databricks: ${refusal}`)
  // The row cap is enforced here, not trusted to the client.
  const rowLimit = body.row_limit
  if (typeof rowLimit !== 'number' || !Number.isInteger(rowLimit) || rowLimit < 1 || rowLimit > 50_000) {
    throw new ServiceRestError('Databricks row_limit must be an integer from 1 to 50000')
  }
  if (typeof body.warehouse_id !== 'string' || !/^[A-Za-z0-9]+$/.test(body.warehouse_id)) {
    throw new ServiceRestError('Databricks needs the SQL warehouse ID (warehouse_id)')
  }
  if (body.disposition !== undefined && body.disposition !== 'INLINE') throw new ServiceRestError('Databricks results must be INLINE')
  if (body.format !== undefined && body.format !== 'JSON_ARRAY') throw new ServiceRestError('Databricks results must be JSON_ARRAY')
}

/** Redshift Data API actions that only read. Execute is checked for SQL;
 *  BatchExecuteStatement and CancelStatement are absent. */
export const REDSHIFT_READ_ACTIONS = [
  'ExecuteStatement',
  'DescribeStatement',
  'GetStatementResult',
  'ListStatements',
  'ListDatabases',
  'ListSchemas',
  'ListTables',
  'DescribeTable'
]

const REDSHIFT_STATEMENT_FIELDS = [
  'Sql',
  'Database',
  'ClusterIdentifier',
  'WorkgroupName',
  'DbUser',
  'SecretArn',
  'Parameters',
  'StatementName',
  'ResultFormat'
]

export function assertRedshiftStatement(body: Record<string, unknown>): void {
  for (const k of Object.keys(body)) {
    if (!REDSHIFT_STATEMENT_FIELDS.includes(k)) throw new ServiceRestError(`Redshift statement field '${k}' is not allowed`)
  }
  const refusal = readOnlySqlRefusal(body.Sql)
  if (refusal) throw new ServiceRestError(`Redshift: ${refusal}`)
  if (body.ResultFormat !== undefined && body.ResultFormat !== 'JSON') throw new ServiceRestError('Redshift results must be JSON')
}

/** Plaid endpoints that only read an Item the user already linked. Link
 *  token creation, public-token exchange, transfers and sandbox helpers are
 *  absent. */
export const PLAID_READ_ROUTES = [
  '/item/get',
  '/accounts/get',
  '/accounts/balance/get',
  '/institutions/get_by_id',
  '/transactions/sync',
  '/transactions/get',
  '/transactions/recurring/get',
  '/investments/holdings/get',
  '/investments/transactions/get',
  '/liabilities/get'
]

/** Regions where the Redshift Data API is offered (first is the default). */
export const REDSHIFT_REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'sa-east-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-central-1',
  'eu-central-2',
  'eu-north-1',
  'eu-south-1',
  'eu-south-2',
  'ap-south-1',
  'ap-south-2',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-northeast-3',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-southeast-3',
  'ap-southeast-4',
  'ap-east-1',
  'me-south-1',
  'me-central-1',
  'il-central-1',
  'af-south-1'
]

export const SERVICE_REST: Record<string, ServiceRestSpec> = {
  grafana: {
    label: 'Grafana',
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/ds\/query$/],
    keyRequired: false,
    headers: (k) => bearer(k)
  },
  prometheus: {
    label: 'Prometheus',
    getPrefixes: ['/api/v1/'],
    keyRequired: false,
    headers: (k) => bearer(k)
  },
  metabase: {
    label: 'Metabase',
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/card\/\d+\/query$/],
    keyRequired: true,
    headers: (k) => ({ 'X-API-Key': k })
  },
  datadog: {
    label: 'Datadog',
    regions: {
      us1: 'https://api.datadoghq.com',
      us3: 'https://api.us3.datadoghq.com',
      us5: 'https://api.us5.datadoghq.com',
      eu1: 'https://api.datadoghq.eu',
      ap1: 'https://api.ap1.datadoghq.com',
      ap2: 'https://api.ap2.datadoghq.com',
      gov: 'https://api.ddog-gov.com'
    },
    getPrefixes: ['/api/v1/', '/api/v2/'],
    postRoutes: [/^\/api\/v2\/logs\/events\/search$/, /^\/api\/v2\/query\/(timeseries|scalar)$/],
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ 'DD-API-KEY': k, 'DD-APPLICATION-KEY': s })
  },
  sentry: {
    label: 'Sentry',
    regions: { us: 'https://sentry.io', de: 'https://de.sentry.io' },
    getPrefixes: ['/api/0/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  pagerduty: {
    label: 'PagerDuty',
    regions: { us: 'https://api.pagerduty.com', eu: 'https://api.eu.pagerduty.com' },
    getPrefixes: ['/'],
    keyRequired: true,
    headers: (k) => ({ Authorization: `Token token=${k}`, Accept: 'application/vnd.pagerduty+json;version=2' })
  },
  posthog: {
    label: 'PostHog',
    regions: { us: 'https://us.posthog.com', eu: 'https://eu.posthog.com' },
    getPrefixes: ['/api/'],
    postRoutes: [/^\/api\/(projects|environments)\/[A-Za-z0-9_-]+\/query\/?$/],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  // Brokers, read-only: account state, positions and market data. Order
  // placement is POST/PUT/DELETE and none of it is on the list.
  tradier: {
    label: 'Tradier',
    regions: { live: 'https://api.tradier.com', sandbox: 'https://sandbox.tradier.com' },
    getPrefixes: ['/v1/user/profile', '/v1/accounts/', '/v1/markets/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  etoro: {
    label: 'eToro',
    regions: { api: 'https://public-api.etoro.com' },
    getPrefixes: ['/api/v1/trading/info/', '/api/v1/market-data/', '/api/v2/market-data/'],
    keyRequired: true,
    secretRequired: true,
    // x-api-key = the app's public key, x-user-key = the account's user key;
    // every request needs a fresh x-request-id.
    headers: (k, s) => ({ 'x-api-key': k, 'x-user-key': s, 'x-request-id': globalThis.crypto.randomUUID() })
  },
  // Productivity tools with a personal/integration token.
  notion: {
    label: 'Notion',
    regions: { api: 'https://api.notion.com' },
    getPrefixes: ['/v1/pages/', '/v1/blocks/', '/v1/databases/', '/v1/users', '/v1/comments'],
    // Notion's search and database query are POST but read-only.
    postRoutes: [/^\/v1\/search$/, /^\/v1\/databases\/[A-Za-z0-9-]+\/query$/],
    keyRequired: true,
    headers: (k) => ({ ...bearer(k), 'Notion-Version': NOTION_VERSION })
  },
  linear: {
    label: 'Linear',
    regions: { api: 'https://api.linear.app' },
    getPrefixes: [],
    postRoutes: [/^\/graphql$/],
    keyRequired: true,
    // Personal API keys go in Authorization as-is (no Bearer).
    headers: (k) => ({ Authorization: k }),
    checkBody: (_path, body) => assertGraphqlRead(body, 'Linear')
  },
  slack: {
    label: 'Slack',
    regions: { api: 'https://slack.com' },
    // An exact list of Web API READ methods; chat.*, *.create, *.set… are absent.
    getPrefixes: SLACK_READ_METHODS.map((m) => `/api/${m}`),
    // Prefix matching would let '/api/users.list' admit '/api/users.listX';
    // Slack has no such methods, but exactness is enforced anyway.
    exactPaths: true,
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  // Warehouses, read-only SQL (server/utils/readOnlySql.ts) plus catalog reads.
  databricks: {
    label: 'Databricks',
    hostSuffixes: DATABRICKS_HOST_SUFFIXES,
    getPrefixes: [
      '/api/2.0/preview/scim/v2/Me',
      '/api/2.0/sql/warehouses',
      // Polling a statement and reading its result chunks (cancel is a POST).
      '/api/2.0/sql/statements/',
      '/api/2.1/unity-catalog/catalogs',
      '/api/2.1/unity-catalog/schemas',
      '/api/2.1/unity-catalog/tables'
    ],
    postRoutes: [/^\/api\/2\.0\/sql\/statements\/?$/],
    keyRequired: true,
    headers: (k) => bearer(k),
    checkBody: (_path, body) => assertDatabricksStatement(body)
  },
  redshift: {
    label: 'Amazon Redshift',
    regions: Object.fromEntries(REDSHIFT_REGIONS.map((r) => [r, `https://redshift-data.${r}.amazonaws.com`])),
    getPrefixes: [],
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    aws: { service: 'redshift-data', targetPrefix: 'RedshiftData', actions: REDSHIFT_READ_ACTIONS },
    checkBody: (path, body) => {
      if (path === '/ExecuteStatement') assertRedshiftStatement(body)
    }
  },
  // Payments, read-only. Every write in these APIs is a POST/PUT/PATCH/DELETE
  // that is not on a list here; Plaid's reads are POSTs, so they are listed.
  stripe: {
    label: 'Stripe',
    regions: { api: 'https://api.stripe.com' },
    getPrefixes: [
      '/v1/account',
      '/v1/balance',
      '/v1/balance_transactions',
      '/v1/charges',
      '/v1/payment_intents',
      '/v1/refunds',
      '/v1/disputes',
      '/v1/payouts',
      '/v1/customers',
      '/v1/invoices',
      '/v1/subscriptions',
      '/v1/products',
      '/v1/prices',
      '/v1/events'
    ],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  wise: {
    label: 'Wise',
    regions: { live: 'https://api.wise.com', sandbox: 'https://api.wise-sandbox.com' },
    getPrefixes: ['/v1/me', '/v1/profiles', '/v2/profiles', '/v4/profiles/', '/v1/transfers', '/v1/rates'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  paypal: {
    label: 'PayPal',
    regions: { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' },
    getPrefixes: [
      '/v1/reporting/transactions',
      '/v1/reporting/balances',
      '/v2/invoicing/invoices',
      '/v1/billing/plans',
      '/v1/billing/subscriptions/',
      '/v1/catalogs/products',
      '/v1/customer/disputes',
      '/v2/checkout/orders/',
      '/v2/payments/captures/',
      '/v2/payments/authorizations/',
      '/v2/payments/refunds/'
    ],
    keyRequired: true,
    secretRequired: true,
    // The Bearer token comes from the client-credentials exchange.
    headers: () => ({}),
    clientCredentials: { tokenPath: '/v1/oauth2/token' }
  },
  adyen: {
    label: 'Adyen',
    // The Management API: company, merchant accounts, stores, terminals, webhooks.
    regions: { live: 'https://management-live.adyen.com', test: 'https://management-test.adyen.com' },
    getPrefixes: ['/v3/'],
    keyRequired: true,
    headers: (k) => ({ 'X-API-Key': k })
  },
  plaid: {
    label: 'Plaid',
    regions: { production: 'https://production.plaid.com', sandbox: 'https://sandbox.plaid.com' },
    getPrefixes: [],
    postRoutes: PLAID_READ_ROUTES.map((r) => new RegExp(`^${r.replace(/\//g, '\\/')}$`)),
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ 'PLAID-CLIENT-ID': k, 'PLAID-SECRET': s }),
    // Credentials travel as headers only; never let a body override them.
    checkBody: (_path, body) => {
      for (const k of ['client_id', 'secret']) {
        if (k in body) throw new ServiceRestError(`Plaid body field '${k}' is not allowed (the connection's keys are used)`)
      }
    }
  },
  // Commerce, read-only: catalog, orders and listings; every write is refused.
  shopify: {
    label: 'Shopify',
    hostSuffixes: ['.myshopify.com'],
    getPrefixes: ['/admin/api/'],
    postRoutes: [/^\/admin\/api\/\d{4}-\d{2}\/graphql\.json$/],
    keyRequired: true,
    headers: (k) => ({ 'X-Shopify-Access-Token': k }),
    checkBody: (_path, body) => assertGraphqlRead(body, 'Shopify')
  },
  woocommerce: {
    label: 'WooCommerce',
    getPrefixes: ['/wp-json/wc/v3/'],
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ Authorization: `Basic ${btoa(`${k}:${s}`)}` })
  },
  ebay: {
    label: 'eBay',
    regions: { production: 'https://api.ebay.com', sandbox: 'https://api.sandbox.ebay.com' },
    // Public marketplace data with an application token (no seller account).
    getPrefixes: ['/buy/browse/v1/item_summary/search', '/buy/browse/v1/item/', '/commerce/taxonomy/v1/'],
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    clientCredentials: { tokenPath: '/identity/v1/oauth2/token', scope: 'https://api.ebay.com/oauth/api_scope' }
  },
  etsy: {
    label: 'Etsy',
    regions: { api: 'https://openapi.etsy.com' },
    getPrefixes: [
      '/v3/application/openapi-ping',
      '/v3/application/listings',
      '/v3/application/shops',
      '/v3/application/users/',
      '/v3/application/seller-taxonomy/',
      '/v3/application/buyer-taxonomy/'
    ],
    keyRequired: true,
    secretRequired: true,
    // Etsy wants the app's keystring and shared secret joined by a colon.
    headers: (k, s) => ({ 'x-api-key': `${k}:${s}` })
  },
  // Travel and sports data.
  duffel: {
    label: 'Duffel',
    regions: { api: 'https://api.duffel.com' },
    getPrefixes: [
      '/air/airlines',
      '/air/airports',
      '/air/aircraft',
      '/air/offers',
      '/air/offer_requests',
      '/air/orders',
      '/air/seat_maps',
      '/places/suggestions'
    ],
    // A flight SEARCH is a POST that creates an offer request; it books and
    // charges nothing. Orders (bookings) and payments are refused.
    postRoutes: [/^\/air\/offer_requests$/],
    keyRequired: true,
    headers: (k) => ({ ...bearer(k), 'Duffel-Version': 'v2' }),
    checkBody: (_path, body) => {
      for (const k of Object.keys(body)) {
        if (k !== 'data') throw new ServiceRestError(`Duffel offer request field '${k}' is not allowed (wrap the search in { data })`)
      }
    }
  },
  flightaware: {
    label: 'FlightAware AeroAPI',
    regions: { api: 'https://aeroapi.flightaware.com' },
    getPrefixes: [
      '/aeroapi/flights/',
      '/aeroapi/airports',
      '/aeroapi/operators',
      '/aeroapi/aircraft/',
      '/aeroapi/history/',
      '/aeroapi/schedules/',
      '/aeroapi/account/usage'
    ],
    keyRequired: true,
    headers: (k) => ({ 'x-apikey': k })
  },
  football_data: {
    label: 'Football-Data.org',
    regions: { api: 'https://api.football-data.org' },
    getPrefixes: ['/v4/'],
    keyRequired: true,
    headers: (k) => ({ 'X-Auth-Token': k })
  },
  // Work tools with the user's own token.
  github: {
    label: 'GitHub',
    regions: { api: 'https://api.github.com' },
    getPrefixes: ['/'],
    rangePaths: true,
    postRoutes: [/^\/graphql$/],
    keyRequired: true,
    headers: (k) => ({ ...bearer(k), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }),
    checkBody: (_path, body) => assertGraphqlRead(body, 'GitHub')
  },
  airtable: {
    label: 'Airtable',
    regions: { api: 'https://api.airtable.com' },
    getPrefixes: ['/v0/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  hubspot: {
    label: 'HubSpot',
    regions: { api: 'https://api.hubapi.com' },
    getPrefixes: ['/crm/v3/', '/crm/v4/', '/account-info/v3/', '/marketing/v3/', '/automation/v4/', '/conversations/v3/', '/settings/v3/users'],
    // CRM search and batch read are POST reads; create/update/archive are not listed.
    postRoutes: [/^\/crm\/v3\/objects\/[A-Za-z0-9_-]+\/(search|batch\/read)$/],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  microsoft365: {
    label: 'Microsoft 365',
    regions: { global: 'https://graph.microsoft.com' },
    // Microsoft Graph with an app-only token: every GET under v1.0 reads.
    getPrefixes: ['/v1.0/'],
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    clientCredentials: {
      tokenUrl: (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
      scope: 'https://graph.microsoft.com/.default'
    }
  },
  // Meta Graph API, read-only (every write is a POST/DELETE).
  facebook: {
    label: 'Facebook',
    regions: { graph: 'https://graph.facebook.com' },
    getPrefixes: ['/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  instagram: {
    label: 'Instagram',
    // Instagram API with Instagram Login (professional accounts).
    regions: { graph: 'https://graph.instagram.com' },
    getPrefixes: ['/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  // Home Assistant REST API on the user's public URL (Nabu Casa or own
  // domain). Reads only: calling a service or firing an event is a POST.
  home_assistant: {
    label: 'Home Assistant',
    getPrefixes: ['/api/'],
    keyRequired: true,
    headers: (k) => bearer(k)
  },
  // Crypto market data.
  coingecko: {
    label: 'CoinGecko',
    regions: { demo: 'https://api.coingecko.com', pro: 'https://pro-api.coingecko.com' },
    getPrefixes: ['/api/v3/'],
    keyRequired: false,
    headers: (k, _s, region): Record<string, string> =>
      k ? (region === 'pro' ? { 'x-cg-pro-api-key': k } : { 'x-cg-demo-api-key': k }) : {}
  },
  defillama: {
    label: 'DefiLlama',
    regions: { api: 'https://api.llama.fi' },
    pathHosts: {
      coins: 'https://coins.llama.fi',
      stablecoins: 'https://stablecoins.llama.fi',
      yields: 'https://yields.llama.fi'
    },
    getPrefixes: ['/'],
    keyRequired: false,
    headers: () => ({})
  },
  // Looker (Google Cloud core and legacy hosted instances), API 4.0. The API
  // client ID/secret log in for a short-lived token sent as `token <t>`.
  looker: {
    label: 'Looker',
    hostSuffixes: ['.looker.com', '.looker.app'],
    getPrefixes: ['/api/4.0/'],
    // Running a query (inline definition) is a read; nothing is saved.
    postRoutes: [/^\/api\/4\.0\/queries\/run\/(json|json_detail|csv)$/],
    checkBody: (_path, body) => assertLookerQuery(body),
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    clientCredentials: { tokenPath: '/api/4.0/login', clientAuth: 'form', scheme: 'token' }
  },
  // Revolut Business API: accounts, balances, transactions, counterparties.
  revolut: {
    label: 'Revolut Business',
    regions: { live: 'https://b2b.revolut.com', sandbox: 'https://sandbox-b2b.revolut.com' },
    getPrefixes: REVOLUT_READ_PREFIXES,
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    clientCredentials: { tokenPath: '/api/1.0/auth/token', clientAuth: 'revolut' }
  },
  // Bloomberg Data License REST API (BEAP / Hypermedia): catalogs, datasets,
  // distributions, requests. Every call carries a fresh HS256 JWT.
  bloomberg: {
    label: 'Bloomberg Data License',
    regions: { api: 'https://api.bloomberg.com' },
    getPrefixes: ['/eap/'],
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    signRequest: bloombergJwtHeaders
  },
  // Morningstar's API platform (Direct Web Services and the data APIs on the
  // us-api host): the account's API user name/password buy a Bearer token.
  morningstar: {
    label: 'Morningstar',
    regions: { us: 'https://www.us-api.morningstar.com' },
    getPrefixes: ['/'],
    keyRequired: true,
    secretRequired: true,
    headers: () => ({}),
    clientCredentials: { tokenPath: '/token/oauth' }
  },
  amplitude: {
    label: 'Amplitude',
    regions: { us: 'https://amplitude.com', eu: 'https://analytics.eu.amplitude.com' },
    getPrefixes: ['/api/2/', '/api/3/'],
    keyRequired: true,
    secretRequired: true,
    headers: (k, s) => ({ Authorization: `Basic ${btoa(`${k}:${s}`)}` })
  },
  // The official REST APIs of app/assets/connections/api_connectors.json, built by
  // ./apiConnectorSpecs from the same entries the docs and the catalog come from.
  ...API_CONNECTOR_SPECS
}

/** A DNS label: what an account may be when it becomes part of the API host. */
const ACCOUNT_HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
/** Anything else (store hash, site id, search-engine id, UUID): URL-encoded where used. */
const ACCOUNT_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/

/** The connection's account, checked; '' for specs without one. */
export function resolveAccount(spec: ServiceRestSpec, raw: string | undefined): string {
  if (!spec.account) return ''
  const account = (raw ?? '').trim()
  if (!account) throw new ServiceRestError(`Enter your ${spec.label} ${spec.account.label}`)
  if (!(spec.account.host ? ACCOUNT_HOST_LABEL : ACCOUNT_VALUE).test(account)) {
    throw new ServiceRestError(`Enter your ${spec.label} ${spec.account.label} as it appears in your ${spec.label} address`)
  }
  return account
}

export class ServiceRestError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
  }
}

/** A self-hosted instance URL → its origin plus optional sub-path (no trailing
 *  slash). https only; no userinfo, query or fragment; never a private host. */
export function normalizeInstanceUrl(raw: string | undefined, label: string): string {
  const text = (raw ?? '').trim()
  if (!text) throw new ServiceRestError(`Enter your ${label} URL (https://…)`)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ServiceRestError(`Enter your ${label} URL as https://host[/path]`)
  }
  if (url.protocol !== 'https:') throw new ServiceRestError(`${label} URL must use https://`)
  if (url.username || url.password || url.search || url.hash) {
    throw new ServiceRestError(`${label} URL must not contain credentials, a query or a fragment`)
  }
  if (isRefusedDbHost(url.hostname)) {
    throw new ServiceRestError(`Private or local ${label} hosts are not reachable from the cloud`)
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export interface ResolvedServiceRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: unknown
  /** True for user-supplied hosts: redirects must not be followed. */
  userHost: boolean
  /** AWS APIs: sign these headers + the (string) body with SigV4 before sending. */
  awsSign?: { region: string; service: string; accessKeyId: string; secretAccessKey: string; signed: Record<string, string> }
  /** Client-credentials services: fetch a Bearer token here before sending. */
  tokenExchange?: {
    url: string
    clientId: string
    clientSecret: string
    scope?: string
    clientAuth?: 'basic' | 'form' | 'revolut'
    scheme?: string
    refreshToken?: string
    issuer?: string
  }
  /** True for SERVICE_AUTH_CHECK_PATH: only the token exchange runs. */
  authCheck?: boolean
}

/** A path that could leave the API it was written for (another host, a '..' segment, a
 *  smuggled query). `rangePaths` allows '..' inside a segment. */
export function isUnsafePath(path: string, rangePaths = false): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || /%2e|[?#\\\s]|\p{Cc}/iu.test(path)) return true
  return rangePaths ? /\/\.\.?(?:\/|$)/.test(path) : path.includes('..')
}

/** Validate a proxy body against a service spec and build the upstream request.
 *  Pure (no I/O) so the whole boundary is unit-testable. */
export function resolveServiceRequest(spec: ServiceRestSpec, body: ServiceRestBody): ResolvedServiceRequest {
  const apiKey = (body?.apiKey ?? '').trim()
  const secret = (body?.secret ?? '').trim()
  if (spec.keyRequired && !apiKey) throw new ServiceRestError(`Missing ${spec.label} API key`)
  if (spec.secretRequired && !secret) throw new ServiceRestError(`Missing ${spec.label} secret key`)

  const account = resolveAccount(spec, body?.account)
  let base: string
  let regionKey = ''
  if (spec.accountBase) {
    base = spec.accountBase.replace('{account}', account)
  } else if (spec.regions) {
    const region = (body?.region ?? '').trim() || Object.keys(spec.regions)[0]!
    if (!Object.hasOwn(spec.regions, region)) throw new ServiceRestError(`Unknown ${spec.label} region '${region}'`)
    base = spec.regions[region]!
    regionKey = region
  } else {
    base = normalizeInstanceUrl(body?.baseUrl, spec.label)
    const host = new URL(base).hostname.toLowerCase()
    if (spec.hostSuffixes && !spec.hostSuffixes.some((sfx) => host.endsWith(sfx))) {
      throw new ServiceRestError(`Enter your ${spec.label} URL: the host must end in ${spec.hostSuffixes.join(' or ')}`)
    }
  }

  // A path names the account as the literal `{account}`; the server fills it in.
  const withAccount = (p: string) => (spec.account ? p.split('{account}').join(encodeURIComponent(account)) : p)
  const path = withAccount(body?.path ?? '')
  if (isUnsafePath(path, spec.rangePaths)) {
    throw new ServiceRestError(`Invalid ${spec.label} path`)
  }

  const params = { ...(body?.params ?? {}) }
  const rawBody = params.body
  delete params.body
  const awsAction = spec.aws ? path.slice(1) : ''
  if (spec.aws && !spec.aws.actions.includes(awsAction)) {
    throw new ServiceRestError(`${spec.label} action '${awsAction}' is not on the read-only allow-list`)
  }
  const authCheck = path === SERVICE_AUTH_CHECK_PATH && !!spec.clientCredentials
  const isPost = !!spec.aws || (spec.postRoutes ?? []).some((r) => r.test(path))
  if (!authCheck && !isPost && !spec.getPrefixes.map(withAccount).some((p) => (spec.exactPaths ? path === p : path.startsWith(p)))) {
    throw new ServiceRestError(`${spec.label} path '${path}' is not on the read-only allow-list`)
  }
  if (rawBody !== undefined && !isPost) {
    throw new ServiceRestError(`${spec.label} path '${path}' takes no body (read-only GET)`)
  }

  const entries = Object.entries(params)
  if (entries.length > MAX_PARAMS) throw new ServiceRestError(`Too many ${spec.label} query params`)
  const qs = new URLSearchParams()
  for (const [k, v] of entries) {
    const s = String(v)
    if (s.length > MAX_PARAM_LEN) throw new ServiceRestError(`${spec.label} param '${k}' is too long`)
    qs.set(k, s)
  }
  for (const [k, v] of Object.entries(spec.query?.(apiKey, secret, account) ?? {})) qs.set(k, v)

  let parsedBody: unknown
  if (isPost) {
    const text = typeof rawBody === 'string' ? rawBody : '{}'
    if (text.length > MAX_BODY_LEN) throw new ServiceRestError(`${spec.label} query body is too large`)
    try {
      parsedBody = JSON.parse(text)
    } catch {
      throw new ServiceRestError(`${spec.label} params.body must be a JSON string`)
    }
    if (!parsedBody || typeof parsedBody !== 'object' || (Array.isArray(parsedBody) && !spec.allowArrayBody)) {
      throw new ServiceRestError(`${spec.label} params.body must be a JSON object`)
    }
    spec.checkBody?.(path, parsedBody as Record<string, unknown>)
  }

  const query = qs.toString()
  if (spec.aws) {
    if (query) throw new ServiceRestError(`${spec.label} takes its arguments in params.body, not as query params`)
    const region = new URL(base).hostname.split('.')[1]!
    const signed = { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `${spec.aws.targetPrefix}.${awsAction}` }
    return {
      url: `${base}/`,
      method: 'POST',
      // Only the signed headers are fixed here; UA/Accept ride along unsigned.
      headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json', ...signed },
      body: JSON.stringify(parsedBody),
      userHost: false,
      awsSign: { region, service: spec.aws.service, accessKeyId: apiKey, secretAccessKey: secret, signed }
    }
  }
  let target = `${base}${path}`
  const segment = path.split('/')[1] ?? ''
  if (spec.pathHosts && Object.hasOwn(spec.pathHosts, segment)) {
    target = `${spec.pathHosts[segment]}${path.slice(segment.length + 1) || '/'}`
  }
  return {
    url: `${target}${query ? `?${query}` : ''}`,
    method: isPost ? 'POST' : 'GET',
    headers: { 'User-Agent': 'Nexow/1.0', Accept: 'application/json', ...spec.headers(apiKey, secret, regionKey, account) },
    body: parsedBody,
    userHost: !spec.regions && !spec.accountBase,
    ...(spec.clientCredentials
      ? {
          tokenExchange: {
            url: spec.clientCredentials.tokenUrl
              ? spec.clientCredentials.tokenUrl(msTenant(body?.tenant))
              : `${base}${spec.clientCredentials.tokenPath ?? ''}`,
            clientId: apiKey,
            clientSecret: secret,
            scope: spec.clientCredentials.scope,
            clientAuth: spec.clientCredentials.clientAuth,
            scheme: spec.clientCredentials.scheme,
            ...(spec.clientCredentials.clientAuth === 'revolut' ? revolutGrant(body) : {})
          },
          ...(authCheck ? { authCheck: true } : {})
        }
      : {})
  }
}

/** Client-credentials tokens, keyed by a hash of (token URL, id, secret) so no
 *  raw secret is held as a key; reused until a minute before they expire. */
const tokenCache = new Map<string, { token: string; expires: number }>()
const TOKEN_CACHE_MAX = 200

async function cacheKey(parts: string[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n')))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Exchange a client ID + secret for a Bearer token (RFC 6749 §4.4). */
/** The token request's form body for each client-authentication style. */
async function tokenRequestBody(ex: NonNullable<ResolvedServiceRequest['tokenExchange']>): Promise<string> {
  const form = new URLSearchParams()
  if (ex.clientAuth === 'revolut') {
    let assertion: string
    try {
      const now = Math.floor(Date.now() / 1000)
      assertion = await rs256Jwt({ iss: ex.issuer, sub: ex.clientId, aud: 'https://revolut.com', exp: now + 300 }, ex.clientSecret)
    } catch {
      throw new ServiceRestError('Paste the PEM private key (BEGIN PRIVATE KEY or BEGIN RSA PRIVATE KEY) whose certificate you uploaded to Revolut Business')
    }
    form.set('grant_type', 'refresh_token')
    form.set('refresh_token', ex.refreshToken ?? '')
    form.set('client_id', ex.clientId)
    form.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer')
    form.set('client_assertion', assertion)
    return form.toString()
  }
  form.set('grant_type', 'client_credentials')
  if (ex.scope) form.set('scope', ex.scope)
  if (ex.clientAuth === 'form') {
    form.set('client_id', ex.clientId)
    form.set('client_secret', ex.clientSecret)
  }
  return form.toString()
}

export async function clientCredentialsToken(ex: NonNullable<ResolvedServiceRequest['tokenExchange']>, label: string): Promise<string> {
  const key = await cacheKey([ex.url, ex.clientId, ex.clientSecret, ex.scope ?? '', ex.refreshToken ?? ''])
  const hit = tokenCache.get(key)
  if (hit && hit.expires > Date.now()) return hit.token
  // Built first: a malformed private key is the user's input error, not a refusal.
  const form = await tokenRequestBody(ex)
  let res: { access_token?: string; expires_in?: number }
  try {
    res = await $fetch<{ access_token?: string; expires_in?: number }>(ex.url, {
      method: 'POST',
      headers: {
        ...(ex.clientAuth === 'form' || ex.clientAuth === 'revolut'
          ? {}
          : { Authorization: `Basic ${btoa(`${ex.clientId}:${ex.clientSecret}`)}` }),
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        'User-Agent': 'Nexow/1.0'
      },
      body: form,
      timeout: 15_000
    })
  } catch (err) {
    const status = (err as { statusCode?: number; status?: number }).statusCode ?? (err as { status?: number }).status
    const data = (err as { data?: { error_description?: unknown } }).data
    if (status === 400 || status === 401) {
      const why = typeof data?.error_description === 'string' ? ` — ${data.error_description.slice(0, 200)}` : ''
      throw new ServiceRestError(`${label} rejected the client ID / secret (401)${why}`, 401)
    }
    if (status === 404) throw new ServiceRestError(`${label} has no sign-in endpoint at this URL (404): check the instance URL`, 502)
    throw err
  }
  if (!res?.access_token) throw new ServiceRestError(`${label} returned no access token`, 502)
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.delete(tokenCache.keys().next().value!)
  tokenCache.set(key, { token: res.access_token, expires: Date.now() + Math.max(0, (res.expires_in ?? 300) - 60) * 1000 })
  return res.access_token
}

export async function handleServiceRest(id: string, body: ServiceRestBody): Promise<unknown> {
  const spec = Object.hasOwn(SERVICE_REST, id) ? SERVICE_REST[id] : undefined
  if (!spec) throw createError({ statusCode: 400, statusMessage: 'Unknown service' })
  let req: ResolvedServiceRequest
  try {
    req = resolveServiceRequest(spec, body)
  } catch (err) {
    if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }
  if (req.tokenExchange) {
    try {
      const token = await clientCredentialsToken(req.tokenExchange, spec.label)
      if (req.authCheck) return { ok: true }
      req = { ...req, headers: { ...req.headers, Authorization: `${req.tokenExchange.scheme ?? 'Bearer'} ${token}` } }
    } catch (err) {
      if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
      throw createError(proxyErrorResponse(err, spec.label))
    }
  }
  if (spec.signRequest) {
    try {
      const signed = await spec.signRequest({ method: req.method, url: req.url, apiKey: (body?.apiKey ?? '').trim(), secret: (body?.secret ?? '').trim() })
      req = { ...req, headers: { ...req.headers, ...signed } }
    } catch (err) {
      if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
      throw err
    }
  }
  if (req.awsSign) {
    const { signed, region, service, accessKeyId, secretAccessKey } = req.awsSign
    const auth = await signAwsV4({ method: req.method, url: req.url, headers: signed, body: String(req.body), region, service, accessKeyId, secretAccessKey })
    req = { ...req, headers: { ...req.headers, ...auth } }
  }
  try {
    return await $fetch<unknown>(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body as Record<string, unknown> | string | undefined,
      timeout: 15_000,
      // AWS answers application/x-amz-json-1.1, which ofetch would hand back as a Blob.
      ...(req.awsSign ? { responseType: 'json' as const } : {}),
      redirect: req.userHost ? 'manual' : 'follow',
      // A manual redirect comes back as the 3xx itself (or status 0 where the
      // runtime makes it opaque); either way it is refused, never followed.
      onResponse({ response }) {
        if (req.userHost && (response.status === 0 || (response.status >= 300 && response.status < 400))) {
          throw new ServiceRestError(`${spec.label} answered with a redirect; enter the final https URL of the instance`, 502)
        }
      }
    })
  } catch (err: unknown) {
    if (err instanceof ServiceRestError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    const cause = (err as { cause?: unknown }).cause
    if (cause instanceof ServiceRestError) throw createError({ statusCode: cause.statusCode, statusMessage: cause.message })
    const status = (err as { statusCode?: number; status?: number }).statusCode ?? (err as { status?: number }).status
    // AWS answers a bad access key with 400 UnrecognizedClientException.
    const awsType = String((err as { data?: { __type?: unknown } }).data?.__type ?? '')
    if (spec.aws && /UnrecognizedClient|InvalidSignature|IncompleteSignature|InvalidClientTokenId|ExpiredToken/.test(awsType)) {
      throw createError({ statusCode: 401, statusMessage: credentialRefusal(spec.label, 401, (err as { data?: unknown }).data) })
    }
    if (status === 401 || status === 403) {
      throw createError({ statusCode: status, statusMessage: credentialRefusal(spec.label, status, (err as { data?: unknown }).data) })
    }
    throw createError(proxyErrorResponse(err, spec.label))
  }
}

/** A readable 401/403 (Shopify: errors as a string; Etsy, Wise: error / error_description).
 *  These services put the reason in assorted fields
 *  (Sentry/PostHog `detail`, Datadog `errors[]`, PagerDuty `error.message`,
 *  eToro `errorMessage`, Tradier `fault.faultstring`). */
export function credentialRefusal(label: string, status: number, data: unknown): string {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  const nested = d.error && typeof d.error === 'object' ? (d.error as Record<string, unknown>) : {}
  const meta = nested.metadata && typeof nested.metadata === 'object' ? (nested.metadata as Record<string, unknown>) : {}
  // Datadog: errors: ['Forbidden']; GraphQL (Linear): errors: [{ message }].
  const list = Array.isArray(d.errors)
    ? d.errors
        .map((e) => (typeof e === 'string' ? e : (e as { message?: unknown })?.message))
        .filter((m): m is string => typeof m === 'string' && !!m)
        .join('; ')
    : ''
  const fault = d.fault && typeof d.fault === 'object' ? (d.fault as Record<string, unknown>).faultstring : undefined
  const reason = [d.detail, meta.details, nested.message, d.message, d.Message, d.errorMessage, fault, list, d.errors, d.error_description, d.error].find(
    (v) => typeof v === 'string' && v.trim()
  )
  const base = status === 401 ? `${label} rejected the credentials (401)` : `${label} refused access (403): check the key's scopes`
  // Some answers are HTML fragments (WordPress): keep the text only.
  return reason ? `${base} — ${String(reason).replace(/<[^>]*>/g, '').trim().slice(0, 200)}` : base
}
