// @vitest-environment node
//
// Solana's public RPCs answer every request from a Cloudflare Worker (it carries a
// CF-Worker header) with 403 "Your IP or provider is blocked from this endpoint". The
// error has to say so: a bare "Solana RPC 403" sent us looking at IP allow-lists.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { isPublicSolanaRpc, solanaRpc } from '../../server/utils/solana'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const SETTINGS = { cluster: 'devnet' as const, rpcUrl: 'https://api.devnet.solana.com', usdcMint: 'x' }

function respond(status: number, body: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })))
}

describe('solanaRpc', () => {
  it('names the cause when the endpoint blocks this server', async () => {
    respond(403, '{"jsonrpc":"2.0","error":{"code": 403,"message":"Your IP or provider is blocked from this endpoint"}, "id": 1 }')
    await expect(solanaRpc(SETTINGS, 'getBalance', [])).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: expect.stringMatching(/blocks this server.*Cloudflare Workers.*NEXOW_SOLANA_RPC_URL/)
    })
  })

  it('keeps the plain status for other failures', async () => {
    respond(403, 'forbidden')
    await expect(solanaRpc(SETTINGS, 'getBalance', [])).rejects.toMatchObject({ statusMessage: 'Solana RPC 403' })
    respond(503, 'unavailable')
    await expect(solanaRpc(SETTINGS, 'getBalance', [])).rejects.toMatchObject({ statusMessage: 'Solana RPC 503' })
  })
})

describe('isPublicSolanaRpc', () => {
  it('matches only Solana’s own public endpoints', () => {
    expect(isPublicSolanaRpc('https://api.mainnet-beta.solana.com')).toBe(true)
    expect(isPublicSolanaRpc('https://api.devnet.solana.com/')).toBe(true)
    expect(isPublicSolanaRpc('https://mainnet.helius-rpc.com/?api-key=x')).toBe(false)
    expect(isPublicSolanaRpc('https://solana-mainnet.g.alchemy.com/v2/x')).toBe(false)
    expect(isPublicSolanaRpc('not a url')).toBe(false)
  })
})
