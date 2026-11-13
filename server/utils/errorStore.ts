// Writing error reports (rows built by server/utils/errorSample.ts) into `error_events`. Shared by
// POST /api/errors and the Nitro error hook (server/plugins/errorCapture.ts).
//
// Never throws, and never logs a payload: telemetry must not become an error surface, and the one
// thing logged on a failure is the build and an error code. A missing table (PGRST205 — deploys
// ship before migrations) is expected until migration 0200 is applied and stays silent.

import { errorTableMissing, type ErrorEventRow } from './errorSample'
import { serviceRoleClient } from './supabaseService'

export async function storeErrorEvents(rows: ErrorEventRow[], build: string): Promise<void> {
  if (!rows.length) return
  try {
    const { error } = await serviceRoleClient().from('error_events').insert(rows)
    if (error && !errorTableMissing(error)) console.warn('[errors] could not store a report', { build, code: error.code })
  } catch (err) {
    console.warn('[errors] could not store a report', { build, error: (err as Error).name })
  }
}
