// Authenticated encryption for broker credentials stored server-side (Tier-2
// "cloud brokers"). This is the one place the local-first invariant bends: to run
// a bot tab-less, the executor needs the user's broker token, so we persist
// it — but only as AES-GCM ciphertext, with the key held in an env secret
// (NUXT_SECRETS_KEY), never in the database. A DB breach yields only ciphertext.
//
// WebCrypto (crypto.subtle) is available on both Cloudflare Workers and Node 18+.
// The 256-bit key is SHA-256(secret material) so the operator can supply any strong
// random string. Never log plaintext or the key.

const ALGO = 'AES-GCM'
const IV_BYTES = 12

let cachedKey: CryptoKey | null = null
let cachedFrom: string | null = null

/** The configured secret material. Prefer runtimeConfig (the reliable source on
 *  Workers); fall back to process.env for dev/tests where useRuntimeConfig isn't
 *  present. */
function secretMaterial(): string {
  let fromConfig = ''
  try {
    fromConfig = ((useRuntimeConfig() as unknown as { secretsKey?: string }).secretsKey) || ''
  } catch {
    // useRuntimeConfig is unavailable outside a Nitro/Nuxt context (e.g. node tests)
  }
  return fromConfig || process.env.NEXOW_SECRETS_KEY || ''
}

/** Whether cloud credential storage is available (the env key is set). Routes gate
 *  on this and fail closed (503) when it isn't configured. */
export function cloudSecretsConfigured(): boolean {
  return secretMaterial().length > 0
}

async function getKey(): Promise<CryptoKey> {
  const material = secretMaterial()
  if (!material) throw new Error('Cloud credentials are not configured (set NUXT_SECRETS_KEY)')
  if (cachedKey && cachedFrom === material) return cachedKey
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material))
  cachedKey = await crypto.subtle.importKey('raw', digest, ALGO, false, ['encrypt', 'decrypt'])
  cachedFrom = material
  return cachedKey
}

function toB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Encrypt a plaintext string. Returns base64 ciphertext + a fresh random IV. */
export async function encryptSecret(plaintext: string): Promise<{ ciphertext: string; iv: string }> {
  const key = await getKey()
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const data = new TextEncoder().encode(plaintext)
  const buf = await crypto.subtle.encrypt({ name: ALGO, iv: iv as BufferSource }, key, data as BufferSource)
  return { ciphertext: toB64(new Uint8Array(buf)), iv: toB64(iv) }
}

/** Decrypt what encryptSecret produced. Throws if the ciphertext/IV/key don't
 *  match (GCM auth tag failure) — callers treat that as an unusable credential. */
export async function decryptSecret(ciphertext: string, iv: string): Promise<string> {
  const key = await getKey()
  const buf = await crypto.subtle.decrypt(
    { name: ALGO, iv: fromB64(iv) as BufferSource },
    key,
    fromB64(ciphertext) as BufferSource
  )
  return new TextDecoder().decode(buf)
}
