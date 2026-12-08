// Compact JWT signing with WebCrypto (no dependency), for the services that
// authenticate with a client-signed token instead of a static key:
//   - Bloomberg Data License (HS256 per request, keyed by the hex client secret);
//   - Revolut Business (RS256 client assertion, keyed by the app's private key).

const enc = new TextEncoder()

export function base64url(bytes: Uint8Array | string): string {
  const b = typeof bytes === 'string' ? enc.encode(bytes) : bytes
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function signingInput(header: Record<string, unknown>, payload: Record<string, unknown>): string {
  return `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
}

/** Hex → bytes; throws on anything that is not an even-length hex string. */
export function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const h = hex.trim()
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(h)) throw new Error('not a hex string')
  const out = new Uint8Array(new ArrayBuffer(h.length / 2))
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16)
  return out
}

export async function hs256Jwt(payload: Record<string, unknown>, key: Uint8Array<ArrayBuffer>): Promise<string> {
  const input = signingInput({ alg: 'HS256', typ: 'JWT' }, payload)
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(input)))
  return `${input}.${base64url(sig)}`
}

// --- PEM → PKCS#8 -------------------------------------------------------------

function derLength(n: number): number[] {
  if (n < 0x80) return [n]
  const bytes: number[] = []
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff)
  return [0x80 | bytes.length, ...bytes]
}
const der = (tag: number, body: number[]) => [tag, ...derLength(body.length), ...body]

/** rsaEncryption AlgorithmIdentifier: SEQUENCE { OID 1.2.840.113549.1.1.1, NULL }. */
const RSA_ALG_ID = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]

/** A PKCS#1 RSAPrivateKey wrapped as the PKCS#8 PrivateKeyInfo WebCrypto imports. */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  const body = [0x02, 0x01, 0x00, ...RSA_ALG_ID, ...der(0x04, [...pkcs1])]
  return new Uint8Array(der(0x30, body))
}

/** An RSA private key in PEM — "BEGIN PRIVATE KEY" (PKCS#8, OpenSSL 3's default)
 *  or "BEGIN RSA PRIVATE KEY" (PKCS#1, older `openssl genrsa`) — as PKCS#8 DER. */
export function rsaPemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const m = pem.match(/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/)
  if (!m) throw new Error('not a PEM RSA private key')
  const raw = atob(m[2]!.replace(/[^A-Za-z0-9+/=]/g, ''))
  const bytes = new Uint8Array(new ArrayBuffer(raw.length))
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return m[1] ? pkcs1ToPkcs8(bytes) : bytes
}

export async function rs256Jwt(payload: Record<string, unknown>, pem: string): Promise<string> {
  const input = signingInput({ alg: 'RS256', typ: 'JWT' }, payload)
  const k = await crypto.subtle.importKey('pkcs8', rsaPemToPkcs8(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', k, enc.encode(input)))
  return `${input}.${base64url(sig)}`
}
