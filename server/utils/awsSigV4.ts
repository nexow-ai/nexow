// AWS Signature Version 4 for the JSON-protocol AWS APIs the services proxy
// reaches with the user's own IAM keys (the Redshift Data API). WebCrypto
// only, so it runs on the Cloudflare Workers bundle as well as on Node. The
// canonical form follows the AWS SigV4 spec; the unit test pins it to the
// official aws-sig-v4-test-suite vectors.

export interface AwsSignInput {
  method: string
  url: string
  /** Headers to send and sign (host and x-amz-date are added here). */
  headers: Record<string, string>
  /** The exact body bytes that will be sent ('' for none). */
  body: string
  region: string
  service: string
  accessKeyId: string
  secretAccessKey: string
  /** Signing time; defaults to now. */
  date?: Date
}

const enc = new TextEncoder()

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)))
}

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, text: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', k, enc.encode(text))
}

/** RFC 3986 encoding as SigV4 wants it (unreserved characters kept). */
function uriEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

/** The headers to send: the input headers plus host, x-amz-date and the
 *  Authorization signature over all of them. */
export async function signAwsV4(input: AwsSignInput): Promise<Record<string, string>> {
  const url = new URL(input.url)
  const date = input.date ?? new Date()
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const dateStamp = amzDate.slice(0, 8)

  const all: Record<string, string> = { ...input.headers, host: url.host, 'x-amz-date': amzDate }
  const canonical = Object.entries(all)
    .map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const signedHeaders = canonical.map(([k]) => k).join(';')

  const query = [...url.searchParams.entries()]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')

  const canonicalRequest = [
    input.method.toUpperCase(),
    url.pathname || '/',
    query,
    canonical.map(([k, v]) => `${k}:${v}\n`).join(''),
    signedHeaders,
    await sha256Hex(input.body)
  ].join('\n')

  const scope = `${dateStamp}/${input.region}/${input.service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n')

  let key = await hmac(enc.encode(`AWS4${input.secretAccessKey}`), dateStamp)
  key = await hmac(key, input.region)
  key = await hmac(key, input.service)
  key = await hmac(key, 'aws4_request')
  const signature = hex(await hmac(key, stringToSign))

  const out: Record<string, string> = { ...input.headers, 'x-amz-date': amzDate }
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return out
}
