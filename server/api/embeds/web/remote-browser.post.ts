import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { startRemoteBrowserEmbed } from '../../../utils/webEmbeds'

interface Body {
  url?: string
  viewport?: {
    width?: number
    height?: number
  }
  browserbase?: {
    apiKey?: string
    projectId?: string
  }
}

function remoteBrowserConfig(body: Body | null | undefined) {
  const runtime = useRuntimeConfig()
  const userBrowserbaseKey = body?.browserbase?.apiKey?.trim() ?? ''
  const userBrowserbaseProjectId = body?.browserbase?.projectId?.trim() ?? ''
  return {
    endpoint: runtime.browserAgentEndpoint || process.env.NEXOW_BROWSER_AGENT_ENDPOINT || '',
    apiKey: runtime.browserAgentKey || process.env.NEXOW_BROWSER_AGENT_KEY || '',
    provider: runtime.browserAgentProvider || process.env.NEXOW_BROWSER_AGENT_PROVIDER || undefined,
    browserbaseApiKey: userBrowserbaseKey || runtime.browserbaseApiKey || process.env.BROWSERBASE_API_KEY || '',
    browserbaseProjectId: userBrowserbaseProjectId || runtime.browserbaseProjectId || process.env.BROWSERBASE_PROJECT_ID || '',
    viewport: body?.viewport
  }
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to use remote browser' })

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return await startRemoteBrowserEmbed(body?.url, remoteBrowserConfig(body))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Remote browser failed'
    throw createError({
      statusCode: message === 'Remote browser is not configured' ? 503 : 400,
      statusMessage: message
    })
  }
})
