import type { JwtPayload } from '@supabase/supabase-js'

/** Resolve the auth user id from JWT claims returned by serverSupabaseUser(). */
export function authUserId(user: JwtPayload): string {
  const id = user.sub ?? (user as { id?: string }).id
  if (!id) {
    throw createError({ statusCode: 401, statusMessage: 'Invalid session' })
  }
  return id
}
