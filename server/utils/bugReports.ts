// Persistence seam for community bug reports.
//
// There is no database yet, so a report is currently captured to the server log
// (and nothing leaves the host). `recordBugReport` is the single place that
// owns persistence: when the DB lands, swap the body of this function for the
// insert and every caller keeps working unchanged. Keep it returning the stored
// record (with id + receivedAt) so the route can echo a reference back.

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

export function recordBugReport(input: BugReportInput, opts: RecordBugReportOptions): BugReport {
  const report: BugReport = {
    id: opts.id,
    receivedAt: opts.receivedAt,
    userAgent: opts.userAgent ?? null,
    ...input
  }

  // TODO(db): replace this log with the persistent write once the store exists.
  // Until then the report is at least visible in the deployment's logs.
  console.info('[bug-report]', JSON.stringify(report))

  return report
}
