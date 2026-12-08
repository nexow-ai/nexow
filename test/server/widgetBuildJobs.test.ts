// @vitest-environment node
//
// The SERVER half of the widget creator: server/utils/widgetBuildJobs.ts.
//
// This code had no tests at all, which mattered because it is the half nobody watches — it runs
// after the browser has gone away, and its whole purpose is that a build survives that. Every
// guarantee below was previously unverified, and each one had a real bug:
//
//   * persistBuildResult writes the widget in its SPLIT form (head + one 'widget-version' doc +
//     one 'widget-chat' doc per message). It used to write the monolithic inline record, which
//     after the split would have been read only as a legacy fallback — i.e. silently ignored for
//     any widget that already had child docs.
//   * It is IDEMPOTENT on the turn id. Without that, a rescue of a run that actually SUCCEEDED
//     (markJobDone failed, or the disconnect handler never fired) appended a second identical
//     version and a second assistant reply, and charged the user again.
//   * It records the SPEND. Detached builds wrote no usage event, so background builds were
//     missing from the user's own spend history while the credit ledger had charged them.
//   * requeueJob must never resurrect a turn the user cancelled on purpose.
//   * A long build is never failed for running long: a slice hands the turn over with its
//     checkpoint (requeueContinuation), and the next claim continues it without an attempt.
//
// Harness follows test/server/vault.test.ts: Nitro auto-imports on globalThis, an in-memory
// service-role table, and no network.

import { describe, it, expect, vi, beforeEach } from 'vitest'

interface DocRow {
  user_id: string
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin: string | null
}

interface JobRow {
  id: string
  user_id: string
  widget_id: string
  status: string
  payload: Record<string, unknown>
  turn_id: string | null
  cancelled_at: string | null
  byok: boolean
  attempts: number
  lease_until: string | null
  version_id: string | null
  error: string | null
  phase: string | null
}

const store = vi.hoisted(() => ({
  docs: [] as DocRow[],
  jobs: [] as JobRow[]
}))

vi.mock('#imports', () => ({ useRuntimeConfig: () => ({ openrouterApiKey: 'test-key' }) }))

// The auto-title has its own suite (widgetAutoTitle.test.ts); here only WHEN it is asked
// for matters. headHasTitle stays real — it decides that.
const autoTitle = vi.hoisted(() => ({ name: vi.fn(async () => null as string | null) }))
vi.mock('~~/server/utils/widgetAutoTitle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetAutoTitle')>()),
  nameUnnamedWidget: autoTitle.name
}))

/**
 * A deliberately small PostgREST stand-in: only the query shapes this module actually uses.
 * Building a general fake would hide which shapes are relied on.
 */
function makeDb() {
  return {
    from(table: string) {
      if (table === 'user_docs') {
        return {
          select: () => ({
            eq: (_c1: string, uid: string) => ({
              eq: (_c2: string, collection: string) => ({
                eq: (_c3: string, docId: string) => ({
                  maybeSingle: async () => ({
                    data: store.docs.find(
                      (d) => d.user_id === uid && d.collection === collection && d.doc_id === docId
                    ) ?? null,
                    error: null
                  })
                })
              }),
              in: (_c: string, collections: string[]) => ({
                like: async (_col: string, pattern: string) => {
                  const prefix = pattern.replace(/%$/, '')
                  return {
                    data: store.docs.filter(
                      (d) => d.user_id === uid && collections.includes(d.collection) && d.doc_id.startsWith(prefix)
                    ),
                    error: null
                  }
                }
              })
            })
          }),
          upsert: async (rows: DocRow[]) => {
            for (const row of Array.isArray(rows) ? rows : [rows]) {
              const i = store.docs.findIndex(
                (d) => d.user_id === row.user_id && d.collection === row.collection && d.doc_id === row.doc_id
              )
              if (i >= 0) store.docs[i] = { ...row }
              else store.docs.push({ ...row })
            }
            return { error: null }
          }
        }
      }
      if (table === 'widget_build_jobs') {
        // Chainable filter builder; the terminal await resolves the matched set.
        const filters: ((j: JobRow) => boolean)[] = []
        let patch: Partial<JobRow> | null = null
        const api = {
          update(p: Partial<JobRow>) { patch = p; return api },
          select() { return api },
          eq(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] === val); return api },
          in(col: keyof JobRow, vals: unknown[]) { filters.push((j) => vals.includes(j[col])); return api },
          is(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] === val); return api },
          // SQL semantics: NULL <> 'x' is not true, so a null column never matches neq.
          neq(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] != null && j[col] !== val); return api },
          lt(col: keyof JobRow, val: unknown) { filters.push((j) => j[col] != null && String(j[col]) < String(val)); return api },
          async maybeSingle() {
            const hit = store.jobs.find((j) => filters.every((f) => f(j)))
            return { data: hit ?? null, error: null }
          },
          then(resolve: (v: { data: JobRow[]; error: null }) => unknown) {
            const matched = store.jobs.filter((j) => filters.every((f) => f(j)))
            if (patch) for (const j of matched) Object.assign(j, patch)
            return Promise.resolve({ data: matched, error: null }).then(resolve)
          }
        }
        return api
      }
      throw new Error(`unexpected table ${table}`)
    }
  } as never
}

function seedJob(over: Partial<JobRow> = {}): JobRow {
  const job: JobRow = {
    id: 'job-1',
    user_id: 'u1',
    widget_id: 'w1',
    status: 'running',
    payload: {},
    turn_id: 'turn-1',
    cancelled_at: null,
    byok: false,
    attempts: 0,
    lease_until: null,
    version_id: null,
    error: null,
    phase: null,
    ...over
  }
  store.jobs.push(job)
  return job
}

const docsOf = (collection: string) => store.docs.filter((d) => d.collection === collection && !d.deleted)

beforeEach(() => {
  store.docs = []
  store.jobs = []
})

describe('recordUserTurn — the prompt shows while the build runs', () => {
  it('writes the Copilot\'s prompt up front, labelled, and the result does not add it again', async () => {
    const { recordUserTurn, persistBuildResult } = await import('~~/server/widgetBuild/persist')
    const db = makeDb()
    // A widget that exists (its head), as a server-started build finds it.
    store.docs.push({ user_id: 'u1', collection: 'widget', doc_id: 'w1', data: { widgetId: 'w1', versions: [], activeVersionId: null }, deleted: false } as DocRow)

    await recordUserTurn(db, { userId: 'u1', widgetId: 'w1', text: 'a BTC chart', turnId: 'turn-1', via: 'copilot' })
    let chat = docsOf('widget-chat').map((d) => (d.data as { message: { role: string, content: string, via?: string } }).message)
    expect(chat).toEqual([expect.objectContaining({ role: 'user', content: 'a BTC chart', via: 'copilot' })])

    // Twice is once.
    await recordUserTurn(db, { userId: 'u1', widgetId: 'w1', text: 'a BTC chart', turnId: 'turn-1', via: 'copilot' })
    expect(docsOf('widget-chat')).toHaveLength(1)

    await persistBuildResult(db, {
      userId: 'u1', widgetId: 'w1', turnId: 'turn-1', userText: 'a BTC chart', text: 'Built it.',
      code: 'export async function render(ctx){}', thinking: '', actions: [], usage: null, durationMs: 1
    })
    chat = docsOf('widget-chat').map((d) => (d.data as { message: { role: string, content: string } }).message)
    expect(chat.map((m) => m.role)).toEqual(['user', 'assistant'])
  })
})

describe('persistBuildResult — writes the SPLIT form', () => {
  it('creates a head, one version doc and one chat doc per message', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()

    const { versionId } = await persistBuildResult(db, {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-1',
      userText: 'a BTC chart',
      text: 'Built it.',
      code: 'export async function render(ctx){}',
      thinking: '',
      actions: [],
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      durationMs: 1234,
      model: 'claude-test'
    })

    expect(versionId).toBeTruthy()

    // The version lives in its OWN doc, keyed `<widgetId>:<versionId>` — not inline on the head,
    // which after the split would only be read as a legacy fallback.
    const versions = docsOf('widget-version')
    expect(versions).toHaveLength(1)
    expect(versions[0]!.doc_id).toBe(`w1:${versionId}`)
    expect((versions[0]!.data as { version: { code: string } }).version.code).toContain('render')

    // The user turn and the assistant reply are separate docs, so a device appending its own
    // message cannot be clobbered by this write.
    const chat = docsOf('widget-chat')
    expect(chat).toHaveLength(2)
    const messages = chat.map((d) => (d.data as { message: { role: string } }).message)
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])

    // The head carries the active pointer and no inline arrays.
    const head = docsOf('widget').find((d) => d.doc_id === 'w1')!
    expect((head.data as { activeVersionId: string }).activeVersionId).toBe(versionId)
    expect((head.data as { versions: unknown[] }).versions).toEqual([])
    expect(head.data).not.toHaveProperty('chat')

    // Written with a server origin so every device treats it as a foreign change and pulls.
    expect(head.origin).toBe('server:widget-build')
  })

  it('records the spend as a usage event', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    await persistBuildResult(makeDb(), {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-1',
      userText: 'chart',
      text: 'done',
      code: 'code',
      thinking: '',
      actions: [],
      usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      durationMs: 1,
      model: 'claude-test'
    })

    // Detached builds used to write nothing here, so the user's own spend history disagreed
    // with the credit ledger for exactly the builds they never watched happen.
    const usage = docsOf('usage')
    expect(usage).toHaveLength(1)
    const ev = usage[0]!.data as { kind: string; mode: string; widgetId: string; usage: { outputTokens: number } }
    expect(ev).toMatchObject({ kind: 'widget', mode: 'platform', widgetId: 'w1' })
    expect(ev.usage.outputTokens).toBe(7)
  })

  it('appends an ASK turn (no code) without creating a version', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const { versionId } = await persistBuildResult(makeDb(), {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-1',
      userText: 'a chart',
      text: 'Which exchange?',
      code: null,
      thinking: '',
      actions: [],
      usage: null,
      durationMs: 1
    })
    expect(versionId).toBeNull()
    expect(docsOf('widget-version')).toHaveLength(0)
    expect(docsOf('widget-chat')).toHaveLength(2)
  })

  it('refuses to resurrect a widget the user deleted', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    store.docs.push({ user_id: 'u1', collection: 'widget', doc_id: 'w1', data: null, deleted: true, origin: null })
    await expect(
      persistBuildResult(makeDb(), {
        userId: 'u1', widgetId: 'w1', turnId: 't', userText: 'x', text: 'y',
        code: 'c', thinking: '', actions: [], usage: null, durationMs: 1
      })
    ).rejects.toThrow(/deleted/i)
  })
})

describe('persistBuildResult — the head keeps its files (HEAD WINS for pointers)', () => {
  const OWNER = '11111111-2222-3333-4444-555555555555'
  const pointer = (sha: string) => JSON.stringify({ $asset: 1, name: 'r.pdf', kind: 'pdf', mime: 'application/pdf', size: 1, sha256: sha.repeat(64), ext: 'pdf', owner: OWNER }, null, 2) + '\n'

  function seedWidget(files: { path: string; code: string }[]) {
    store.docs.push(
      { user_id: 'u1', collection: 'widget', doc_id: 'w1', data: { widgetId: 'w1', versions: [], activeVersionId: 'v1' }, deleted: false, origin: null },
      {
        user_id: 'u1',
        collection: 'widget-version',
        doc_id: 'w1:v1',
        data: { widgetId: 'w1', version: { id: 'v1', prompt: 'p', code: files[0]!.code, files, createdAt: 1 } },
        deleted: false,
        origin: null
      }
    )
  }

  const run = async (files?: { path: string; code: string }[]) => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const { versionId } = await persistBuildResult(makeDb(), {
      userId: 'u1', widgetId: 'w1', turnId: 'turn-files', userText: 'chart it', text: 'done',
      code: 'export async function render(ctx){ /* new */ }', files: files ?? null,
      thinking: '', actions: [], usage: null, durationMs: 1, model: 'claude-test'
    })
    const doc = docsOf('widget-version').find((d) => d.doc_id === `w1:${versionId}`)!
    return (doc.data as { version: { files?: { path: string; code: string }[] } }).version.files ?? []
  }

  it('carries a file uploaded while the build ran into the build\'s commit', async () => {
    seedWidget([{ path: 'index.js', code: 'old' }, { path: 'assets/r.pdf.json', code: pointer('a') }])
    // The build started before the upload: its tree has no pointer at all.
    const files = await run()
    expect(files.map((f) => f.path)).toEqual(['index.js', 'assets/r.pdf.json'])
    expect(files[0]!.code).toContain('/* new */')
  })

  it('ignores a pointer the build (or an MCP whole-tree write) fabricated', async () => {
    seedWidget([{ path: 'index.js', code: 'old' }, { path: 'lib/x.js', code: 'x' }])
    const files = await run([
      { path: 'index.js', code: 'export async function render(ctx){ /* new */ }' },
      { path: 'assets/forged.pdf.json', code: pointer('b') }
    ])
    expect(files.map((f) => f.path)).toEqual([])
  })
})

describe('persistBuildResult — idempotency on the turn id', () => {
  it('a second persist of the SAME turn appends nothing and charges nothing', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const args = {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-1',
      userText: 'a BTC chart',
      text: 'Built it.',
      code: 'CODE',
      thinking: '',
      actions: [],
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      durationMs: 1,
      model: 'claude-test'
    }

    const first = await persistBuildResult(db, { ...args })
    expect(docsOf('widget-version')).toHaveLength(1)
    expect(docsOf('widget-chat')).toHaveLength(2)
    expect(docsOf('usage')).toHaveLength(1)

    // The exact scenario: the attached run completed, but markJobDone failed (its error was only
    // logged) or cancel() never fired, so the row stayed 'running' until its lease expired and
    // the sweep re-ran the whole turn. Before the turn id existed this appended a SECOND
    // identical version and a second reply, and opened a second credit gate.
    const second = await persistBuildResult(db, { ...args })

    expect(second.versionId).toBe(first.versionId)
    expect(docsOf('widget-version')).toHaveLength(1)
    expect(docsOf('widget-chat')).toHaveLength(2)
    expect(docsOf('usage')).toHaveLength(1)
  })

  it('a DIFFERENT turn on the same widget still appends', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const base = {
      userId: 'u1', widgetId: 'w1', text: 'ok', code: 'C',
      thinking: '', actions: [], usage: null, durationMs: 1
    }
    await persistBuildResult(db, { ...base, turnId: 'turn-1', userText: 'first' })
    await persistBuildResult(db, { ...base, turnId: 'turn-2', userText: 'second' })
    expect(docsOf('widget-version')).toHaveLength(2)
    expect(docsOf('widget-chat')).toHaveLength(4)
  })
})

describe('persistBuildResult — a poisoned client failure-stub must not swallow a real rescue', () => {
  // The race this guards: the client's stream watchdog can fire on app resume before its
  // build-job mirror has refreshed, so useWidgetChat's send() catch persists a RETRYABLE
  // error stub under the turn's real turnId — well before the sweep's detached rescue even
  // runs. The idempotency check used to treat ANY assistant message under the turnId as
  // "already done," so it found that stub and silently discarded the real, successful
  // rescue result underneath it.
  function seedPoisonedTurn() {
    store.docs.push({
      user_id: 'u1', collection: 'widget', doc_id: 'w1',
      data: { widgetId: 'w1', versions: [], activeVersionId: null }, deleted: false, origin: null
    })
    store.docs.push({
      user_id: 'u1', collection: 'widget-chat', doc_id: 'w1:m-user',
      data: { widgetId: 'w1', seq: 0, message: { id: 'm-user', role: 'user', content: 'a BTC chart', turnId: 'turn-1' } },
      deleted: false, origin: null
    })
    store.docs.push({
      user_id: 'u1', collection: 'widget-chat', doc_id: 'w1:m-stub',
      data: {
        widgetId: 'w1', seq: 1,
        message: { id: 'm-stub', role: 'assistant', content: '', error: true, retryable: true, turnId: 'turn-1' }
      },
      deleted: false, origin: null
    })
  }

  it('the real rescue result still lands, and the user turn is not duplicated', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    seedPoisonedTurn()

    const { versionId } = await persistBuildResult(makeDb(), {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-1',
      userText: 'a BTC chart',
      text: 'Built it.',
      code: 'export async function render(ctx){}',
      thinking: '',
      actions: [],
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      durationMs: 1,
      model: 'claude-test'
    })

    expect(versionId).toBeTruthy()
    expect(docsOf('widget-version')).toHaveLength(1)

    const chat = docsOf('widget-chat').map((d) => (d.data as { message: { role: string; content: string } }).message)
    // The poisoned stub is still there (a display wart, not a data-loss bug) — but the user
    // turn was NOT duplicated, and the real reply WAS appended alongside it.
    expect(chat.filter((m) => m.role === 'user')).toHaveLength(1)
    expect(chat.filter((m) => m.role === 'assistant' && m.content === 'Built it.')).toHaveLength(1)
  })

  it('a genuinely-settled (non-retryable) turn still blocks a duplicate rescue', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    store.docs.push({
      user_id: 'u1', collection: 'widget', doc_id: 'w1',
      data: { widgetId: 'w1', versions: [], activeVersionId: null }, deleted: false, origin: null
    })
    store.docs.push({
      user_id: 'u1', collection: 'widget-chat', doc_id: 'w1:m-user',
      data: { widgetId: 'w1', seq: 0, message: { id: 'm-user', role: 'user', content: 'a BTC chart', turnId: 'turn-1' } },
      deleted: false, origin: null
    })
    store.docs.push({
      user_id: 'u1', collection: 'widget-chat', doc_id: 'w1:m-real',
      data: {
        widgetId: 'w1', seq: 1,
        message: { id: 'm-real', role: 'assistant', content: 'Built it.', turnId: 'turn-1', builtVersion: true, versionId: 'v-real' }
      },
      deleted: false, origin: null
    })

    const { versionId } = await persistBuildResult(makeDb(), {
      userId: 'u1', widgetId: 'w1', turnId: 'turn-1', userText: 'a BTC chart',
      text: 'Built it AGAIN.', code: 'DUPLICATE', thinking: '', actions: [], usage: null, durationMs: 1
    })

    expect(versionId).toBe('v-real')
    expect(docsOf('widget-version')).toHaveLength(0)
    const chat = docsOf('widget-chat').map((d) => (d.data as { message: { role: string } }).message)
    expect(chat.filter((m) => m.role === 'user')).toHaveLength(1)
    expect(chat.filter((m) => m.role === 'assistant')).toHaveLength(1)
  })
})

describe('turnAlreadySettled — the sweep asks before it re-runs a lapsed turn', () => {
  const chatDoc = (id: string, seq: number, message: Record<string, unknown>) => ({
    user_id: 'u1', collection: 'widget-chat', doc_id: `w1:${id}`,
    data: { widgetId: 'w1', seq, message: { id, ...message } }, deleted: false, origin: null
  })

  it('answers with the built version once the thread holds the turn\'s settled reply', async () => {
    const { turnAlreadySettled } = await import('~~/server/utils/widgetBuildJobs')
    store.docs.push(
      { user_id: 'u1', collection: 'widget', doc_id: 'w1', data: { widgetId: 'w1', versions: [], activeVersionId: null }, deleted: false, origin: null },
      chatDoc('m-user', 0, { role: 'user', content: 'a BTC chart', turnId: 'turn-1' }),
      chatDoc('m-real', 1, { role: 'assistant', content: 'Built it.', turnId: 'turn-1', versionId: 'v-real' })
    )
    expect(await turnAlreadySettled(makeDb(), { user_id: 'u1', widget_id: 'w1', turn_id: 'turn-1' })).toEqual({ versionId: 'v-real' })
    expect(await turnAlreadySettled(makeDb(), { user_id: 'u1', widget_id: 'w1', turn_id: 'turn-2' })).toBeNull()
  })

  it('does not count the client\'s retryable stub, or a job with no turn id', async () => {
    const { turnAlreadySettled } = await import('~~/server/utils/widgetBuildJobs')
    store.docs.push(
      { user_id: 'u1', collection: 'widget', doc_id: 'w1', data: { widgetId: 'w1', versions: [], activeVersionId: null }, deleted: false, origin: null },
      chatDoc('m-stub', 0, { role: 'assistant', content: '', error: true, retryable: true, turnId: 'turn-1' })
    )
    expect(await turnAlreadySettled(makeDb(), { user_id: 'u1', widget_id: 'w1', turn_id: 'turn-1' })).toBeNull()
    expect(await turnAlreadySettled(makeDb(), { user_id: 'u1', widget_id: 'w1', turn_id: null })).toBeNull()
  })
})

describe('finishGenerationResult — the shared success/catch tail', () => {
  // Extracted from runBuildJob's own success/catch tail so the sweep's detached
  // re-run and the route's bounded late-disconnect finish path (generate.post.ts's
  // cancel() handler) share ONE implementation — this is that refactor's regression
  // guard: runBuildJob's existing tests above already cover it end-to-end, this
  // exercises the extracted function directly.
  function fakeGate() {
    const calls: unknown[] = []
    return {
      gate: {
        userId: 'u1',
        holdId: 'hold-1',
        granted: 1000,
        cappedMaxTokens: 1000,
        finish: vi.fn(async (result: unknown) => { calls.push(result) })
      },
      calls
    }
  }

  it('settles the gate once, persists the version + reply, and marks the job done', async () => {
    const { finishGenerationResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const job = seedJob({ id: 'job-1', turn_id: 'turn-1' })
    const { gate } = fakeGate()

    const { versionId } = await finishGenerationResult(db, gate as never, job, {
      label: 'a BTC chart',
      userText: 'a BTC chart',
      model: 'claude-test',
      turnId: 'turn-1',
      text: 'Built it.',
      code: 'export async function render(){}',
      thinking: '',
      actions: [],
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outChars: 20,
      durationMs: 5
    })

    expect(versionId).toBeTruthy()
    expect(gate.finish).toHaveBeenCalledTimes(1)
    expect(docsOf('widget-version')).toHaveLength(1)
    expect(job.status).toBe('done')
    expect(job.version_id).toBe(versionId)
  })

  // A build the server finishes alone has no client left to name the widget, so a
  // FIRST version on an unnamed head asks for a title — and nothing else does.
  it('names the widget after its first version, only when it has no name yet', async () => {
    const { finishGenerationResult } = await import('~~/server/utils/widgetBuildJobs')
    autoTitle.name.mockClear()
    const db = makeDb()
    const base = {
      label: 'eur usd', model: 'claude-test', text: 'Built it.', code: 'export async function render(){}',
      thinking: '', actions: [], usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outChars: 1, durationMs: 1
    }

    const job = seedJob({ id: 'job-t1', turn_id: 'turn-t1', payer_id: 'host' } as Partial<JobRow>)
    await finishGenerationResult(db, fakeGate().gate as never, job, { ...base, userText: 'prix eur usd stp', turnId: 'turn-t1' })
    expect(autoTitle.name).toHaveBeenCalledTimes(1)
    expect(autoTitle.name).toHaveBeenCalledWith(db, { userId: 'u1', payerId: 'host', widgetId: 'w1', prompt: 'prix eur usd stp' })
    expect(job.status).toBe('done')

    // A second version amends an existing widget: never renamed.
    const job2 = seedJob({ id: 'job-t2', turn_id: 'turn-t2' })
    await finishGenerationResult(db, fakeGate().gate as never, job2, { ...base, userText: 'make it blue', turnId: 'turn-t2' })
    expect(autoTitle.name).toHaveBeenCalledTimes(1)
  })

  it('does not ask for a title when the user already named the widget', async () => {
    const { finishGenerationResult } = await import('~~/server/utils/widgetBuildJobs')
    autoTitle.name.mockClear()
    store.docs.push({
      user_id: 'u1', collection: 'widget', doc_id: 'w1', deleted: false, origin: 'mobile',
      data: { widgetId: 'w1', versions: [], activeVersionId: null, meta: { title: 'My FX board' } }
    })
    const job = seedJob({ id: 'job-t3', turn_id: 'turn-t3' })
    await finishGenerationResult(makeDb(), fakeGate().gate as never, job, {
      label: 'x', userText: 'prix eur usd', turnId: 'turn-t3', text: 'Built.', code: 'export async function render(){}',
      thinking: '', actions: [], usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outChars: 1, durationMs: 1
    })
    expect(autoTitle.name).not.toHaveBeenCalled()
    const head = store.docs.find((d) => d.collection === 'widget')!.data as { meta: { title: string } }
    expect(head.meta.title).toBe('My FX board')
  })

  it('a genuinely empty result throws and never marks the job done', async () => {
    const { finishGenerationResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const job = seedJob({ id: 'job-2', turn_id: 'turn-2' })
    const { gate } = fakeGate()

    await expect(
      finishGenerationResult(db, gate as never, job, {
        label: 'x', userText: 'x', turnId: 'turn-2', text: '', code: null,
        thinking: '', actions: [], usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outChars: 0, durationMs: 1
      })
    ).rejects.toThrow(/no reply and no widget code/i)

    // Settled ONCE despite the internal try-then-catch double call site — gate.finish
    // is idempotent, but this still proves it was actually invoked, not skipped.
    expect(gate.finish).toHaveBeenCalled()
    expect(job.status).not.toBe('done')
    expect(docsOf('widget-version')).toHaveLength(0)
  })
})

describe('job lifecycle', () => {
  it('requeueJob hands a disconnected run back to the sweep', async () => {
    const { requeueJob } = await import('~~/server/utils/widgetBuildJobs')
    const job = seedJob({ status: 'running' })
    await requeueJob(makeDb(), job.id)
    expect(job.status).toBe('queued')
    expect(job.lease_until).toBeNull()
  })

  it('requeueJob NEVER resurrects a turn the user cancelled', async () => {
    const { requeueJob } = await import('~~/server/utils/widgetBuildJobs')
    // Stop marks the turn cancelled before aborting; the stream-cancel handler then runs and
    // must not undo that. Requeueing it re-ran the build, re-charged the gate, and brought back
    // a turn the client had already removed from the thread.
    const job = seedJob({ status: 'cancelled', cancelled_at: new Date().toISOString() })
    await requeueJob(makeDb(), job.id)
    expect(job.status).toBe('cancelled')
  })

  it('markJobCancelled is terminal and only touches a live job', async () => {
    const { markJobCancelled } = await import('~~/server/utils/widgetBuildJobs')
    const live = seedJob({ id: 'j-live', status: 'running' })
    const done = seedJob({ id: 'j-done', status: 'done' })
    const db = makeDb()
    await markJobCancelled(db, live.id)
    await markJobCancelled(db, done.id)
    expect(live.status).toBe('cancelled')
    expect(done.status).toBe('done') // acking/finishing must not be undone
  })

  it('jobWasCancelled sees both the status and the stamp', async () => {
    const { jobWasCancelled } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    seedJob({ id: 'j1', status: 'running', cancelled_at: null })
    seedJob({ id: 'j2', status: 'running', cancelled_at: new Date().toISOString() })
    expect(await jobWasCancelled(db, 'j1')).toBe(false)
    expect(await jobWasCancelled(db, 'j2')).toBe(true)
  })

  it('requeueContinuation hands a live slice to the next one, marked as a hand-over', async () => {
    const { requeueContinuation, isContinuation } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const resume = { v: 1, loop: null, files: null, events: [], usage: {}, thinking: '', outChars: 0, startedAt: 1, slices: 1, idle: 0, probedUrls: [], probeWarned: false, at: 2 }
    const job = seedJob({ id: 'j-long', status: 'running', attempts: 1, payload: { messages: [], resume } })
    expect(await requeueContinuation(db, job.id)).toBe(true)
    // PARKED: still 'running', on a lease far in the future — so pre-slicing sweep code
    // (which takes 'queued' rows and lapsed leases) never re-runs it from scratch.
    expect(job).toMatchObject({ status: 'running', phase: 'continuing', attempts: 1 })
    expect(Date.parse(job.lease_until!) - Date.now()).toBeGreaterThan(7 * 24 * 60 * 60_000)
    // The next claim recognises it — and only with BOTH the phase and a checkpoint.
    expect(isContinuation(job)).toBe(true)
    expect(isContinuation({ ...job, phase: 'retrying' })).toBe(false)
    expect(isContinuation({ ...job, payload: { messages: [] } })).toBe(false)
  })

  it('requeueContinuation never revives a turn that was cancelled or settled meanwhile', async () => {
    const { requeueContinuation } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const stopped = seedJob({ id: 'j-stop', status: 'cancelled', cancelled_at: new Date().toISOString() })
    const done = seedJob({ id: 'j-done', status: 'done' })
    expect(await requeueContinuation(db, stopped.id)).toBe(false)
    expect(await requeueContinuation(db, done.id)).toBe(false)
    expect(stopped.status).toBe('cancelled')
    expect(done.status).toBe('done')
  })

  it('the checkpoint writer lands the newest checkpoint on the payload, never an older one after it', async () => {
    const { createCheckpointWriter, makeBuildCheckpoint } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const job = seedJob({ id: 'j-cp', status: 'running', payload: { messages: [{ role: 'user', content: 'hi' }], label: 'x' } })
    const writer = createCheckpointWriter(db, job.id, job.payload as never)
    const cp = (n: number) => makeBuildCheckpoint({
      loop: null, files: null, events: [], usage: { inputTokens: n, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      thinking: '', outChars: 0, startedAt: 1, slices: 0, idle: 0, probedUrls: [], probeWarned: false
    })
    writer.save(cp(1))
    writer.save(cp(2))
    writer.save(cp(3))
    await writer.flush()
    const stored = job.payload as { messages: unknown[]; label: string; resume: { usage: { inputTokens: number } } }
    expect(stored.resume.usage.inputTokens).toBe(3)
    // The rest of the payload rides along untouched — the next slice needs all of it.
    expect(stored.messages).toHaveLength(1)
    expect(stored.label).toBe('x')
    expect(writer.latest()?.usage.inputTokens).toBe(3)
  })

  it('a slice hands over on its clock or on most of its credit hold — never sooner', async () => {
    const { createSliceBudget, SLICE_SPEND_FRACTION } = await import('~~/server/utils/widgetBuildJobs')
    const { WIDGET_BUILD_SLICE_MS } = await import('~~/server/utils/requestGuards')
    const { creditsFor } = await import('~/codegen/credits')
    const model = 'claude-sonnet-4-6'
    const out = (n: number) => ({ inputTokens: 0, outputTokens: n, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const granted = creditsFor(out(10_000), model)

    const fresh = createSliceBudget({ startedAt: Date.now(), granted, model })
    expect(fresh.shouldYield()).toBe(false)
    fresh.note(out(Math.floor(10_000 * SLICE_SPEND_FRACTION) + 50))
    expect(fresh.shouldYield()).toBe(true)

    const old = createSliceBudget({ startedAt: Date.now() - WIDGET_BUILD_SLICE_MS - 1, granted, model })
    expect(old.shouldYield()).toBe(true)

    // Ungated (NEXOW_CREDIT_GATE=0 → granted 0): only the clock hands over.
    const ungated = createSliceBudget({ startedAt: Date.now(), granted: 0, model })
    ungated.note(out(1_000_000))
    expect(ungated.shouldYield()).toBe(false)
    expect(ungated.outputLeft()).toBe(Number.POSITIVE_INFINITY)
    expect(fresh.outputLeft()).toBeLessThan(10_000)
  })

  it('a resumed step is told what happened and what the files are', async () => {
    const { resumeNoteFor } = await import('~~/server/utils/widgetBuildJobs')
    const files = [{ path: 'index.js', code: 'a\nb' }, { path: 'lib/chart.js', code: 'x' }]
    expect(resumeNoteFor('cut', files)).toMatch(/interrupted.*index\.js \(2 lines\), lib\/chart\.js \(1 lines\)/s)
    expect(resumeNoteFor('truncated', null)).toMatch(/output limit.*split big files/s)
  })
})

// finishGenerationResult is the tail every SERVER-persisted build goes through — the
// widgets:build sweep and the route's detached finish. It received `files` and forwarded
// only `code`, so a rescued multi-file build landed as index.js alone, importing libs
// that were never stored.
describe('finishGenerationResult — keeps the file tree', () => {
  it('persists a multi-file build as a version with files, entry first', async () => {
    const { finishGenerationResult } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const gate = { finish: vi.fn(async () => {}), userId: 'u1' } as never
    const entry = "import { a } from './lib/a.js'\nexport async function render(ctx){ ctx.mount.textContent = a }"
    const { versionId } = await finishGenerationResult(
      db,
      gate,
      { id: 'job-1', user_id: 'u1', widget_id: 'w1', turn_id: 'turn-1' },
      {
        label: 'two files',
        userText: 'a two-file widget',
        text: 'Built it.',
        code: entry,
        files: [{ path: 'lib/a.js', code: '```js\nexport const a = 1\n```' }, { path: 'index.js', code: entry }],
        thinking: '',
        actions: [],
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outChars: 10,
        durationMs: 5
      }
    )
    expect(versionId).toBeTruthy()
    const version = (docsOf('widget-version')[0]!.data as { version: { code: string; files?: { path: string; code: string }[] } }).version
    expect(version.code).toBe(entry)
    // Normalised (entry first) and sanitized per file — the fence around the lib is gone.
    expect(version.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
    expect(version.files?.[1]!.code).toBe('export const a = 1')
  })
})

// A rescued turn carries the CLI transcript a connected tab would have recorded: the
// timeline rows on the assistant doc, and — new — a date and an author on both docs
// (a background-built turn used to read as undated and anonymous).
describe('persistBuildResult — the turn timeline', () => {
  it('writes events, at and author on the chat docs', async () => {
    const { persistBuildResult } = await import('~~/server/utils/widgetBuildJobs')
    const before = Date.now()
    await persistBuildResult(makeDb(), {
      userId: 'u1',
      widgetId: 'w1',
      turnId: 'turn-9',
      userText: 'a tide chart',
      text: 'Built it.',
      code: 'export async function render(ctx){}',
      thinking: '',
      actions: [{ kind: 'probe', detail: 'tides.example', done: true }],
      events: [
        { id: 't1', type: 'tool', name: 'probe_url', input: { url: 'https://tides.example/v1' }, status: 'done', ms: 40, meta: { status: 200 } },
        { id: 'x1', type: 'text', text: 'Built it.', done: true }
      ],
      usage: null,
      durationMs: 10,
      model: 'claude-test'
    })
    const chat = docsOf('widget-chat').map((d) => (d.data as { message: Record<string, unknown> }).message)
    expect(chat).toHaveLength(2)
    for (const m of chat) {
      expect(m.author).toEqual({ id: 'u1' })
      expect(m.at as number).toBeGreaterThanOrEqual(before)
    }
    const assistant = chat.find((m) => m.role === 'assistant')!
    expect(assistant.events).toEqual([
      { id: 't1', type: 'tool', name: 'probe_url', input: { url: 'https://tides.example/v1' }, status: 'done', ms: 40, meta: { status: 200 } },
      { id: 'x1', type: 'text', text: 'Built it.', done: true }
    ])
    expect(assistant.actions).toEqual([{ kind: 'probe', detail: 'tides.example', done: true }])
    expect(chat.find((m) => m.role === 'user')).not.toHaveProperty('events')
  })
})

describe('pushProgress — the live checkpoint column', () => {
  it('updates the job row and never throws', async () => {
    const { pushProgress } = await import('~~/server/utils/widgetBuildJobs')
    const job = seedJob({ id: 'job-p' })
    await pushProgress(makeDb(), 'job-p', { events: [{ id: 'x', type: 'text', text: 'hi', done: false }], at: 42 })
    expect((job as unknown as { progress: { at: number } }).progress).toEqual({ events: [{ id: 'x', type: 'text', text: 'hi', done: false }], at: 42 })
    await expect(pushProgress({ from: () => { throw new Error('db down') } } as never, 'job-p', { events: [], at: 1 })).resolves.toBeUndefined()
  })
})

// The hand-over has to survive EVERY deployment sharing this database — including one whose
// sweep still runs the code from before slicing, which claims 'queued' rows and 'running' rows
// on a lapsed lease and re-runs them from scratch under the old 300 s limit.
describe('parked hand-overs — invisible to old sweep code, claimable by the new', () => {
  const oldSweepWouldTake = (j: JobRow, nowIso: string) =>
    j.status === 'queued' || (j.status === 'running' && !!j.lease_until && j.lease_until < nowIso)

  it('a parked row matches nothing the old sweep scans for — now or for weeks', async () => {
    const { requeueContinuation, parkForRetry } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const a = seedJob({ id: 'j-a', status: 'running', phase: 'writing' })
    const b = seedJob({ id: 'j-b', status: 'running', phase: 'writing' })
    await requeueContinuation(db, a.id)
    await parkForRetry(db, b.id)
    for (const days of [0, 1, 14]) {
      const nowIso = new Date(Date.now() + days * 86_400_000).toISOString()
      expect(oldSweepWouldTake(a, nowIso)).toBe(false)
      expect(oldSweepWouldTake(b, nowIso)).toBe(false)
    }
    expect(b.phase).toBe('retrying')
  })

  it('isDueBuildJob + claimBuildJob take a parked row once — a continuation for free, a retry for an attempt', async () => {
    const { claimBuildJob, isDueBuildJob, requeueContinuation, parkForRetry } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb()
    const resume = { v: 1, loop: null, files: null, events: [], usage: {}, thinking: '', outChars: 0, startedAt: 1, slices: 1, idle: 0, probedUrls: [], probeWarned: false, at: 2 }
    const cont = seedJob({ id: 'j-c', status: 'running', phase: 'writing', attempts: 1, payload: { messages: [], resume } })
    const retry = seedJob({ id: 'j-r', status: 'running', phase: 'writing', attempts: 1, payload: { messages: [], resume } })
    await requeueContinuation(db, cont.id)
    await parkForRetry(db, retry.id)
    const nowIso = new Date().toISOString()
    expect(isDueBuildJob(cont, nowIso)).toBe(true)
    expect(isDueBuildJob(retry, nowIso)).toBe(true)

    const snapshot = { ...cont }
    expect(await claimBuildJob(db, snapshot, nowIso)).toEqual({ attempts: 1 })
    expect(cont).toMatchObject({ status: 'running', phase: 'resumed' })
    expect(Date.parse(cont.lease_until!) - Date.now()).toBeLessThan(10 * 60_000)
    // A second claimant holding the same snapshot loses: the parked phase is gone.
    expect(await claimBuildJob(db, snapshot, nowIso)).toBeNull()

    expect(await claimBuildJob(db, { ...retry }, nowIso)).toEqual({ attempts: 2 })
  })

  it('a heartbeat or phase write that lands after parking cannot undo it', async () => {
    const { requeueContinuation } = await import('~~/server/utils/widgetBuildJobs')
    const db = makeDb() as unknown as { from: (t: string) => { update: (p: object) => { eq: (c: string, v: unknown) => { eq: (c: string, v: unknown) => { neq: (c: string, v: unknown) => { neq: (c: string, v: unknown) => Promise<unknown> } } } } } }
    const job = seedJob({ id: 'j-p', status: 'running', phase: 'writing' })
    await requeueContinuation(db as never, job.id)
    const parkedLease = job.lease_until
    // The same filtered UPDATE startLeaseHeartbeat sends.
    await db.from('widget_build_jobs').update({ lease_until: new Date().toISOString() }).eq('id', job.id).eq('status', 'running').neq('phase', 'continuing').neq('phase', 'retrying')
    expect(job.lease_until).toBe(parkedLease)
    expect(job.phase).toBe('continuing')
  })
})

// A browser that decided "private" before its AI mode settled announced a BYOK marker for
// the same turn, which took the turn's unique slot: the platform build then ran with NO job
// — no checkpoints, no slices, one request with a hard limit. The route adopts the marker.
describe('createBuildJob — adopts a stray BYOK marker for the same turn', () => {
  function insertCollidingDb(marker: Record<string, unknown> | null) {
    const updates: { patch: Record<string, unknown>; filters: Record<string, unknown> }[] = []
    return {
      updates,
      db: {
        from: () => ({
          insert: () => ({
            select: () => ({
              single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "widget_build_jobs_turn_idx"' } })
            })
          }),
          update: (patch: Record<string, unknown>) => {
            const filters: Record<string, unknown> = {}
            const chain = {
              eq: (c: string, v: unknown) => { filters[c] = v; return chain },
              is: (c: string, v: unknown) => { filters[c] = v; return chain },
              select: async () => {
                updates.push({ patch, filters })
                const hit = marker && filters.byok === true && filters.turn_id === marker.turn_id
                return { data: hit ? [{ id: marker!.id }] : [], error: null }
              }
            }
            return chain
          }
        })
      } as never
    }
  }

  it('turns the marker into the platform job and returns its id', async () => {
    const { createBuildJob } = await import('~~/server/utils/widgetBuildJobs')
    const { db, updates } = insertCollidingDb({ id: 'marker-1', turn_id: 'turn-9' })
    const id = await createBuildJob(db, { userId: 'u1', widgetId: 'w1', turnId: 'turn-9', payload: { messages: [] } })
    expect(id).toBe('marker-1')
    expect(updates[0]!.patch).toMatchObject({ byok: false, status: 'running', phase: 'starting' })
    expect(updates[0]!.filters).toMatchObject({ user_id: 'u1', turn_id: 'turn-9', byok: true, cancelled_at: null })
  })

  it('still degrades (no job) when the slot is held by a real platform job', async () => {
    const { createBuildJob } = await import('~~/server/utils/widgetBuildJobs')
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { db } = insertCollidingDb(null)
    expect(await createBuildJob(db, { userId: 'u1', widgetId: 'w1', turnId: 'turn-9', payload: { messages: [] } })).toBeNull()
    err.mockRestore()
  })
})

describe('createStallWatch — a stuck round, never a long one', () => {
  it('fires only after a full window of silence; every sign of life restarts it; 0 disables it', async () => {
    vi.useFakeTimers()
    try {
      const { createStallWatch } = await import('~~/server/utils/widgetBuildJobs')
      const onStall = vi.fn()
      const watch = createStallWatch(60_000, onStall)
      // Twenty minutes of a long round that keeps streaming: never stalled.
      for (let i = 0; i < 40; i++) { vi.advanceTimersByTime(30_000); watch.touch() }
      expect(onStall).not.toHaveBeenCalled()
      // Then a minute of nothing.
      vi.advanceTimersByTime(75_000)
      expect(onStall).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(600_000)
      expect(onStall).toHaveBeenCalledTimes(1)
      watch.stop()

      const off = vi.fn()
      createStallWatch(0, off)
      vi.advanceTimersByTime(3_600_000)
      expect(off).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
