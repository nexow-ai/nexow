// What the socket persists: the chats and messages Nexow serves. Server-only tables
// (service role) — see supabase/migrations/20261117100000_whatsapp_connector.sql.

import type { SupabaseClient } from '@supabase/supabase-js'
import { chunks } from './authState.ts'
import type { ParsedMessage } from './parse.ts'

const log = (what: string) => (err: unknown) => console.error(`[whatsapp] ${what} failed`, err)

/** Stores messages and bumps their chats (newest preview wins). Idempotent on (user_id, wamid):
 *  our own sends are stored before sending, so the echo upserts onto the same row. */
export async function storeMessages(db: SupabaseClient, userId: string, messages: ParsedMessage[]) {
  if (!messages.length) return
  for (const part of chunks(messages, 200)) {
    const { error } = await db.from('whatsapp_messages').upsert(
      part.map((m) => ({
        user_id: userId, wa_id: m.waId, wamid: m.wamid, from_me: m.fromMe, author: m.author, author_name: m.authorName,
        type: m.type, body: m.body, sent_at: m.sentAt, ...(m.fromMe ? { status: 'sent' } : {})
      })),
      { onConflict: 'user_id,wamid', ignoreDuplicates: true }
    )
    if (error) log('storing messages')(error.message)
  }
  // One chat row per wa_id, from its newest message in this batch.
  const newest = new Map<string, ParsedMessage>()
  for (const m of messages) {
    const cur = newest.get(m.waId)
    if (!cur || m.sentAt > cur.sentAt) newest.set(m.waId, m)
  }
  for (const m of newest.values()) {
    const { data: row } = await db.from('whatsapp_chats').select('last_message_at, name').eq('user_id', userId).eq('wa_id', m.waId).maybeSingle()
    const newer = !row?.last_message_at || Date.parse(m.sentAt) >= Date.parse(row.last_message_at)
    const patch: Record<string, unknown> = { user_id: userId, wa_id: m.waId, is_group: m.isGroup }
    if (newer) Object.assign(patch, { last_message_at: m.sentAt, last_preview: m.body.slice(0, 160) })
    // A direct chat's name comes from the contact's push name; never overwrite a better one with ''.
    if (m.chatName && !row?.name) patch.name = m.chatName
    const { error } = await db.from('whatsapp_chats').upsert(patch, { onConflict: 'user_id,wa_id' })
    if (error) log('storing chat')(error.message)
  }
}

export async function storeNames(db: SupabaseClient, userId: string, names: { waId: string; isGroup: boolean; name: string }[]) {
  for (const part of chunks(names.filter((n) => n.name), 200)) {
    const { error } = await db.from('whatsapp_chats').upsert(
      part.map((n) => ({ user_id: userId, wa_id: n.waId, is_group: n.isGroup, name: n.name })),
      { onConflict: 'user_id,wa_id' }
    )
    if (error) log('storing names')(error.message)
  }
}

export async function storeTicks(db: SupabaseClient, userId: string, ticks: { wamid: string; status: string }[]) {
  for (const t of ticks) {
    await db.from('whatsapp_messages').update({ status: t.status }).eq('user_id', userId).eq('wamid', t.wamid).eq('from_me', true)
  }
}

export async function saveLink(db: SupabaseClient, userId: string, phone: string, name: string) {
  const { error } = await db.from('whatsapp_links').upsert({ user_id: userId, phone, name, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
  if (error) log('saving the link')(error.message)
}

/** Drops the stored device, link and (optionally) the chat history. */
export async function forgetLink(db: SupabaseClient, userId: string) {
  await db.from('whatsapp_web_keys').delete().eq('user_id', userId)
  await db.from('whatsapp_links').delete().eq('user_id', userId)
  await db.from('whatsapp_messages').delete().eq('user_id', userId)
  await db.from('whatsapp_chats').delete().eq('user_id', userId)
}
