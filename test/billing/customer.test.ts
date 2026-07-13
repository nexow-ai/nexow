// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { ensureCustomer, isMissingResource, resolveCustomer } from '~~/server/utils/billing/customer'

/** A Stripe `resource_missing` 400 — what the API returns for an id from another
 *  account/mode, or one wiped by a test-data reset. */
function missingCustomer(id: string) {
  return Object.assign(new Error(`No such customer: '${id}'`), {
    type: 'StripeInvalidRequestError',
    code: 'resource_missing',
    statusCode: 400,
    param: 'customer'
  })
}

/** Minimal credit_accounts stub: one row, tracking what the handler writes back. */
function fakeDb(stored: string | null) {
  const row = { stripe_customer_id: stored }
  const update = vi.fn((patch: { stripe_customer_id: string | null }) => {
    row.stripe_customer_id = patch.stripe_customer_id
    return { eq: () => Promise.resolve({ error: null }) }
  })
  const db = {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: row }) }) }),
      update
    })
  }
  return { db: db as unknown as SupabaseClient<Database>, row, update }
}

const USER = 'user-1'

describe('isMissingResource', () => {
  it('recognizes only Stripe resource_missing errors', () => {
    expect(isMissingResource(missingCustomer('cus_gone'))).toBe(true)
    expect(isMissingResource(new Error('network down'))).toBe(false)
    expect(isMissingResource(null)).toBe(false)
  })
})

describe('resolveCustomer', () => {
  let retrieve: ReturnType<typeof vi.fn>
  let stripe: Stripe

  beforeEach(() => {
    retrieve = vi.fn()
    stripe = { customers: { retrieve } } as unknown as Stripe
  })

  it('returns null (and skips Stripe) when no customer is stored', async () => {
    const { db } = fakeDb(null)
    await expect(resolveCustomer(stripe, db, USER)).resolves.toBeNull()
    expect(retrieve).not.toHaveBeenCalled()
  })

  it('returns a live customer unchanged', async () => {
    const { db, update } = fakeDb('cus_live')
    retrieve.mockResolvedValue({ id: 'cus_live' })
    await expect(resolveCustomer(stripe, db, USER)).resolves.toBe('cus_live')
    expect(update).not.toHaveBeenCalled()
  })

  it('clears a stale id instead of throwing — the bug that 500ed every billing call', async () => {
    const { db, row } = fakeDb('cus_gone')
    retrieve.mockRejectedValue(missingCustomer('cus_gone'))
    await expect(resolveCustomer(stripe, db, USER)).resolves.toBeNull()
    expect(row.stripe_customer_id).toBeNull()
  })

  it('treats a deleted customer as absent', async () => {
    const { db, row } = fakeDb('cus_deleted')
    retrieve.mockResolvedValue({ id: 'cus_deleted', deleted: true })
    await expect(resolveCustomer(stripe, db, USER)).resolves.toBeNull()
    expect(row.stripe_customer_id).toBeNull()
  })

  it('rethrows non-resource_missing failures — an API outage must not wipe the pointer', async () => {
    const { db, row } = fakeDb('cus_live')
    retrieve.mockRejectedValue(Object.assign(new Error('rate limited'), { code: 'rate_limit' }))
    await expect(resolveCustomer(stripe, db, USER)).rejects.toThrow('rate limited')
    expect(row.stripe_customer_id).toBe('cus_live')
  })
})

describe('ensureCustomer', () => {
  it('mints and persists a customer when the stored one is stale', async () => {
    const { db, row } = fakeDb('cus_gone')
    const create = vi.fn().mockResolvedValue({ id: 'cus_new' })
    const stripe = {
      customers: { retrieve: vi.fn().mockRejectedValue(missingCustomer('cus_gone')), create }
    } as unknown as Stripe

    await expect(ensureCustomer(stripe, db, USER, 'a@b.c')).resolves.toBe('cus_new')
    expect(create).toHaveBeenCalledWith({ email: 'a@b.c', metadata: { user_id: USER } })
    expect(row.stripe_customer_id).toBe('cus_new')
  })

  it('reuses a live customer without creating a second one', async () => {
    const { db } = fakeDb('cus_live')
    const create = vi.fn()
    const stripe = {
      customers: { retrieve: vi.fn().mockResolvedValue({ id: 'cus_live' }), create }
    } as unknown as Stripe

    await expect(ensureCustomer(stripe, db, USER, 'a@b.c')).resolves.toBe('cus_live')
    expect(create).not.toHaveBeenCalled()
  })
})
