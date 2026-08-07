// Record a confirmed PWA install (Settings → This device → Install App).
//
// Called once per install event, when the client sees $pwa.isPWAInstalled flip to
// true — vite-pwa only does that on the browser's own 'appinstalled' event, so a
// row here means the OS actually registered the install, not just a button click.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const userId = authUserId(user)

  const body = await readBody<{ platform?: unknown; userAgent?: unknown }>(event)
  const platform = typeof body?.platform === 'string' ? body.platform.slice(0, 64) : null
  const userAgent = typeof body?.userAgent === 'string' ? body.userAgent.slice(0, 256) : null

  const supabase = serviceRoleClient()
  const { error } = await supabase.from('user_pwa_installs').insert({ user_id: userId, platform, user_agent: userAgent })

  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not record the install' })
  return { ok: true }
})
