// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { applyRouteHolds, jobsNeedApproval, openHeldRoutes, type HeldManifest } from '../../../server/utils/widgetApps/holds'
import type { AppManifest } from '~/widgets/apps/manifest'

const manifest = (over: Partial<AppManifest> = {}): AppManifest => ({
  version: 1,
  slug: 'desk',
  name: 'Desk',
  api: { quotes: { method: 'GET', auth: 'public' }, order: { method: 'POST', auth: 'member' }, admin: { method: 'POST', auth: 'owner' } },
  ...over
} as AppManifest)
const withAccount = manifest({ permissions: { connections: ['conn-1'] } })

describe('jobsNeedApproval', () => {
  it('asks only for scheduled jobs in an app that can spend on AI', () => {
    const jobs = { poll: { schedule: '5m' } }
    expect(jobsNeedApproval(manifest({ jobs, permissions: { ai: { maxRounds: 2 } } } as never))).toBe(true)
    expect(jobsNeedApproval(manifest({ jobs }))).toBe(false)
    expect(jobsNeedApproval(manifest({ permissions: { ai: { maxRounds: 2 } } } as never))).toBe(false)
  })

  it('a SCHEDULED declared agent spends credits unattended too; an on-request one does not', () => {
    const ai = { ai: { maxRounds: 2 } }
    expect(jobsNeedApproval(manifest({ permissions: ai, agents: { a: { instructions: 'x', schedule: '1h' } } } as never))).toBe(true)
    expect(jobsNeedApproval(manifest({ permissions: ai, agents: { a: { instructions: 'x' } } } as never))).toBe(false)
  })
})

describe('applyRouteHolds', () => {
  it('EXPLOIT: an unattended deploy must not open a route over the owner\'s accounts', () => {
    const out = applyRouteHolds(withAccount, null)
    expect(out.api!.quotes!.auth).toBe('owner')
    expect(out.api!.order!.auth).toBe('owner')
    expect(out.heldRoutes).toEqual({ quotes: 'public', order: 'member' })
  })

  it('leaves an app that holds nothing of the owner\'s alone', () => {
    expect(applyRouteHolds(manifest(), null)).toEqual(manifest())
    const keyless = manifest({ permissions: { connections: ['binance'] } })
    expect(applyRouteHolds(keyless, null)).toEqual(keyless)
  })

  it('does not close again what the owner approved', () => {
    const approved = openHeldRoutes(applyRouteHolds(withAccount, null))
    const next = applyRouteHolds(withAccount, approved)
    expect(next.api!.quotes!.auth).toBe('public')
    expect(next.heldRoutes).toBeUndefined()
  })

  it('EXPLOIT: a route still held stays held on the next build', () => {
    const held = applyRouteHolds(withAccount, null)
    expect(applyRouteHolds(withAccount, held).api!.quotes!.auth).toBe('owner')
  })

  it('EXPLOIT: approval of one tier does not carry to a wider one', () => {
    const approved = openHeldRoutes(applyRouteHolds(manifest({ permissions: { connections: ['c'] }, api: { quotes: { method: 'GET', auth: 'user' } } } as never), null))
    const wider = applyRouteHolds(manifest({ permissions: { connections: ['c'] }, api: { quotes: { method: 'GET', auth: 'public' } } } as never), approved)
    expect(wider.api!.quotes!.auth).toBe('owner')
  })

  it('asks about a route added after the approval', () => {
    const approved = openHeldRoutes(applyRouteHolds(withAccount, null))
    const added = { ...withAccount, api: { ...withAccount.api, extra: { method: 'GET', auth: 'public' } } } as AppManifest
    const next = applyRouteHolds(added, approved)
    expect(next.api!.extra!.auth).toBe('owner')
    expect(next.api!.quotes!.auth).toBe('public')
  })
})

describe('openHeldRoutes', () => {
  it('gives every held route the tier it asked for, and forgets the hold', () => {
    const out = openHeldRoutes(applyRouteHolds(withAccount, null) as HeldManifest) as HeldManifest
    expect(out.api!.quotes!.auth).toBe('public')
    expect(out.api!.order!.auth).toBe('member')
    expect(out.heldRoutes).toBeUndefined()
  })
})
