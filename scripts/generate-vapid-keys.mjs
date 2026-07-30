// Mint a VAPID keypair for Web Push.
//
//   bun run push:keys
//
// Prints the two values server/utils/webPush.ts reads. Set them as env vars
// (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) locally, or as Workers secrets in
// production:
//
//   wrangler secret put VAPID_PUBLIC_KEY
//   wrangler secret put VAPID_PRIVATE_KEY
//
// ROTATION IS DESTRUCTIVE. The public key is what browsers subscribe WITH
// (applicationServerKey), and a push service refuses a message signed by a
// different key than the subscription was created with. Changing the pair
// invalidates every stored subscription — every device has to re-subscribe. Do
// it once, keep it.
//
// No dependencies: the same WebCrypto primitives the runtime uses.

import { webcrypto } from 'node:crypto'

const b64url = (bytes) =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])

// The public key travels as the raw uncompressed point (0x04 || x || y); the
// private key as the bare 32-byte scalar `d`, which is what every web-push
// implementation means by "VAPID private key".
const publicKey = b64url(new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey)))
const jwk = await webcrypto.subtle.exportKey('jwk', pair.privateKey)

console.log('')
console.log('VAPID_PUBLIC_KEY=%s', publicKey)
console.log('VAPID_PRIVATE_KEY=%s', jwk.d)
console.log('VAPID_SUBJECT=mailto:support@nexow.ai')
console.log('')
console.log('Public key is safe to expose (it is served by /api/push/key).')
console.log('Private key is a secret — never commit it, never ship it to the browser.')
