// Persistence seam for community bug reports.
//
// `recordBugReport` is the single place that owns persistence: it inserts the
// report into `public.app_bug_reports` (migration 0199) with the service role, and
// falls back to the `[bug-report]` log line when that write cannot happen (table
// not migrated yet, no service key, any insert error) — the report is never lost
// and the route never 5xxs over storage. Keep it returning the record (with id +
// receivedAt) so the route can echo a reference back.

import { clipHeader, isoTime, persistOrLog, storableRow } from './inboundStore'

export interface BugReportInput {
  title: string
  description: string
  /** App version the report was filed from, or null if unknown. Always sent
   *  (independent of the diagnostics opt-in) since it's the single most useful
   *  field for triage. */
  version: string | null
  /** Opt-in client diagnostics (browser, URL) as a plain string, or null when
   *  the user declined to include them. */
  diagnostics: string | null
}

export interface BugReport extends BugReportInput {
  id: string
  /** Epoch ms the server accepted the report. */
  receivedAt: number
  /** Coarse provenance for abuse triage; never shown to the user. */
  userAgent: string | null
}

export interface RecordBugReportOptions {
  /** Injected by the route so this stays pure/testable (no Date.now/crypto here). */
  id: string
  receivedAt: number
  userAgent?: string | null
}

/** The `app_bug_reports` row for a report (column names per migration 0199). */
export function bugReportRow(report: BugReport) {
  return storableRow({
    id: report.id,
    received_at: isoTime(report.receivedAt),
    title: report.title,
    description: report.description,
    version: report.version,
    diagnostics: report.diagnostics,
    user_agent: clipHeader(report.userAgent),
  })
}

export async function recordBugReport(input: BugReportInput, opts: RecordBugReportOptions): Promise<BugReport> {
  const report: BugReport = {
    id: opts.id,
    receivedAt: opts.receivedAt,
    userAgent: opts.userAgent ?? null,
    ...input
  }

  await persistOrLog('bug-report', report, (db) => db.from('app_bug_reports').insert(bugReportRow(report)))

  return report
}
