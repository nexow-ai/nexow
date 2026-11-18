// Ring a callee's other devices: a push the moment a call starts (the minute-cadence outbox is too
// slow for a 45 s ring, so this goes out directly). Best effort — never fails the call, and only
// for a call that is actually new and still ringing. Honors the callee's `messages` preference.

import type { H3Event } from 'h3'
import { pushToUser } from './pushSender'
import { serviceRoleClient } from './supabaseService'
import { afterResponse } from './webBrowserMemory'

export function ringCalleesByPush(event: H3Event, started: unknown, callerId: string): void {
  const r = (started && typeof started === 'object' ? started : {}) as { id?: unknown, status?: unknown, media?: unknown, existing?: unknown }
  if (typeof r.id !== 'string' || r.status !== 'ringing' || r.existing === true) return
  const callId = r.id
  const video = r.media === 'video'
  void afterResponse(event, async () => {
    const db = serviceRoleClient()
    const [{ data: invited }, { data: caller }] = await Promise.all([
      db.from('call_participants').select('user_id').eq('call_id', callId).eq('state', 'invited'),
      db.from('profiles').select('display_name, username').eq('id', callerId).maybeSingle()
    ])
    const name = caller?.display_name || caller?.username || 'Someone'
    for (const p of invited ?? []) {
      await pushToUser(db, p.user_id, {
        title: video ? `${name} is video calling you` : `${name} is calling you`,
        topic: 'messages',
        category: 'messages',
        tag: `nexow-call-${callId}`,
        url: `/?account=messages&call=${callId}`,
        data: { callId, kind: 'call', media: video ? 'video' : 'audio' }
      }, event)
    }
  })
}
