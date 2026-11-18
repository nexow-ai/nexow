// WhatsApp link sockets (unofficial multi-device protocol, through Baileys): Nexow becomes
// one of the phone's "linked devices". One socket per user lives in THIS process (the
// container); its Signal keys live in public.whatsapp_web_keys and a lease in
// public.whatsapp_web_leases keeps a single process per device. Ported from LexDictum's
// server/whatsapp-web/socket.ts, trimmed to what Nexow serves: link/QR, chats, messages, send.

import { randomBytes, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Browsers, DisconnectReason, isJidGroup, isLidUser, isPnUser, jidDecode, makeCacheableSignalKeyStore, makeWASocket } from 'baileys'
import type { Contact, WAMessage, WASocket } from 'baileys'
import { dbAuthState } from './authState.ts'
import { parseMessage, type ParsedMessage } from './parse.ts'
import { forgetLink, saveLink, storeMessages, storeNames, storeTicks } from './store.ts'

export type LinkStatus = 'idle' | 'connecting' | 'qr' | 'open' | 'expired'
export interface LinkState { status: LinkStatus; qr: string | null }

interface Session { sock: WASocket; status: Exclude<LinkStatus, 'idle'>; qr: string | null; stopped: boolean; renew?: ReturnType<typeof setInterval> }

const sessions = new Map<string, Session>()
// Reconnects in a row that never opened: WhatsApp rejecting the device must not be hammered.
const failures = new Map<string, number>()
const MAX_FAILURES = 5
const retries = new Map<string, ReturnType<typeof setTimeout>>()

const OWNER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
const LEASE_SECONDS = 90
const RENEW_MS = 30_000

let db: SupabaseClient
export function initSockets(client: SupabaseClient) {
  db = client
}

async function claimLease(userId: string): Promise<boolean> {
  const { data, error } = await db.rpc('claim_whatsapp_web_lease', { p_user: userId, p_owner: OWNER, p_seconds: LEASE_SECONDS })
  if (error) throw new Error(error.message)
  return !!data
}

const log = (level: 'warn' | 'error') => (obj: unknown, msg?: string) => console[level]('[whatsapp]', msg ?? '', obj)
type ILogger = NonNullable<Parameters<typeof makeWASocket>[0]['logger']>
const logger: ILogger = { level: 'warn', child: () => logger, trace: () => {}, debug: () => {}, info: () => {}, warn: log('warn'), error: log('error') }
const report = (what: string) => (err: unknown) => console.error(`[whatsapp] ${what} failed`, err)

/** Gives LID-only chats their phone number, from the mappings WhatsApp sent. Drops chats it cannot place. */
async function resolveLids(sock: WASocket, messages: ParsedMessage[]): Promise<ParsedMessage[]> {
  const pn = async (lid: string) => {
    const found = await sock.signalRepository.lidMapping.getPNForLID(lid).catch(() => null)
    return found ? jidDecode(found)?.user : undefined
  }
  const out: ParsedMessage[] = []
  for (const m of messages) {
    if (!m.isGroup && isLidUser(m.chatJid)) {
      const number = await pn(m.chatJid)
      if (!number) continue
      Object.assign(m, { waId: number, chatJid: `${number}@s.whatsapp.net` })
    }
    if (m.isGroup && m.author && !/^\d+$/.test(m.author)) m.author = (await pn(`${m.author}@lid`)) ?? m.author
    out.push(m)
  }
  return out
}

function contactName(c: Partial<Contact>): { waId: string; isGroup: boolean; name: string } | null {
  const jid = isPnUser(c.id) || isJidGroup(c.id) ? c.id! : isPnUser(c.phoneNumber) ? c.phoneNumber! : undefined
  if (!jid) return null
  const name = c.name ?? c.notify ?? c.verifiedName ?? ''
  return name ? { waId: jidDecode(jid)!.user, isGroup: !!isJidGroup(jid), name } : null
}

const TICKS: Record<number, string> = { 0: 'failed', 2: 'sent', 3: 'delivered', 4: 'read', 5: 'read' }

/** Starts (or resumes) the user's linked device. A new link shows a QR until scanned. */
export async function startSession(userId: string): Promise<void> {
  const current = sessions.get(userId)
  if (current && current.status !== 'expired') return
  if (!await claimLease(userId)) {
    throw Object.assign(new Error('Another server holds this WhatsApp link. Try again in a couple of minutes.'), { status: 409 })
  }
  const { creds, keys, saveCreds } = await dbAuthState(db, userId)
  const sock = makeWASocket({
    auth: { creds, keys: makeCacheableSignalKeyStore(keys, logger) },
    logger,
    // WhatsApp closes the socket (428) before any QR when the client claims to be the Desktop app.
    browser: Browsers.macOS('Chrome'),
    markOnlineOnConnect: false,
    // Recent history arrives with the pairing; the full archive is not needed here.
    syncFullHistory: false
  })
  const session: Session = { sock, status: 'connecting', qr: null, stopped: false }
  sessions.set(userId, session)
  session.renew = setInterval(() => {
    // A database hiccup is not a lost lease: only another holder is.
    claimLease(userId).catch(() => true).then((held) => {
      if (held || session.stopped) return
      console.warn(`[whatsapp] ${userId}: another process holds this link now; closing the socket here`)
      stopSession(userId, session)
    })
  }, RENEW_MS)
  session.renew.unref?.()

  // One write at a time and in order; none once this socket stopped.
  let saving = Promise.resolve()
  sock.ev.on('creds.update', () => {
    saving = saving.then(() => (session.stopped ? undefined : saveCreds())).catch(report('saving creds'))
  })

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) Object.assign(session, { status: 'qr', qr })
    if (connection === 'open') {
      failures.delete(userId)
      Object.assign(session, { status: 'open', qr: null })
      const phone = jidDecode(sock.user?.id)?.user ?? ''
      await saveLink(db, userId, phone ? `+${phone}` : '', sock.user?.name ?? '')
      // Group names for the chat list.
      sock.groupFetchAllParticipating()
        .then((groups) => storeNames(db, userId, Object.values(groups).map((g) => ({ waId: jidDecode(g.id)!.user, isGroup: true, name: g.subject }))))
        .catch(report('listing groups'))
    }
    if (connection === 'close') {
      const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
      clearInterval(session.renew)
      if (session.stopped) return
      console.warn(`[whatsapp] ${userId}: connection closed (${code ?? 'no code'}: ${lastDisconnect?.error?.message ?? ''})`)
      if (code === DisconnectReason.loggedOut) {
        // Unlinked from the phone: forget the device.
        sessions.delete(userId)
        await forgetLink(db, userId)
      } else if (code === DisconnectReason.connectionReplaced) {
        console.warn(`[whatsapp] ${userId}: another server took over this WhatsApp link`)
        sessions.delete(userId)
      } else if (code !== DisconnectReason.restartRequired && (failures.get(userId) ?? 0) >= MAX_FAILURES) {
        console.warn(`[whatsapp] ${userId}: giving up after ${MAX_FAILURES} failed reconnects; scan a new QR`)
        failures.delete(userId)
        Object.assign(session, { status: 'expired', qr: null })
      } else if (creds.me || code === DisconnectReason.restartRequired) {
        // Linked (or just scanned, which always asks for a restart): reconnect.
        if (code !== DisconnectReason.restartRequired) failures.set(userId, (failures.get(userId) ?? 0) + 1)
        sessions.delete(userId)
        retries.set(userId, setTimeout(() => {
          retries.delete(userId)
          startSession(userId).catch(report('reconnect'))
        }, code === DisconnectReason.restartRequired ? 0 : 3000))
      } else {
        // Nobody scanned the QR in time.
        Object.assign(session, { status: 'expired', qr: null })
      }
    }
  })

  const ingest = async (messages: WAMessage[]) => {
    const parsed = await resolveLids(sock, messages.map(parseMessage).filter((m): m is ParsedMessage => m !== null))
    await storeMessages(db, userId, parsed.sort((a, b) => a.sentAt.localeCompare(b.sentAt)))
  }
  sock.ev.on('messaging-history.set', async ({ messages, contacts }) => {
    const named = contacts.map(contactName).filter((c) => c !== null)
    if (named.length) await storeNames(db, userId, named).catch(report('saving contacts'))
    await ingest(messages).catch(report('importing history'))
  })
  // 'notify' = arrived live; 'append' = queued during a disconnect (and our own sends): both stored.
  sock.ev.on('messages.upsert', ({ messages }) => { ingest(messages).catch(report('storing messages')) })
  const onContacts = (list: Partial<Contact>[]) => {
    const named = list.map(contactName).filter((c) => c !== null)
    if (named.length) storeNames(db, userId, named).catch(report('saving contacts'))
  }
  sock.ev.on('contacts.upsert', onContacts)
  sock.ev.on('contacts.update', onContacts)
  sock.ev.on('messages.update', (updates) => {
    const ticks = updates.filter((u) => u.key.fromMe && u.key.id && u.update.status != null && TICKS[u.update.status])
      .map((u) => ({ wamid: u.key.id!, status: TICKS[u.update.status!]! }))
    if (ticks.length) storeTicks(db, userId, ticks).catch(report('saving ticks'))
  })
}

function stopSession(userId: string, session: Session) {
  session.stopped = true
  clearInterval(session.renew)
  session.sock.end(undefined)
  if (sessions.get(userId) === session) sessions.delete(userId)
}

export function linkState(userId: string): LinkState {
  const s = sessions.get(userId)
  return s ? { status: s.status, qr: s.qr } : { status: 'idle', qr: null }
}

export async function requestLink(userId: string): Promise<LinkState> {
  await startSession(userId)
  return linkState(userId)
}

/** Sends a text message into an EXISTING chat. The message row is stored first with the id we
 *  choose, so WhatsApp's echo upserts onto it (idempotent on (user_id, wamid)). */
export async function sendText(userId: string, waId: string, text: string): Promise<{ wamid: string }> {
  const session = sessions.get(userId)
  if (session?.status !== 'open') throw Object.assign(new Error('WhatsApp is not connected: open WhatsApp on the phone or scan the QR again'), { status: 503 })
  const { data: chat } = await db.from('whatsapp_chats').select('is_group').eq('user_id', userId).eq('wa_id', waId).maybeSingle()
  if (!chat) throw Object.assign(new Error('Unknown chat: messages can only be sent into existing chats'), { status: 404 })
  const jid = chat.is_group ? `${waId}@g.us` : `${waId}@s.whatsapp.net`
  const wamid = `3EB0${randomBytes(9).toString('hex').toUpperCase()}`
  await storeMessages(db, userId, [{
    waId, chatJid: jid, isGroup: !!chat.is_group, wamid, fromMe: true, author: '', authorName: '', chatName: '',
    type: 'text', body: text, sentAt: new Date().toISOString()
  }])
  await session.sock.sendMessage(jid, { text }, { messageId: wamid })
  return { wamid }
}

export async function logout(userId: string): Promise<void> {
  clearTimeout(retries.get(userId))
  retries.delete(userId)
  failures.delete(userId)
  const session = sessions.get(userId)
  sessions.delete(userId)
  if (session) {
    session.stopped = true
    clearInterval(session.renew)
    // Telling the phone only works on an open connection, and must not hang the request.
    if (session.status === 'open') await Promise.race([session.sock.logout(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {})
    session.sock.end(undefined)
  }
  await forgetLink(db, userId)
  await db.rpc('release_whatsapp_web_lease', { p_user: userId, p_owner: OWNER })
}

/** Reconnects every linked user at startup (a rollout or host move). */
export async function reconnectAll(): Promise<void> {
  const { data, error } = await db.from('whatsapp_links').select('user_id')
  if (error) return report('listing links')(error.message)
  for (const row of data ?? []) startSession(row.user_id).catch(report(`reconnecting ${row.user_id}`))
}

/** Closes every socket without unlinking and gives up their leases, so the next process takes over at once. */
export async function closeAll(): Promise<void> {
  const held = [...sessions.entries()]
  for (const [userId, session] of held) stopSession(userId, session)
  for (const timer of retries.values()) clearTimeout(timer)
  retries.clear()
  await Promise.all(held.map(([userId]) =>
    db.rpc('release_whatsapp_web_lease', { p_user: userId, p_owner: OWNER }).then(({ error }) => {
      if (error) console.error(`[whatsapp] releasing ${userId} failed:`, error.message)
    })
  ))
}
