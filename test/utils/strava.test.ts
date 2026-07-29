// @vitest-environment node
//
// Pure-logic tests for the Strava connector: the activities → SocialPost mapper,
// the start-date parser, and the stat-line formatter. No network — the proxy
// round-trip (refresh-token exchange included) is covered in
// test/server/strava.post.test.ts.

import { describe, it, expect } from 'vitest'
import { formatStravaStats, mapStrava, stravaAuthorizeUrl, stravaStartToEpoch } from '~/connections/providers/strava'

const activities = [
  {
    id: 987654321,
    name: 'Morning Run',
    sport_type: 'Run',
    distance: 10520.3,
    moving_time: 3151,
    total_elevation_gain: 320.4,
    start_date: '2026-07-12T06:31:02Z',
    kudos_count: 14,
    comment_count: 2
  },
  {
    id: 987654322,
    name: 'Evening Ride',
    sport_type: 'GravelRide',
    distance: 42000,
    moving_time: 5400,
    total_elevation_gain: 0,
    start_date: '2026-07-11T17:00:00Z',
    kudos_count: 0,
    comment_count: 0
  },
  // A bare workout: no distance/elevation, legacy `type` only, no counts.
  { id: 987654323, name: 'Yoga', type: 'Workout', moving_time: 1800, start_date: '2026-07-10T07:00:00Z' }
]

describe('stravaStartToEpoch', () => {
  it('parses an ISO-8601 UTC start date to unix seconds', () => {
    expect(stravaStartToEpoch('2026-07-12T06:31:02Z')).toBe(1783837862)
  })

  it('returns 0 for absent or unparseable input', () => {
    expect(stravaStartToEpoch(undefined)).toBe(0)
    expect(stravaStartToEpoch('')).toBe(0)
    expect(stravaStartToEpoch('not-a-date')).toBe(0)
  })
})

describe('formatStravaStats', () => {
  it('joins distance, moving time, and elevation', () => {
    expect(formatStravaStats(activities[0]!)).toBe('10.5 km · 52m 31s · ↑ 320 m')
  })

  it('uses hours for long efforts and drops zero parts', () => {
    expect(formatStravaStats(activities[1]!)).toBe('42.0 km · 1h 30m')
  })

  it('is empty when the activity has no numeric stats', () => {
    expect(formatStravaStats({ id: 1, name: 'Rest day' })).toBe('')
  })
})

describe('stravaAuthorizeUrl', () => {
  it('builds the consent URL with the activity scope, redirect, and state', () => {
    const url = new URL(stravaAuthorizeUrl('12345', 'http://localhost:3000/oauth/strava', 'st4te'))
    expect(url.origin + url.pathname).toBe('https://www.strava.com/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe('12345')
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/oauth/strava')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe('read,activity:read_all')
    expect(url.searchParams.get('state')).toBe('st4te')
  })
})

describe('mapStrava', () => {
  it('maps activities to SocialPosts', () => {
    const posts = mapStrava(activities)
    expect(posts).toHaveLength(3)
    expect(posts[0]).toEqual({
      id: '987654321',
      provider: 'strava',
      channel: 'Run',
      text: 'Morning Run — 10.5 km · 52m 31s · ↑ 320 m',
      createdAt: 1783837862,
      url: 'https://www.strava.com/activities/987654321',
      metrics: { likes: 14, replies: 2 },
      stats: { distance: 10520.3, movingTime: 3151, elevationGain: 320.4 }
    })
  })

  it('exposes machine-readable stats so widgets can filter numerically', () => {
    const posts = mapStrava(activities)
    const overTenKm = posts.filter((p) => (p.stats?.distance ?? 0) > 10_000)
    expect(overTenKm.map((p) => p.id)).toEqual(['987654321', '987654322'])
    expect(posts[2]?.stats).toEqual({ movingTime: 1800 })
  })

  it('falls back to the legacy type and omits metrics when counts are absent', () => {
    const [, , yoga] = mapStrava(activities)
    expect(yoga?.channel).toBe('Workout')
    expect(yoga?.text).toBe('Yoga — 30m 0s')
    expect(yoga?.metrics).toBeUndefined()
  })

  it('filters locally by name or sport with query', () => {
    expect(mapStrava(activities, { query: 'ride' }).map((p) => p.id)).toEqual(['987654322'])
    expect(mapStrava(activities, { query: 'YOGA' }).map((p) => p.id)).toEqual(['987654323'])
    expect(mapStrava(activities, { query: 'swim' })).toEqual([])
  })

  it('honours the limit and clamps it', () => {
    expect(mapStrava(activities, { limit: 1 })).toHaveLength(1)
    expect(mapStrava(activities, { limit: 0 })).toHaveLength(1)
  })

  it('tolerates an empty / nullish / id-less response', () => {
    expect(mapStrava(null)).toEqual([])
    expect(mapStrava(undefined)).toEqual([])
    expect(mapStrava([{ name: 'no id' }])).toEqual([])
  })
})
