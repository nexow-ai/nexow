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
  return { context: { cloudflare: { env: { NUXT_SECRETS_KEY: secret } } } } as unknown as H3Event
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

// A GCM auth-tag failure cannot tell "corrupt row" from "sealed by a deployment
// holding different key material" — and the second is a configuration bug that
// otherwise surfaces, several layers downstream, as a venue rejecting an API call.
// The fingerprint exists to make those two cases distinguishable at a glance.
describe('keyFingerprint', () => {
  it('is short, hex, and stable for the same key material', async () => {
    const { keyFingerprint } = await load()
    const a = await keyFingerprint()
    expect(a).toMatch(/^[0-9a-f]{8}$/)
    expect(await keyFingerprint()).toBe(a)
  })

  it('differs for different key material — the whole point', async () => {
    const { keyFingerprint } = await load()
    const a = await keyFingerprint(cfEvent('deployment-a-key'))
    const b = await keyFingerprint(cfEvent('deployment-b-key'))
    expect(a).not.toBe(b)
    // Caching must key off the material, not just "already computed once".
    expect(await keyFingerprint(cfEvent('deployment-a-key'))).toBe(a)
  })

  it('discloses nothing about the key itself', async () => {
    const { keyFingerprint } = await load()
    const material = 'super-secret-vault-material'
    const fp = await keyFingerprint(cfEvent(material))
    expect(material).not.toContain(fp)
    expect(fp).not.toContain(material)
    // Not the raw SHA-256 of the material either: it is domain-separated and
    // double-hashed, so a precomputed table of key hashes doesn't invert it.
    const raw = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material))
    const rawHex = [...new Uint8Array(raw)].map((b) => b.toString(16).padStart(2, '0')).join('')
    expect(rawHex.startsWith(fp)).toBe(false)
  })

  it('is empty when no key is configured', async () => {
    const prev = process.env.NUXT_SECRETS_KEY
    process.env.NUXT_SECRETS_KEY = ''
    const { keyFingerprint } = await load()
    expect(await keyFingerprint()).toBe('')
    process.env.NUXT_SECRETS_KEY = prev
  })
})
