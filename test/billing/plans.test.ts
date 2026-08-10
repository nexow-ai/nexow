// Signup bonus must stay large enough for a real first widget build, and in
// lockstep with grant_signup_credits in the credits migrations.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { SIGNUP_BONUS_CREDITS, creditsLabel } from '~/billing/plans'
import { minReserve, reserveBreakdown } from '~/codegen/credits'
import { CODEGEN_MAX_TOKENS } from '~/codegen/config'

describe('SIGNUP_BONUS_CREDITS', () => {
  it('is 100_000 — the amount pitched on the auth wall', () => {
    expect(SIGNUP_BONUS_CREDITS).toBe(100_000)
    expect(creditsLabel(SIGNUP_BONUS_CREDITS)).toBe('100K')
  })

  it('covers a typical Sonnet soft-reserve so the first build is not refused', () => {
    // A mid-size widget turn (system + docs + prompt ≈ 30k tokens of input).
    const r = reserveBreakdown({
      model: 'claude-sonnet-4-6',
      maxTokens: CODEGEN_MAX_TOKENS,
      inputCap: 30_000,
      rounds: 4
    })
    // Soft reserve grants least(estimate, balance). With the bonus balance the
    // hold must clear minReserve and leave room for a usable answer.
    expect(SIGNUP_BONUS_CREDITS).toBeGreaterThanOrEqual(r.total)
    expect(SIGNUP_BONUS_CREDITS).toBeGreaterThan(minReserve('claude-sonnet-4-6', 30_000))
  })

  it('matches the amount grant_signup_credits writes in SQL', () => {
    const sql = readFileSync(
      resolve(__dirname, '../../supabase/migrations/0142_signup_bonus_100k.sql'),
      'utf8'
    )
    expect(sql).toMatch(/grant_credits\(new\.id,\s*100000/)
    // And the bump tops up anyone who only got the old 10k grant.
    expect(sql).toMatch(/90000/)
    expect(sql).toMatch(/signup_bonus_100k/)
  })
})
