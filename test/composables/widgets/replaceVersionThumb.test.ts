// A Retake while publishing replaces the version's uploaded picture.
//
// The first upload of a version's picture never overwrites (every reload re-captures the same
// version), so before this a Retake changed the listing's picture while the version kept the
// rejected shot in the rail and the repo tree. Pinned here: the replacement overwrites in place,
// promises browsers an hour rather than a year, refreshes this browser's own cached copy, and
// follows the first upload's rules (cloud storage, the author's own version, the version the
// widget still runs).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { ref } from 'vue'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { commitIdOf, deriveCommitId } from '~/widgets/commitId'

const ME = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'
const SHOT = 'data:image/jpeg;base64,/9j/'

const state = vi.hoisted(() => ({
  cloud: true,
  records: new Map<string, unknown>(),
  uploads: [] as Array<{ path: string; opts: Record<string, unknown> }>,
  uploadError: null as unknown
}))

vi.mock('~/sync/mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/sync/mode')>()),
  isCloudMode: () => state.cloud
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getWidgetRecord: vi.fn(async (id: string) => state.records.get(id))
}))

const bucket = {
  upload: vi.fn(async (path: string, _blob: Blob, opts: Record<string, unknown>) => {
    state.uploads.push({ path, opts })
    return { error: state.uploadError }
  }),
  getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.example/profile-posts/${path}` } })
}
// A signed-in user wakes the app's realtime plugins (devices, presence); they get a channel
// that goes nowhere.
function deadChannel() {
  const ch: Record<string, unknown> = { on: () => ch, subscribe: () => ch, unsubscribe: async () => 'ok', send: async () => 'ok' }
  return ch
}
const client = {
  storage: { from: vi.fn(() => bucket) },
  channel: vi.fn(deadChannel),
  removeChannel: vi.fn(async () => 'ok')
}
mockNuxtImport('useSupabaseClient', () => () => client)
const user = ref<{ sub: string } | null>({ sub: ME })
mockNuxtImport('useSupabaseUser', () => () => user)

const fetchCalls: Array<{ url: string; init?: RequestInit }> = []

const version = { id: 'v1', code: 'export function render() {}', createdAt: 1_700_000_000_000 }
const commit = { commitId: commitIdOf(version) }

beforeEach(() => {
  state.cloud = true
  state.records.clear()
  state.uploads = []
  state.uploadError = null
  user.value = { sub: ME }
  fetchCalls.length = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    fetchCalls.push({ url: String(input), init })
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { 'content-type': 'image/jpeg' } })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('replaceVersionThumb', () => {
  it("overwrites the version's picture, cached for an hour, and refreshes this browser's copy", async () => {
    const { replaceVersionThumb } = useWidgetThumbnails()
    expect(await replaceVersionThumb(SHOT, commit)).toBe(true)

    const path = `${ME}/widget-thumbs/${commit.commitId}.jpg`
    expect(state.uploads).toEqual([
      { path, opts: { contentType: 'image/jpeg', cacheControl: '3600', upsert: true } }
    ])
    expect(fetchCalls.at(-1)).toEqual({
      url: `https://cdn.example/profile-posts/${path}`,
      init: { cache: 'reload' }
    })
  })

  it('replaces only while the live widget still runs that version', async () => {
    const { replaceVersionThumb } = useWidgetThumbnails()
    state.records.set('w1', { widgetId: 'w1', versions: [version], activeVersionId: 'v1' })
    expect(await replaceVersionThumb(SHOT, commit, 'w1')).toBe(true)

    // A build landed mid-capture: the shot is of the next version, not this one.
    const next = { id: 'v2', code: 'export function render() { /* v2 */ }', createdAt: 1_700_000_100_000 }
    state.records.set('w1', { widgetId: 'w1', versions: [version, next], activeVersionId: 'v2' })
    state.uploads = []
    expect(await replaceVersionThumb(SHOT, commit, 'w1')).toBe(false)
    expect(state.uploads).toEqual([])
  })

  it("leaves it alone outside cloud storage, signed out, or for someone else's version", async () => {
    const { replaceVersionThumb } = useWidgetThumbnails()

    state.cloud = false
    expect(await replaceVersionThumb(SHOT, commit)).toBe(false)
    state.cloud = true

    user.value = null
    expect(await replaceVersionThumb(SHOT, commit)).toBe(false)
    user.value = { sub: ME }

    expect(await replaceVersionThumb(SHOT, { ...commit, author: OTHER })).toBe(false)
    expect(await replaceVersionThumb(SHOT, { commitId: 'Not A Commit!' })).toBe(false)
    expect(state.uploads).toEqual([])
  })

  it('reports a refused upload, and does not refresh a copy that never changed', async () => {
    const { replaceVersionThumb } = useWidgetThumbnails()
    state.uploadError = { message: 'new row violates row-level security policy' }
    expect(await replaceVersionThumb(SHOT, { commitId: deriveCommitId('ab'.repeat(32), 1) })).toBe(false)
    expect(fetchCalls.some((c) => c.init?.cache === 'reload')).toBe(false)
  })
})
