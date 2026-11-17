// WhatsApp Fast Connector — Nexow server side. The socket lives in workers/whatsapp (a
// Cloudflare Container); this module forwards link/send operations to it with a shared
// secret and READS the chats/messages it stores (service role, server-only tables).
// Chat reads never touch the worker, so they work while the phone is offline.

import { createError, type H3Event } from 'h3'
import { serviceRoleClient } from './supabaseService'
import { readEventEnv } from './runtimeEnv'

export type WhatsappLinkStatus = 'idle' | 'connecting' | 'qr' | 'open' | 'expired'

export interface WhatsappChatRow {
  waId: string
  name: string
  isGroup: boolean
  lastMessageAt: string | null
  lastPreview: string
}

export interface WhatsappMessageRow {
  id: string
  waId: string
  fromMe: boolean
  author: string
  authorName: string
  type: string
  body: string
  status: string | null
  sentAt: string
}

function workerConfig(event: H3Event): { url: string; secret: string } {
  const rc = useRuntimeConfig(event) as unknown as { whatsappWorkerUrl?: string; whatsappWorkerSecret?: string }
  const url = (readEventEnv(event, 'NUXT_WHATSAPP_WORKER_URL') || rc.whatsappWorkerUrl || '').replace(/\/+$/, '')
  const secret = readEventEnv(event, 'NUXT_WHATSAPP_WORKER_SECRET') || rc.whatsappWorkerSecret || ''
  if (!url || !secret) throw createError({ statusCode: 503, statusMessage: 'WhatsApp linking is not available on this deployment' })
  return { url, secret }
}

/** One operation on the worker. The worker's own status code and message pass through. */
export async function viaWhatsappWorker<T>(event: H3Event, op: string, body: Record<string, unknown>): Promise<T> {
  const { url, secret } = workerConfig(event)
  try {
    return (await $fetch<unknown>(`${url}/op`, {
      method: 'POST',
      headers: { 'x-worker-secret': secret },
      body: { op, ...body },
      timeout: 20_000
    })) as T
  } catch (e) {
    const err = e as { statusCode?: number; data?: { error?: string } }
    throw createError({ statusCode: err.statusCode ?? 502, statusMessage: err.data?.error ?? 'The WhatsApp worker is not responding' })
  }
}

export async function whatsappLink(userId: string): Promise<{ linked: boolean; phone: string; name: string }> {
  const { data } = await serviceRoleClient().from('whatsapp_links').select('phone, name').eq('user_id', userId).maybeSingle()
  return { linked: !!data, phone: data?.phone ?? '', name: data?.name ?? '' }
}

export async function listWhatsappChats(userId: string, limit = 30, q?: string): Promise<WhatsappChatRow[]> {
  let query = serviceRoleClient().from('whatsapp_chats')
    .select('wa_id, name, is_group, last_message_at, last_preview')
    .eq('user_id', userId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(Math.min(Math.max(Math.floor(limit), 1), 100))
  if (q) {
    // Match the name or the number; strip characters that carry meaning in a PostgREST or() filter.
    const term = q.replace(/[,()%*\\]/g, ' ').trim().slice(0, 60)
    if (term) query = query.or(`name.ilike.%${term}%,wa_id.ilike.%${term}%`)
  }
  const { data, error } = await query
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read chats' })
  return (data ?? []).map((r) => ({ waId: r.wa_id, name: r.name, isGroup: r.is_group, lastMessageAt: r.last_message_at, lastPreview: r.last_preview }))
}

/** Newest messages of one chat, returned oldest-first. */
export async function listWhatsappMessages(userId: string, waId: string, limit = 50, before?: string): Promise<WhatsappMessageRow[]> {
  let query = serviceRoleClient().from('whatsapp_messages')
    .select('id, wa_id, from_me, author, author_name, type, body, status, sent_at')
    .eq('user_id', userId).eq('wa_id', waId)
    .order('sent_at', { ascending: false })
    .limit(Math.min(Math.max(Math.floor(limit), 1), 200))
  if (before) query = query.lt('sent_at', before)
  const { data, error } = await query
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read messages' })
  return (data ?? []).reverse().map((r) => ({
    id: String(r.id), waId: r.wa_id, fromMe: r.from_me, author: r.author, authorName: r.author_name,
    type: r.type, body: r.body, status: r.status, sentAt: r.sent_at
  }))
}

/** A chat id is a phone number (digits) or a group id (digits and '-'). */
export function whatsappChatId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\d-]{5,40}$/.test(value)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid chat id' })
  }
  return value
}
