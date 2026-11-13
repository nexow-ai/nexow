// In-memory stand-in for `serviceRoleClient()` as the public-form records use it
// (server/utils/inboundStore.ts): `.from(table).insert(row)` and
// `.from(table).upsert(row, { onConflict, ignoreDuplicates })`, awaited for
// `{ error }`. It models the three states a deploy can be in against migration 0199:
//
//   * migrated     — the tables exist; rows land in `tables`, a duplicate primary
//                    key is a 23505, and `newsletter_signups` behaves like its
//                    UNIQUE generated `email_norm = lower(email)` column under
//                    `on conflict (email_norm) do nothing`;
//   * not migrated — every write answers PostgREST's PGRST205 (missing table), which
//                    is what supabase-js returns — not 42P01;
//   * no service key — serviceRoleClient() itself throws, as the real one does.
//
// Usage from a test file (the factory must import it lazily — vi.mock is hoisted):
//   vi.mock('~~/server/utils/supabaseService', async () =>
//     (await import('./inboundDbFake')).supabaseServiceMock())

type Row = Record<string, unknown>

export interface InboundWrite {
  table: string
  op: 'insert' | 'upsert'
  row: Row
  options?: { onConflict?: string; ignoreDuplicates?: boolean }
}

export const inboundFake = {
  tables: {} as Record<string, Row[]>,
  migrated: true,
  noServiceKey: false,
  /** Fail every write with this PostgREST error code (null = behave normally). */
  failWith: null as string | null,
  /** Make the write itself throw (a network/transport failure). */
  throwOnWrite: false,
  writes: [] as InboundWrite[],
}

export function resetInboundFake(): void {
  inboundFake.tables = {}
  inboundFake.migrated = true
  inboundFake.noServiceKey = false
  inboundFake.failWith = null
  inboundFake.throwOnWrite = false
  inboundFake.writes = []
}

const KNOWN = new Set(['contact_messages', 'app_bug_reports', 'newsletter_signups'])

function run(write: InboundWrite): { data: null; error: { code: string; message: string } | null } {
  inboundFake.writes.push(write)
  if (inboundFake.throwOnWrite) throw new TypeError('fetch failed')
  if (inboundFake.failWith) return { data: null, error: { code: inboundFake.failWith, message: 'forced failure' } }
  if (!inboundFake.migrated || !KNOWN.has(write.table)) {
    return {
      data: null,
      error: { code: 'PGRST205', message: `Could not find the table 'public.${write.table}' in the schema cache` },
    }
  }
  const rows = (inboundFake.tables[write.table] ??= [])
  const row: Row = { ...write.row }
  if (write.table === 'newsletter_signups') {
    if ('email_norm' in row) return { data: null, error: { code: '428C9', message: 'cannot insert a non-DEFAULT value into column "email_norm"' } }
    row.email_norm = String(row.email).toLowerCase()
    if (rows.some((r) => r.email_norm === row.email_norm)) {
      if (write.op === 'upsert' && write.options?.onConflict === 'email_norm' && write.options.ignoreDuplicates) {
        return { data: null, error: null } // on conflict (email_norm) do nothing
      }
      return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "newsletter_signups_email_norm_key"' } }
    }
  }
  if (rows.some((r) => r.id === row.id)) {
    return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
  }
  rows.push(row)
  return { data: null, error: null }
}

/** A PostgREST builder is a thenable: awaiting it is what sends it. */
function thenable(write: InboundWrite) {
  return {
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(run(write)).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    },
  }
}

export function fakeServiceRoleClient() {
  if (inboundFake.noServiceKey) {
    throw new Error('Missing Supabase server key or URL (set NUXT_SUPABASE_SECRET_KEY)')
  }
  return {
    from: (table: string) => ({
      insert: (row: Row) => thenable({ table, op: 'insert', row }),
      upsert: (row: Row, options?: InboundWrite['options']) => thenable({ table, op: 'upsert', row, options }),
    }),
  }
}

/** The module shape `vi.mock('~~/server/utils/supabaseService', …)` should return. */
export function supabaseServiceMock() {
  return { serviceRoleClient: fakeServiceRoleClient }
}
