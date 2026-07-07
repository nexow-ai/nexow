// @vitest-environment node
//
// AES-GCM round-trip for the broker-credential vault. Sets the env key before the
// util reads it (getKey is lazy), so no Nitro context is needed.

import { describe, it, expect, beforeAll } from 'vitest'

beforeAll(() => {
  process.env.NEXOW_SECRETS_KEY = 'test-secret-material-please-change'
})

const load = async () => await import('~~/server/utils/secretBox')

describe('secretBox', () => {
  it('reports configured when the key is set', async () => {
    const { cloudSecretsConfigured } = await load()
    expect(cloudSecretsConfigured()).toBe(true)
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
