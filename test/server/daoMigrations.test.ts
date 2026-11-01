// @vitest-environment node
//
// 0179–0181, the Nexow DAO. A static scan of the promises the migrations make (the
// chain was exercised separately on a scratch database): clients write nothing,
// money RPCs are service-role only, the commitment is immutable, one sponsored vote
// per person per proposal, the fee is capped in the data, and account deletion
// leaves on-chain weight revocable.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(join(process.cwd(), 'supabase', 'migrations', f), 'utf8')
const core = read('0179_dao_core.sql')
const treasury = read('0180_dao_treasury.sql')
const bounties = read('0181_dao_bounties.sql')
const all = core + treasury + bounties

describe('DAO migrations', () => {
  it('grants clients no write on any DAO table', () => {
    expect(all).not.toMatch(/grant (insert|update|delete)[^;]*to (anon|authenticated)/i)
    expect(all).not.toMatch(/grant all[^;]*to (anon|authenticated)/i)
  })

  it('grants the service role every DAO table explicitly (the 0177 lesson)', () => {
    for (const table of ['dao_members', 'dao_proposals', 'dao_votes', 'dao_effects', 'dao_params', 'dao_leases', 'dao_credit_pool', 'dao_credit_pool_ledger', 'dao_bounties']) {
      expect(all).toContain(`alter table public.${table} enable row level security;`)
      expect(all).toContain(`grant select, insert, update, delete on table public.${table} to service_role;`)
    }
  })

  it('keeps every money / param RPC service-role only', () => {
    for (const fn of [
      'dao_set_param(text, jsonb, uuid)',
      'dao_take_lease(text, text, integer)',
      'dao_contribute_credits(uuid, bigint, text)',
      'dao_pool_reserve(uuid, bigint, text)',
      'dao_pool_release(uuid, bigint, text)',
      'dao_pool_payout(uuid, uuid, bigint, text, boolean)'
    ]) {
      expect(all).toContain(`revoke all on function public.${fn} from public, anon, authenticated;`)
      expect(all).toContain(`grant execute on function public.${fn} to service_role;`)
    }
  })

  it('freezes the committed content once a proposal leaves draft, and keeps final states final', () => {
    expect(core).toContain("raise exception 'dao proposal content is immutable once submitted'")
    for (const col of ['title', 'body', 'payload', 'payload_hash', 'description_link', 'proposal_seed', 'onchain_pubkey']) {
      expect(core).toContain(`new.${col} is distinct from old.${col}`)
    }
    expect(core).toContain("old.state in ('defeated', 'vetoed', 'completed', 'cancelled', 'tampered')")
  })

  it('allows one sponsored vote per wallet and per person per proposal', () => {
    expect(core).toContain('constraint dao_votes_wallet_once unique (proposal_id, wallet)')
    expect(core).toContain('constraint dao_votes_voter_once unique (proposal_id, voter_id)')
  })

  it('caps the marketplace DAO fee at 500 bps in the data', () => {
    expect(core).toMatch(/dao_params_fee_cap[\s\S]*between 0 and 500/)
    expect(treasury).toContain('least(v_fee_bps, 500)')
  })

  it('keeps a deleted account’s membership row so its weight can be revoked', () => {
    expect(core).toMatch(/user_id\s+uuid references public\.profiles \(id\) on delete set null/)
    expect(core).not.toMatch(/dao_members[\s\S]{0,200}on delete cascade/)
  })

  it('refuses a partial contribution instead of silently charging less', () => {
    const fn = treasury.slice(treasury.indexOf('create or replace function public.dao_contribute_credits'))
    expect(fn.indexOf("raise exception 'insufficient_credits'")).toBeGreaterThan(-1)
    expect(fn.indexOf("raise exception 'insufficient_credits'")).toBeLessThan(fn.indexOf('perform public.debit_credits'))
  })

  it('rewrites every check list it touches in full', () => {
    expect(core).toContain("'collab_invite',\n      'dao_result', 'dao_bounty', 'dao_alert'")
    expect(treasury).toContain("check (source in ('signup','subscription','purchase','promo','refund','adjust','reward','dao'))")
    expect(treasury).toContain("'phone', 'vm', 'nexow', 'dao'))")
    expect(treasury).toContain("check (kind in ('seller', 'royalty', 'dao'))")
  })

  it('adds the DAO leg as a surcharge — the seller leg is still the price remainder', () => {
    expect(treasury).toContain("(v_cents - v_spent)::bigint / 100.0, 0, 0")
    expect(treasury).toContain("v_order.id, 'dao', null, 'Nexow DAO', v_treasury, v_fee")
  })

  it('writes notifications from triggers only', () => {
    expect(core).toContain('create trigger dao_proposals_notify')
    expect(bounties).toContain('create trigger dao_bounties_notify')
  })
})
