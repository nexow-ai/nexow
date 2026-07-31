// SSR payload of the /<username>/d/<slug> shared-dashboard page. Public by
// construction: a shared_screens row only exists because the owner explicitly
// published that screen, and its payload/widget_meta are sanitized at rest
// (0092 trigger). Service role bypasses RLS, so lookups filter explicitly by
// the resolved profile id — the public-profile endpoint pattern.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { PublicSharedScreenSnapshot } from '~/types/sharedScreens'

const USERNAME_RE = /^[a-z0-9_]{3,24}$/
const SLUG_RE = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/

export default defineEventHandler(async (event): Promise<PublicSharedScreenSnapshot> => {
  const username = String(getRouterParam(event, 'username') ?? '').replace(/^@/, '').trim().toLowerCase()
  const slug = String(getRouterParam(event, 'slug') ?? '').trim().toLowerCase()
  if (!USERNAME_RE.test(username) || !SLUG_RE.test(slug)) {
    throw createError({ statusCode: 404, statusMessage: 'Dashboard not found' })
  }

  const client = serverSupabaseServiceRole<Database>(event)
  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('*')
    .eq('username', username)
    .maybeSingle()
  if (profileError) {
    console.error('[nexow] shared screen profile lookup failed', profileError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load dashboard' })
  }
  if (!profile) return { profile: null, screen: null }

  // The profiles row carries internal columns (storage mode); normalize before
  // shipping the snapshot to the world.
  profile.storage_mode = 'cloud'

  const { data: row, error: rowError } = await client
    .from('shared_screens')
    .select('id, slug, title, payload, widget_meta, created_at, updated_at')
    .eq('profile_id', profile.id)
    .eq('slug', slug)
    .maybeSingle()
  if (rowError) {
    console.error('[nexow] shared screen lookup failed', rowError)
    throw createError({ statusCode: 500, statusMessage: 'Could not load dashboard' })
  }
  if (!row) return { profile, screen: null }

  return {
    profile,
    screen: {
      id: row.id,
      slug: row.slug,
      title: row.title,
      payload: row.payload,
      widgetMeta: row.widget_meta,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }
})
