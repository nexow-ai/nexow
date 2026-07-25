// @vitest-environment node
//
// AES-GCM round-trip for the broker-credential vault. Sets the env key before the
// util reads it (getKey is lazy), so no Nitro context is needed.

import { describe, it, expect, beforeAll } from 'vitest'
import type { H3Event } from 'h3'

beforeAll(() => {
  process.env.NUXT_SECRETS_KEY = 'test-secret-material-please-change'
})

const load = async () => await import('~~/server/utils/secretBox')

function cfEvent(secret: string): H3Event {
  return { context: { cloudflare: { env: { NUXT_SECRETS_KEY: secret } } } } as H3Event
}

describe('secretBox', () => {
  it('reports configured when the key is set', async () => {
    const { cloudSecretsConfigured } = await load()
    expect(cloudSecretsConfigured()).toBe(true)
  })

  it('reads NUXT_SECRETS_KEY from the Cloudflare env binding', async () => {
    const prev = process.env.NUXT_SECRETS_KEY
    process.env.NUXT_SECRETS_KEY = ''
    const { cloudSecretsConfigured } = await load()
    expect(cloudSecretsConfigured(cfEvent('worker-bound-secret'))).toBe(true)
    process.env.NUXT_SECRETS_KEY = prev
  })

  it('round-trips a credential blob', async () => {
    const { encryptSecret, decryptSecret } = await load()
    const plaintext = JSON.stringify({ apiKey: 'oanda-token-abc', environment: 'practice' })
    const { ciphertext, iv } = await encryptSecret(plaintext)
    expect(ciphertext).not.toContain('oanda-token-abc')
    expect(await decryptSecret(ciphertext, iv)).toBe(plaintext)
  })

  it('uses a fresh IV per encryption (same plaintext → different ciphertext)', async () => {
    const { encryptSecret } = await load()
    const a = await encryptSecret('same')
    const b = await encryptSecret('same')
    expect(a.iv).not.toBe(b.iv)
    expect(a.ciphertext).not.toBe(b.ciphertext)
  })

  it('fails to decrypt tampered ciphertext (GCM auth tag)', async () => {
    const { encryptSecret, decryptSecret } = await load()
    const { ciphertext, iv } = await encryptSecret('secret')
    const tampered = ciphertext.slice(0, -4) + (ciphertext.endsWith('AAAA') ? 'BBBB' : 'AAAA')
    await expect(decryptSecret(tampered, iv)).rejects.toThrow()
  })
})
