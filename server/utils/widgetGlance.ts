// Store the glance a widget published (ctx.glance.set) for its owner's native
// home screen widgets. See app/native/glanceContract.ts for the shape.
//
// One `glance` doc per widget in user_docs, doc_id = the widget id, the same
// keying as `state` and `thumbnail`. RLS already limits user_docs to its owner,
// so the mobile app reads it with its own session and nothing new is exposed.
//
// Three rules live here, not in the callers:
//   1. Only the OWNER's widget gets a glance. A viewer of someone else's public
//      widget runs the same code; their ctx.glance.set must not write into an
//      account they don't own, nor create a doc for a widget they don't have.
//   2. A repeat is not a write. Widgets call set() on every render; storing an
//      identical payload would churn updated_at and, later, wake phones.
//   3. Validation happens on the server, whatever the host already did.

import { createError } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { normalizeGlance, sameGlance, type Glance } from '~/native/glanceContract'

type Db = SupabaseClient<Database>

export const GLANCE_COLLECTION = 'glance'

export interface GlanceWriteResult {
  /** False when the payload matched what was stored (or there was nothing to clear). */
  changed: boolean
  glance: Glance | null
}

async function ownsWidget(db: Db, userId: string, widgetId: string): Promise<boolean> {
  const { data, error } = await db
    .from('user_docs')
    .select('doc_id')
    .eq('user_id', userId)
    .eq('collection', 'widget')
    .eq('doc_id', widgetId)
    .eq('deleted', false)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Widget lookup failed: ${error.message}` })
  return !!data
}

async function readStoredGlance(db: Db, userId: string, widgetId: string): Promise<Glance | null> {
  const { data, error } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', GLANCE_COLLECTION)
    .eq('doc_id', widgetId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Glance read failed: ${error.message}` })
  const row = data as { data: unknown, deleted: boolean } | null
  if (!row || row.deleted || !row.data || typeof row.data !== 'object') return null
  return row.data as Glance
}

/**
 * Validate [input] and store it as [widgetId]'s glance, or clear it when
 * [input] is null. Throws 400 on a payload no template can draw and 404 when
 * the caller does not own the widget.
 */
export async function writeWidgetGlance(
  db: Db,
  userId: string,
  widgetId: string,
  input: unknown,
  now: number = Date.now()
): Promise<GlanceWriteResult> {
  let glance: Glance | null = null
  if (input !== null) {
    const result = normalizeGlance(input, now)
    if (!result.ok) throw createError({ statusCode: 400, statusMessage: result.error })
    glance = result.glance
  }

  if (!(await ownsWidget(db, userId, widgetId))) {
    throw createError({ statusCode: 404, statusMessage: 'Widget not found' })
  }

  const stored = await readStoredGlance(db, userId, widgetId)
  if (glance === null ? stored === null : sameGlance(stored, glance)) {
    return { changed: false, glance: stored }
  }

  const { error } = await db.from('user_docs').upsert({
    user_id: userId,
    collection: GLANCE_COLLECTION,
    doc_id: widgetId,
    data: glance,
    deleted: glance === null,
    origin: 'glance'
  } as never)
  if (error) throw createError({ statusCode: 500, statusMessage: `Glance write failed: ${error.message}` })
  return { changed: true, glance }
}
