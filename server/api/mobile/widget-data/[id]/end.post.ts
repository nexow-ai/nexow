import { mobileDataClient, mobileDataRpc, mobileDataSessionId } from '~~/server/utils/mobileWidgetData'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { readWidgetEmbed } from '~~/server/utils/widgetEmbed'
import { dataRpc, type DataSessionInfo, type DataEndSnapshot } from '~/widgets/dataCollab/contracts'
import { dataSourceOf } from '~/widgets/dataCollab/source'
import { versionFiles } from '~/widgets/files'

export default defineEventHandler(async event => {
  const id = mobileDataSessionId(event)
  const { userId, client } = await mobileDataClient(event)
  const body = await readBody<Record<string, unknown> | null>(event)
  const backupTitle = typeof body?.backupTitle === 'string' ? Array.from(body.backupTitle.trim()).slice(0, 120).join('') : null
  let sourceMatches = false
  let revision: Record<string, unknown> | null = null
  try {
    const info = await dataRpc<DataSessionInfo>(client, 'widget_data_info', { p_session: id })
    if (info.ownerId !== userId) throw createError({ statusCode: 403, statusMessage: 'Only the owner can end sharing' })
    if (info.widgetId) {
      const current = await readWidgetEmbed(serviceRoleClient(), userId, info.widgetId, true)
      if (current) {
        revision = { ...current.sourceRevision, source: { code: current.code, files: current.files ?? null } }
        try {
          const normalize = (source: typeof info.source) => versionFiles(dataSourceOf(source)).map(file => [file.path, file.code]).sort((a,b) => a[0]!.localeCompare(b[0]!))
          sourceMatches = JSON.stringify(normalize(current)) === JSON.stringify(normalize(info.source))
        } catch { /* Changed/incompatible private code must retain both versions. */ }
      }
    }
  } catch (error) {
    // An already ended share can be retried only through the owner-only atomic
    // endpoint, which returns its retained snapshot without rewriting data.
    if (!(error instanceof Error) || !error.message.includes('access_revoked')) throw error
  }
  return mobileDataRpc<DataEndSnapshot & { backupWidgetId: string | null }>(client, 'widget_data_end_native', { p_session: id, p_source_matches: sourceMatches, p_backup_title: backupTitle, p_revision: revision })
})
