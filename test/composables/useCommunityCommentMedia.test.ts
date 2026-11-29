import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCommunityComments } from '~/composables/community/useCommunityComments'
import { COMMENT_MEDIA_MAX_IMAGE_BYTES, COMMENT_MEDIA_MAX_VIDEO_BYTES, validateCommentMediaFiles } from '~/utils/community/commentMedia'

const probes = vi.hoisted(() => ({ image: vi.fn(async () => ({ width: 640, height: 480 })), video: vi.fn(async () => ({ width: 1280, height: 720, duration: 12 })) }))
vi.mock('~/composables/community/useChatMediaUpload', () => ({ probeImage: probes.image, probeVideo: probes.video }))

const OWNER = '11111111-1111-4111-8111-111111111111'
const POST = '22222222-2222-4222-8222-222222222222'
const COMMENT = '33333333-3333-4333-8333-333333333333'
const PARENT = '44444444-4444-4444-8444-444444444444'
const owner = ref<string | null>(OWNER)
type Row = Record<string, unknown>
const state = {
  rows: new Map<string, Row>(), objects: new Map<string, { mimetype: string; size: number }>(),
  inserts: [] as Row[], uploads: [] as string[], removals: [] as string[][],
  mode: 'ok' as 'ok' | 'lost' | 'unknown' | 'denied', readUnavailable: false, signUnavailable: false,
  uploadGate: null as Promise<void> | null, failUploadAt: 0
}
function query(table: string) {
  let inserting: Row | null = null, updating: Row | null = null, deleting = false
  const filters: Array<(row: Row) => boolean> = []
  const execute = () => {
    if (inserting) {
      const row = inserting
      state.inserts.push(row)
      if (state.rows.has(row.id as string)) return { data: null, error: { code: '23505', message: 'Duplicate comment' } }
      if (state.mode === 'denied') return { data: null, error: { code: '23514', message: 'Comment rejected' } }
      if (state.mode === 'unknown') { state.readUnavailable = true; return { data: null, error: { code: '', message: 'Reply lost' } } }
      state.rows.set(row.id as string, { media: [], ...row, like_count: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      return state.mode === 'lost' ? { data: null, error: { code: '', message: 'Reply lost' } } : { data: { id: row.id }, error: null }
    }
    if (table === 'profile_post_comments' && state.readUnavailable) return { data: null, error: { message: 'offline' } }
    const rows = table === 'profile_post_comments' ? [...state.rows.values()].filter(row => filters.every(test => test(row))) : []
    if (deleting) for (const row of rows) state.rows.delete(row.id as string)
    if (updating) { for (const row of rows) Object.assign(row, updating); return { data: null, error: null } }
    return { data: rows, error: null }
  }
  const api = {
    select() { return api },
    eq(key: string, value: unknown) { filters.push(row => row[key] === value); return api },
    in(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return api },
    lt() { return api }, order() { return api }, limit() { return api },
    insert(row: Row) { inserting = row; return api }, update(row: Row) { updating = row; return api },
    delete() { deleting = true; return api },
    async single() { return execute() },
    async maybeSingle() { const result = execute(); return { ...result, data: Array.isArray(result.data) ? result.data[0] ?? null : result.data } },
    then(resolve: (result: unknown) => void, reject?: (error: unknown) => void) { return Promise.resolve(execute()).then(resolve, reject) }
  }
  return api
}
const client = {
  from: (table: string) => query(table),
  storage: { from: vi.fn((bucket: string) => ({
    async upload(path: string, file: File) {
      expect(bucket).toBe('comment-media')
      state.uploads.push(path)
      if (state.uploadGate) await state.uploadGate
      if (state.failUploadAt === state.uploads.length) return { error: { message: 'Offline upload' } }
      state.objects.set(path, { mimetype: file.type, size: file.size })
      return { error: null }
    },
    async list(folder: string) {
      return { data: [...state.objects].filter(([path]) => path.startsWith(folder + '/')).map(([path, metadata]) => ({ name: path.slice(folder.length + 1), metadata })), error: null }
    },
    async remove(paths: string[]) { state.removals.push(paths); for (const path of paths) state.objects.delete(path); return { error: null } },
    async createSignedUrls(paths: string[]) {
      return state.signUnavailable ? { data: null, error: { message: 'Signing unavailable' } }
        : { data: paths.map(path => ({ path, signedUrl: `https://storage.example/signed/${path}`, error: null })), error: null }
    }
  })) },
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })), removeChannel: vi.fn()
}
mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: owner }))

const image = () => new File(['image bytes'], 'picture.png', { type: 'image/png' })
const video = () => new File(['video bytes'], 'clip.mp4', { type: 'video/mp4' })
beforeEach(() => {
  owner.value = OWNER
  state.rows.clear(); state.objects.clear(); state.inserts = []; state.uploads = []; state.removals = []
  state.mode = 'ok'; state.readUnavailable = false; state.signUnavailable = false; state.uploadGate = null; state.failUploadAt = 0
  probes.image.mockResolvedValue({ width: 640, height: 480 }); probes.video.mockResolvedValue({ width: 1280, height: 720, duration: 12 })
  vi.clearAllMocks()
})

describe('comment media mutation and visibility contract', () => {
  it('uploads mixed media before one atomic media-only reply, preserving order and using private signed gallery URLs', async () => {
    const thread = useCommunityComments(POST), progress = vi.fn()
    const files = [image(), video()]
    const result = await thread.add('', PARENT, { commentId: COMMENT, files, onProgress: progress })
    expect(result).toEqual({ id: COMMENT })
    expect(state.inserts).toHaveLength(1)
    expect(state.inserts[0]).toMatchObject({ id: COMMENT, body: '', parent_id: PARENT, post_id: POST, profile_id: OWNER,
      media: [{ media_type: 'image', width: 640 }, { media_type: 'video', duration: 12 }] })
    expect(state.uploads.every(path => path.startsWith(`${OWNER}/comments/${POST}/${COMMENT}/`))).toBe(true)
    // Rising from 0 to 1, with the in-file reports of each upload in between.
    const fractions = progress.mock.calls.map(([fraction]) => fraction as number)
    expect(fractions[0]).toBe(0)
    expect(fractions.at(-1)).toBe(1)
    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions)
    expect(new Set(fractions)).toEqual(new Set([0, .5, 1]))
    expect(thread.comments.value[0]?.media?.map(item => item.media_type)).toEqual(['image', 'video'])
    expect(thread.comments.value[0]?.media?.every(item => item.url.startsWith('https://storage.example/signed/'))).toBe(true)
    expect(thread.comments.value[0]?.mediaAttachments).toHaveLength(2)
  })

  it('reuses successful uploads when a later file fails and retries with the same comment UUID', async () => {
    const thread = useCommunityComments(POST), files = [image(), video()]
    state.failUploadAt = 2
    expect(await thread.add('Retry all files', null, { commentId: COMMENT, files })).toEqual({ error: 'uploadFailed' })
    expect(state.inserts).toHaveLength(0)
    const firstPath = state.uploads[0]
    state.failUploadAt = 0
    expect(await thread.add('Retry all files', null, { commentId: COMMENT, files })).toEqual({ id: COMMENT })
    expect(state.uploads.filter(path => path === firstPath)).toHaveLength(1)
    expect(state.uploads).toHaveLength(3)
    expect(state.inserts).toHaveLength(1)
  })

  it('verifies a lost insert ACK by stable UUID and repeated exact sends do not create a second comment', async () => {
    const thread = useCommunityComments(POST), files = [image()]
    state.mode = 'lost'
    expect(await thread.add('@nexow describe this', null, { commentId: COMMENT, files })).toEqual({ id: COMMENT })
    expect(await thread.add('@nexow describe this', null, { commentId: COMMENT, files })).toEqual({ id: COMMENT })
    expect(state.inserts).toHaveLength(1); expect(state.uploads).toHaveLength(1)
    expect(state.removals).toEqual([])
    expect(await thread.add('A modified draft', null, { commentId: COMMENT, files })).toEqual({ error: 'alreadySent', id: COMMENT })
    expect(state.inserts).toHaveLength(1)
  })

  it('retains uploaded bytes after an uncertain insert/read failure and verifies before retrying', async () => {
    const thread = useCommunityComments(POST), files = [image()]
    state.mode = 'unknown'
    expect(await thread.add('Kept for retry', null, { commentId: COMMENT, files })).toEqual({ error: 'failed' })
    expect(state.removals).toEqual([])
    expect(state.objects.size).toBe(1)
    state.mode = 'ok'; state.readUnavailable = false
    expect(await thread.add('Kept for retry', null, { commentId: COMMENT, files })).toEqual({ id: COMMENT })
    expect(state.uploads).toHaveLength(1)
    expect(state.rows.size).toBe(1)
  })

  it('cleans up only a definitely rejected unpublished insert and leaves no empty comment', async () => {
    const thread = useCommunityComments(POST)
    state.mode = 'denied'
    expect(await thread.add('', null, { commentId: COMMENT, files: [image()] })).toEqual({ error: 'failed' })
    expect(state.rows.size).toBe(0)
    expect(state.removals.flat()).toEqual(state.uploads)
  })

  it('preserves unavailable descriptors and refreshes only their signed URLs on retry', async () => {
    const thread = useCommunityComments(POST)
    expect(await thread.add('Photo', null, { commentId: COMMENT, files: [image()] })).toEqual({ id: COMMENT })
    state.signUnavailable = true
    await thread.load()
    expect(thread.comments.value[0]).toMatchObject({ media: [], mediaError: true })
    expect(thread.comments.value[0]?.mediaAttachments).toHaveLength(1)
    state.signUnavailable = false
    await thread.refreshMedia(COMMENT)
    expect(thread.comments.value[0]?.media).toHaveLength(1)
    expect(thread.comments.value[0]?.mediaError).toBe(false)
    expect(state.inserts).toHaveLength(1)
    expect(state.uploads).toHaveLength(1)
  })

  it('allows removing text from an owned media comment while keeping its immutable attachments', async () => {
    const thread = useCommunityComments(POST)
    await thread.add('Photo', null, { commentId: COMMENT, files: [image()] })
    const original = state.rows.get(COMMENT)!.media
    expect(await thread.edit(thread.comments.value[0]!, '')).toEqual({})
    expect(state.rows.get(COMMENT)?.body).toBe('')
    expect(state.rows.get(COMMENT)?.media).toEqual(original)
    expect(await thread.add('', null, { commentId: crypto.randomUUID(), files: [] })).toEqual({ error: 'empty' })
  })

  it('removes author-owned media only after the comment deletion is confirmed', async () => {
    const thread = useCommunityComments(POST)
    await thread.add('Delete my image', null, { commentId: COMMENT, files: [image()] })
    const row = thread.comments.value[0]!
    expect(await thread.remove({ ...row, profile_id: 'another-owner' })).toEqual({ error: 'failed' })
    expect(state.removals).toEqual([])
    expect(state.rows.size).toBe(1)
    expect(await thread.remove(row)).toEqual({})
    expect(state.rows.size).toBe(0)
    expect(state.removals.flat()).toEqual(state.uploads)
    expect(thread.comments.value).toEqual([])
  })

  it('stops a late upload on A→B→A without inserting or deleting across the replaced account', async () => {
    const thread = useCommunityComments(POST)
    let release!: () => void
    state.uploadGate = new Promise(resolve => { release = resolve })
    const sending = thread.add('Owner A file', null, { commentId: COMMENT, files: [image()] })
    await vi.waitFor(() => expect(state.uploads).toHaveLength(1))
    owner.value = '55555555-5555-4555-8555-555555555555'; owner.value = OWNER
    release()
    expect(await sending).toEqual({ error: 'failed' })
    expect(state.inserts).toEqual([])
    expect(state.removals).toEqual([])
    expect(thread.comments.value).toEqual([])
  })

  it('rejects unsupported, oversized, over-count and over-duration media before a comment is created', async () => {
    const thread = useCommunityComments(POST)
    expect(validateCommentMediaFiles([{ type: 'image/png', size: COMMENT_MEDIA_MAX_IMAGE_BYTES + 1 }])).toBe('tooLarge')
    expect(validateCommentMediaFiles([{ type: 'video/mp4', size: COMMENT_MEDIA_MAX_VIDEO_BYTES + 1 }])).toBe('tooLarge')
    expect(await thread.add('', null, { commentId: COMMENT, files: Array.from({ length: 9 }, image) })).toEqual({ error: 'tooMany' })
    expect(await thread.add('', null, { commentId: COMMENT, files: [new File(['html'], 'x.html', { type: 'text/html' })] })).toEqual({ error: 'unsupportedType' })
    probes.video.mockResolvedValueOnce({ width: 1280, height: 720, duration: 61 })
    expect(await thread.add('', null, { commentId: COMMENT, files: [video()] })).toEqual({ error: 'videoTooLong' })
    expect(state.inserts).toEqual([]); expect(state.uploads).toEqual([])
  })
})
