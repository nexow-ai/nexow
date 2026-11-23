// The `messages` tool for a server run whose client cannot carry out the app group's
// browser calls (the mobile app's Kwami): Nexow direct messages and group chats,
// answered from the account's own rows.
//
// Everything goes through the user's OWN Supabase client (the request's session, RLS
// scoped) and the same RPCs the apps send with — send_direct_message (can_dm, rate
// guard) and send_dm_group_message (membership) — so the tool can never write where the
// user could not. A send parks the run on a confirmation (the run row's
// pending_confirm, answered by whichever device is awake, by voice or on screen); a
// declined or expired confirmation sends nothing.
//
// Result convention mirrors copilotServerTools: { content, isError?, meta? }.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { ToolResult } from '~/copilot/copilotAgentLoop'
import type { CopilotConfirmRequest } from '~/copilot/copilotTools'
import { matchByName, untrusted } from '~/copilot/appActions'

type Db = SupabaseClient<Database>

export interface MessagePerson {
  id: string
  username: string
  displayName: string
}

export interface MessageGroup {
  id: string
  title: string
}

export interface MessageLine {
  from: string
  body: string
  at: string
}

/** What the tool needs from the account. Injected so the flow is testable. */
export interface ServerMessagesDeps {
  /** Friends and people the user already has a conversation with. */
  contacts(): Promise<MessagePerson[]>
  /** Someone outside the contacts, by exact @username. */
  byUsername(username: string): Promise<MessagePerson | null>
  groups(): Promise<MessageGroup[]>
  /** Whether the server would let the user write to this person. */
  canDm(personId: string): Promise<boolean>
  /** The inbox, rendered: newest first. */
  inbox(limit: number): Promise<string>
  readDirect(person: MessagePerson, limit: number): Promise<MessageLine[]>
  readGroup(group: MessageGroup, limit: number): Promise<MessageLine[]>
  sendDirect(personId: string, text: string): Promise<void>
  sendGroup(groupId: string, text: string): Promise<void>
  waitForConfirm(toolUseId: string, request: CopilotConfirmRequest): Promise<boolean>
}

export const MESSAGE_TEXT_MAX = 4000

export function personLabel(p: MessagePerson): string {
  return p.displayName && p.displayName !== p.username ? `${p.displayName} (@${p.username})` : `@${p.username}`
}

async function resolvePerson(deps: ServerMessagesDeps, ref: string): Promise<MessagePerson> {
  const raw = ref.trim()
  const handle = raw.startsWith('@') ? raw.slice(1).toLowerCase() : null
  const contacts = await deps.contacts()
  if (handle) {
    const exact = contacts.find((p) => p.username.toLowerCase() === handle) ?? (await deps.byUsername(handle))
    if (exact) return exact
    throw new Error(`Nobody is @${handle} on Nexow.`)
  }
  const byHandle = contacts.filter((p) => p.username.toLowerCase() === raw.toLowerCase())
  const { hits } = matchByName(raw, contacts, (p) => p.displayName || p.username, (p) => p.id)
  const chosen = byHandle.length === 1 ? byHandle : hits
  if (chosen.length === 1) return chosen[0]!
  if (!chosen.length) {
    // A bare word may still be someone's exact username.
    const exact = await deps.byUsername(raw.toLowerCase())
    if (exact) return exact
    throw new Error(`None of the user's friends or conversations is called "${raw}". Ask for their @username.`)
  }
  const list = chosen.slice(0, 6).map(personLabel).join(', ')
  throw new Error(`Several people match "${raw}": ${list}. Ask which one (by @username).`)
}

function resolveGroup(groups: MessageGroup[], ref: string): MessageGroup {
  const { hits } = matchByName(ref, groups, (g) => g.title, (g) => g.id)
  if (hits.length === 1) return hits[0]!
  throw new Error(
    hits.length
      ? `Several group chats match "${ref}": ${hits.slice(0, 6).map((g) => `"${g.title}"`).join(', ')}. Ask which one.`
      : `The user has no group chat called "${ref}".`
  )
}

function renderLines(lines: MessageLine[]): string {
  if (!lines.length) return 'No messages yet.'
  return lines.map((l) => `${l.at.slice(0, 16).replace('T', ' ')} ${l.from}: ${l.body}`).join('\n')
}

function str(input: Record<string, unknown>, key: string, max: number): string {
  const v = input[key]
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

/** Carry out one `messages` call. */
export async function runServerMessagesTool(deps: ServerMessagesDeps, input: Record<string, unknown>, toolUseId: string): Promise<ToolResult> {
  const op = input.op
  if (op !== 'conversations' && op !== 'read' && op !== 'send') {
    if (op === 'open') return { content: 'Opening a conversation on screen is not available here — the user can open Messages in the app.', isError: true }
    return { content: 'messages needs op: conversations, read or send.', isError: true }
  }
  const limit = Math.max(1, Math.min(50, Math.round(Number(input.limit) || (op === 'conversations' ? 15 : 20))))
  if (op === 'conversations') return { content: untrusted(await deps.inbox(limit)) }

  const groupRef = str(input, 'group', 80)
  const peerRef = str(input, 'peer', 80)
  if (!groupRef && !peerRef) return { content: 'Say who (peer: "@username" or a name) or which group.', isError: true }

  if (groupRef) {
    const group = resolveGroup(await deps.groups(), groupRef)
    if (op === 'read') return { content: untrusted(renderLines(await deps.readGroup(group, limit))) }
    const text = str(input, 'text', MESSAGE_TEXT_MAX)
    if (!text) return { content: 'Say what to send.', isError: true }
    const ok = await deps.waitForConfirm(toolUseId, { kind: 'message', to: group.title, group: true, text })
    if (!ok) return { content: `Message not sent — the user declined sending it to the group "${group.title}". Do not retry.`, meta: { declined: true } }
    await deps.sendGroup(group.id, text)
    return { content: `Sent to the group "${group.title}": "${text}"`, meta: { group: group.id } }
  }

  const person = await resolvePerson(deps, peerRef)
  if (op === 'read') return { content: untrusted(renderLines(await deps.readDirect(person, limit))) }
  const text = str(input, 'text', MESSAGE_TEXT_MAX)
  if (!text) return { content: 'Say what to send.', isError: true }
  // Before asking: a yes to a message the server would refuse helps nobody.
  if (!(await deps.canDm(person.id))) {
    return { content: `${personLabel(person)} can't be messaged on Nexow: they don't follow the user (or one of them blocked the other).`, isError: true }
  }
  const ok = await deps.waitForConfirm(toolUseId, { kind: 'message', to: personLabel(person), text })
  if (!ok) return { content: `Message not sent — the user declined sending it to ${personLabel(person)}. Do not retry.`, meta: { declined: true } }
  await deps.sendDirect(person.id, text)
  return { content: `Sent to ${personLabel(person)}: "${text}"`, meta: { peer: person.username } }
}

// ───────────────────────────── Supabase ─────────────────────────────

function fail(what: string, error: { message?: string } | null): never {
  throw new Error(`${what}: ${error?.message ?? 'unknown error'}`)
}

/** The deps over the user's own client. `userId` is the session's user. */
export function supabaseMessagesDeps(db: Db, userId: string, waitForConfirm: ServerMessagesDeps['waitForConfirm']): ServerMessagesDeps {
  const peerOf = (r: { profile_a: string, profile_b: string }) => (r.profile_a === userId ? r.profile_b : r.profile_a)

  async function profiles(ids: string[]): Promise<Map<string, MessagePerson>> {
    const unique = [...new Set(ids)].filter(Boolean)
    if (!unique.length) return new Map()
    const { data, error } = await db.from('profiles').select('id, username, display_name').in('id', unique)
    if (error) fail('Could not read profiles', error)
    return new Map((data ?? []).map((p) => [p.id, { id: p.id, username: p.username ?? '', displayName: p.display_name ?? '' }]))
  }

  async function conversations(limit: number) {
    const { data, error } = await db
      .from('dm_conversations')
      .select('id, profile_a, profile_b, last_message_at, last_message_body, last_message_sender_id')
      .or(`profile_a.eq.${userId},profile_b.eq.${userId}`)
      .not('last_message_at', 'is', null)
      .order('last_message_at', { ascending: false })
      .limit(limit)
    if (error) fail('Could not read conversations', error)
    return data ?? []
  }

  return {
    async contacts() {
      const [friends, convs] = await Promise.all([
        db.from('profile_friends').select('profile_a, profile_b').or(`profile_a.eq.${userId},profile_b.eq.${userId}`).limit(500),
        conversations(100)
      ])
      if (friends.error) fail('Could not read friends', friends.error)
      const ids = [...(friends.data ?? []).map(peerOf), ...convs.map(peerOf)]
      const map = await profiles(ids)
      return [...map.values()].filter((p) => p.username)
    },

    async byUsername(username) {
      const { data, error } = await db.from('profiles').select('id, username, display_name').eq('username', username).maybeSingle()
      if (error) fail('Could not look the person up', error)
      return data && data.id !== userId ? { id: data.id, username: data.username ?? username, displayName: data.display_name ?? '' } : null
    },

    async groups() {
      const { data, error } = await db.from('dm_groups').select('id, title').order('last_message_at', { ascending: false }).limit(100)
      if (error) fail('Could not read group chats', error)
      return (data ?? []).map((g) => ({ id: g.id, title: g.title }))
    },

    async canDm(personId) {
      const { data, error } = await db.rpc('can_dm', { p_sender: userId, p_recipient: personId })
      if (error) fail('Could not check whether this person can be messaged', error)
      return data === true
    },

    async inbox(limit) {
      const [convs, groups] = await Promise.all([
        conversations(limit),
        db.from('dm_groups').select('id, title, last_message_at, last_message_preview').order('last_message_at', { ascending: false }).limit(limit)
      ])
      if (groups.error) fail('Could not read group chats', groups.error)
      const people = await profiles(convs.map(peerOf))
      const rows = [
        ...convs.map((c) => {
          const p = people.get(peerOf(c))
          const who = p ? personLabel(p) : 'someone'
          const mine = c.last_message_sender_id === userId ? 'you: ' : ''
          return { at: c.last_message_at ?? '', line: `- ${who} — ${mine}${c.last_message_body ?? ''}` }
        }),
        ...(groups.data ?? []).map((g) => ({ at: g.last_message_at, line: `- group "${g.title}" — ${g.last_message_preview ?? ''}` }))
      ]
      rows.sort((a, b) => b.at.localeCompare(a.at))
      return rows.length ? `Conversations, newest first:\n${rows.slice(0, limit).map((r) => r.line).join('\n')}` : 'No conversations yet.'
    },

    async readDirect(person, limit) {
      const a = userId < person.id ? userId : person.id
      const b = userId < person.id ? person.id : userId
      const { data: conv, error } = await db.from('dm_conversations').select('id').eq('profile_a', a).eq('profile_b', b).maybeSingle()
      if (error) fail('Could not read the conversation', error)
      if (!conv) return []
      const { data, error: msgError } = await db
        .from('dm_messages')
        .select('sender_id, body, created_at, deleted_at')
        .eq('conversation_id', conv.id)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (msgError) fail('Could not read the messages', msgError)
      return (data ?? [])
        .filter((m) => !m.deleted_at)
        .reverse()
        .map((m) => ({ from: m.sender_id === userId ? 'you' : personLabel(person), body: m.body, at: m.created_at }))
    },

    async readGroup(group, limit) {
      const { data, error } = await db
        .from('dm_group_messages')
        .select('sender_id, body, created_at')
        .eq('group_id', group.id)
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) fail('Could not read the group chat', error)
      const rows = (data ?? []).reverse()
      const people = await profiles(rows.map((m) => m.sender_id))
      return rows.map((m) => {
        const p = people.get(m.sender_id)
        return { from: m.sender_id === userId ? 'you' : p ? personLabel(p) : 'someone', body: m.body, at: m.created_at }
      })
    },

    async sendDirect(personId, text) {
      const { error } = await db.rpc('send_direct_message', { p_recipient: personId, p_body: text })
      if (error) fail('Message not sent', error)
    },

    async sendGroup(groupId, text) {
      const { error } = await db.rpc('send_dm_group_message', { p_group: groupId, p_body: text })
      if (error) fail('Message not sent', error)
    },

    waitForConfirm
  }
}
