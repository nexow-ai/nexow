// Community: receive a bug report from Settings → General.
//
// Unauthenticated by design (no auth yet), so it leans on the shared guard
// middleware for the per-IP rate limit and body-size cap (scope: 'community',
// see server/utils/requestGuards.ts) and validates field sizes here. Persistence
// is delegated to recordBugReport — a row in public.app_bug_reports (0199), or the
// log line when storage is unavailable.

import { randomUUID } from 'node:crypto'
import { validateReportBody } from '../../utils/requestGuards'
import { recordBugReport } from '../../utils/bugReports'

interface ReportBody {
  title?: string
  description?: string
  version?: string
  diagnostics?: string | null
}

export default defineEventHandler(async (event) => {
  const body = await readBody<ReportBody>(event)

  const title = (body?.title ?? '').trim()
  const description = (body?.description ?? '').trim()
  if (!title) throw createError({ statusCode: 400, statusMessage: 'Missing title' })
  if (!description) throw createError({ statusCode: 400, statusMessage: 'Missing description' })

  const violation = validateReportBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  const version = (body?.version ?? '').trim() || null
  const diagnostics = typeof body?.diagnostics === 'string' && body.diagnostics.trim()
    ? body.diagnostics.trim()
    : null

  const report = await recordBugReport(
    { title, description, version, diagnostics },
    {
      id: randomUUID(),
      receivedAt: Date.now(),
      userAgent: getRequestHeader(event, 'user-agent') ?? null
    }
  )

  return { ok: true, id: report.id }
})
