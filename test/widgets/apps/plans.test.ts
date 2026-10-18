// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { AI_DEPLOYMENT_QUOTAS, DEPLOYMENT_QUOTAS, WIDGET_APP_LIMITS, clampScheduleMs, widgetAppLimits } from '~/widgets/apps/plans'

describe('widget app plans', () => {
  it('are ordered: a higher rung never gets less', () => {
    const tiers = ['free', 'supporter', 'sponsor'] as const
    for (let i = 1; i < tiers.length; i++) {
      const lo = tiers[i - 1]!
      const hi = tiers[i]!
      expect(DEPLOYMENT_QUOTAS[hi]).toBeGreaterThanOrEqual(DEPLOYMENT_QUOTAS[lo])
      expect(AI_DEPLOYMENT_QUOTAS[hi]).toBeGreaterThanOrEqual(AI_DEPLOYMENT_QUOTAS[lo])
      for (const k of ['cpuMs', 'subRequests', 'rows', 'jobsPerDay', 'aiRunsPerDay'] as const) {
        expect(WIDGET_APP_LIMITS[hi][k], k).toBeGreaterThanOrEqual(WIDGET_APP_LIMITS[lo][k])
      }
      expect(WIDGET_APP_LIMITS[hi].minScheduleMs).toBeLessThanOrEqual(WIDGET_APP_LIMITS[lo].minScheduleMs)
    }
  })

  it('keeps the bot counts plans.ts advertised so converted fleets fit', () => {
    expect(DEPLOYMENT_QUOTAS.free).toBe(10)
    expect(AI_DEPLOYMENT_QUOTAS.free).toBe(3)
  })

  it('clamps a schedule to the plan floor and resolves unknown tiers to free', () => {
    expect(clampScheduleMs(60_000, 'free')).toBe(15 * 60_000)
    expect(clampScheduleMs(60_000, 'sponsor')).toBe(60_000)
    expect(widgetAppLimits('nope' as never)).toEqual(WIDGET_APP_LIMITS.free)
  })
})
