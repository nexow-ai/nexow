// @vitest-environment node
//
// The connected-app boundary, kept complete.
//
// A connected app (Claude, through the MCP connector at /mcp) holds an ordinary
// `authenticated` Supabase JWT with one extra claim, `client_id`. It works against
// PostgREST directly, not only through /mcp's reviewed tools, so the boundary that
// keeps it away from credentials and account control lives in three places:
//
//   1. Tables: restrictive "No connected apps" RLS on the credential and security
//      tables (0185).
//   2. SECURITY DEFINER RPCs: these run as their owner and bypass RLS, so one that
//      writes those tables, or wipes the account, must call
//      public.session_is_not_connected_app() itself (0189).
//   3. Nitro routes: a Bearer token is the mobile app's session everywhere except
//      /mcp, and every route that reads one goes through assertNotConnectedAppToken
//      (server/utils/widgetEmbed.ts).
//
// Each of these silently loses coverage when someone adds a new table, RPC or
// Bearer route. This file makes that a decision: everything new must be classified
// here, and a classification that contradicts the code fails.
//
// The RPC parser below matched the live database exactly on 2026-11-09 (the 78
// public SECURITY DEFINER functions `authenticated` may execute, read from pg_proc
// with has_function_privilege). Revoking EXECUTE from PUBLIC is enough on this
// project: it has no default function privileges for `authenticated`.

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = process.cwd()
const MIGRATIONS = join(ROOT, 'supabase', 'migrations')
const GUARD_FN = /\bsession_is_not_connected_app\s*\(/i

const migrationFiles = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort()
const migrations = migrationFiles.map(f => ({ file: f, sql: readFileSync(join(MIGRATIONS, f), 'utf8').replace(/--[^\n]*/g, '') }))

// ---- Migration parsing ------------------------------------------------------

interface DefinerFn {
  name: string
  definer: boolean
  trigger: boolean
  /** The latest body of each overload, keyed by argument count. */
  bodies: Map<number, string>
  file: string
}

function closeParen(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')' && --depth === 0) return i
  }
  return -1
}

const roleList = (list: string) => list.toLowerCase().split(',').map(r => r.trim())
const argCount = (args: string) => args.split(',').filter(a => a.trim()).length

/** Replays every migration in order: function definitions, `alter function … security`,
 *  drops, and EXECUTE grants and revokes for authenticated (directly or via PUBLIC). */
function replayFunctions() {
  const fns = new Map<string, DefinerFn>()
  const executable = new Map<string, boolean>()
  for (const { file, sql } of migrations) {
    const events: { at: number, run: () => void }[] = []
    for (const m of sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+(?:([a-z_]+)\.)?"?([a-z0-9_]+)"?\s*\(/gi)) {
      const schema = (m[1] ?? 'public').toLowerCase()
      const name = m[2]!.toLowerCase()
      const open = m.index! + m[0].length - 1
      const close = closeParen(sql, open)
      const rest = sql.slice(close + 1)
      const tag = /\bas\s+(\$[a-z_]*\$)/i.exec(rest)
      let header = rest
      let body = ''
      let trailer = ''
      if (tag) {
        header = rest.slice(0, tag.index)
        const start = tag.index + tag[0].length
        const end = rest.indexOf(tag[1]!, start)
        body = rest.slice(start, end)
        trailer = rest.slice(end + tag[1]!.length, rest.indexOf(';', end + tag[1]!.length))
      }
      const args = sql.slice(open + 1, close)
      events.push({
        at: m.index!,
        run: () => {
          // PostgREST exposes `public` only.
          if (schema !== 'public') return
          const fn = fns.get(name) ?? { name, definer: false, trigger: false, bodies: new Map(), file }
          fn.bodies.set(argCount(args), body)
          fn.definer = /security\s+definer/i.test(header + trailer)
          fn.trigger = /returns\s+(?:setof\s+)?(?:event_)?trigger\b/i.test(header)
          fn.file = file
          fns.set(name, fn)
        }
      })
    }
    for (const m of sql.matchAll(/alter\s+function\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\([^)]*\)([^;]*);/gi)) {
      const mode = /security\s+(definer|invoker)/i.exec(m[2]!)?.[1]?.toLowerCase()
      if (mode) events.push({ at: m.index!, run: () => { const fn = fns.get(m[1]!.toLowerCase()); if (fn) fn.definer = mode === 'definer' } })
    }
    for (const m of sql.matchAll(/drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)"?/gi)) {
      const name = m[1]!.toLowerCase()
      events.push({ at: m.index!, run: () => { fns.delete(name); executable.delete(name) } })
    }
    for (const m of sql.matchAll(/grant\s+(?:execute|all(?:\s+privileges)?)\s+on\s+function\s+(?:public\.)?"?([a-z0-9_]+)"?[^;]*?\bto\s+([^;]+);/gi)) {
      const roles = roleList(m[2]!)
      if (roles.includes('authenticated') || roles.includes('public')) events.push({ at: m.index!, run: () => executable.set(m[1]!.toLowerCase(), true) })
    }
    for (const m of sql.matchAll(/revoke\s+(?:execute|all(?:\s+privileges)?)\s+on\s+function\s+(?:public\.)?"?([a-z0-9_]+)"?[^;]*?\bfrom\s+([^;]+);/gi)) {
      const roles = roleList(m[2]!)
      if (roles.includes('authenticated') || roles.includes('public')) events.push({ at: m.index!, run: () => executable.set(m[1]!.toLowerCase(), false) })
    }
    for (const e of events.sort((a, b) => a.at - b.at)) e.run()
  }
  // A new function is executable by PUBLIC (so by authenticated) until revoked.
  return [...fns.values()].filter(f => f.definer && !f.trigger && executable.get(f.name) !== false)
}

/** Tables 0185 (and anything after it) puts behind "No connected apps". */
function guardedTables(): Set<string> {
  const out = new Set<string>()
  for (const { sql } of migrations) {
    // 0101's aal2 policies loop over a `guarded` array too: only a migration that creates
    // the "No connected apps" policy names connected-app tables.
    if (!/"No connected apps"/.test(sql)) continue
    for (const m of sql.matchAll(/guarded\s+text\[\]\s*:=\s*array\[([\s\S]*?)\]/gi)) {
      for (const t of m[1]!.matchAll(/'([a-z0-9_]+)'/gi)) out.add(t[1]!.toLowerCase())
    }
    // A literal table only: 0185's loop creates it `on public.%I`, named by the array above.
    for (const m of sql.matchAll(/create\s+policy\s+"No connected apps"\s+on\s+(?:public\.)?([a-z0-9_]+)(?=\s)/gi)) out.add(m[1]!.toLowerCase())
  }
  return out
}

/** Tables `authenticated` has no privilege on at all: the last word in the migrations
 *  is a revoke of everything, with no grant after it. */
function unreachableTables(): Set<string> {
  const state = new Map<string, boolean>()
  for (const { sql } of migrations) {
    const events: { at: number, table: string, reachable: boolean }[] = []
    for (const m of sql.matchAll(/revoke\s+all(?:\s+privileges)?\s+on\s+(?:table\s+)?(?:public\.)?([a-z0-9_]+)\s+from\s+([^;]+);/gi)) {
      if (roleList(m[2]!).includes('authenticated')) events.push({ at: m.index!, table: m[1]!.toLowerCase(), reachable: false })
    }
    for (const m of sql.matchAll(/grant\s+[^;]*?\bon\s+(?:table\s+)?(?:public\.)?([a-z0-9_]+)\s+to\s+([^;]+);/gi)) {
      if (roleList(m[2]!).includes('authenticated')) events.push({ at: m.index!, table: m[1]!.toLowerCase(), reachable: true })
    }
    for (const e of events.sort((a, b) => a.at - b.at)) state.set(e.table, e.reachable)
  }
  return new Set([...state].filter(([, reachable]) => !reachable).map(([t]) => t))
}

function createdTables(): Set<string> {
  const out = new Set<string>()
  for (const { sql } of migrations) {
    for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)"?\s*\(/gi)) out.add(m[1]!.toLowerCase())
  }
  return out
}

// ---- The ledger -------------------------------------------------------------

/**
 * Why a SECURITY DEFINER RPC is open to a connected app. These act on the caller's
 * own account the way the app does, with their own `auth.uid()` checks, and none of
 * them reads or writes credentials or account-security controls.
 */
const OPEN = {
  social: 'Community, chat rooms, posts and connection requests: what the user does in the app.',
  messages: 'Private messages. Open on purpose (decided 2026-11-09): an agent may work with the user\'s messages when the user asks it to.',
  marketplace: 'Browsing, installing and listing. Paying takes the user\'s wallet signature, which a token cannot give.',
  widgets: 'The user\'s own widgets (shares, builds, usage, rooms, published APIs and feeds): what the connector exists to drive.',
  collab: 'Live screen sessions the user owns or was invited to.',
  calls: 'Direct-message calls: ringing, answering and ending. Media runs client-side through LiveKit, which a token cannot join.',
  games: 'Game scores and boards.',
  themes: 'Installing and removing shared themes.',
  reads: 'Read-only answers about the caller (can they DM, can they see a post, their own MFA level and marketplace identity).',
  legacy: 'Retired snapshot sync, kept for old clients.'
} as const

type Exposure = 'guarded' | keyof typeof OPEN

/**
 * Every public SECURITY DEFINER function `authenticated` may execute. A new one fails
 * the test until it is listed here: 'guarded' if it touches credentials, account
 * security or destroys account data (then it must call session_is_not_connected_app()),
 * otherwise the OPEN reason that fits.
 */
const RPC_LEDGER: Record<string, Exposure> = {
  // Credentials and account destruction (0189).
  create_widget_api_token: 'guarded',
  revoke_widget_api_token: 'guarded',
  user_docs_wipe: 'guarded',

  answer_call: 'calls',
  call_status: 'calls',
  close_stale_calls: 'calls',
  decline_call: 'calls',
  end_call: 'calls',
  heartbeat_call: 'calls',
  leave_call: 'calls',
  set_call_kwami: 'calls',
  start_call: 'calls',

  accept_widget_share: 'widgets',
  ack_widget_build: 'widgets',
  cancel_widget_build: 'widgets',
  community_backfill_widget_thumbnail: 'widgets',
  disable_widget_api: 'widgets',
  disable_widget_data_feed: 'widgets',
  publish_widget_api: 'widgets',
  publish_widget_data_feed: 'widgets',
  record_widget_usage: 'widgets',
  share_widget_direct: 'widgets',
  start_byok_widget_build: 'widgets',
  widget_api_info: 'widgets',
  widget_app_info: 'widgets',
  widget_app_join: 'widgets',
  widget_data_feed_info: 'widgets',
  widget_room_configure: 'widgets',
  widget_room_delete: 'widgets',
  widget_room_info: 'widgets',
  widget_room_put: 'widgets',
  widget_usage_list: 'widgets',

  add_private_room_member: 'social',
  // Room moderation (0208): owner / moderator actions inside a community room, each
  // re-checked against the caller's rank — nothing touches credentials or account control.
  ban_chat_room_member: 'social',
  chat_room_open_reports: 'social',
  // Invite links to private rooms (0210): made by the room's moderators, redeemed by whoever
  // holds one — room access, not account credentials.
  chat_room_invite_preview: 'social',
  // Room live, round two (0211): schedules + RSVPs, the stage (raise a hand, invite, answer,
  // step down), stream reactions, and the Discover list of live rooms.
  // A live screen pinned to a room (0212): attach/detach (room moderator + session owner) and
  // the spectators' read-only snapshot — collab sessions the user owns, watched by a room.
  attach_room_screen: 'collab',
  detach_room_screen: 'collab',
  room_screen_docs: 'collab',
  room_screen_snapshot: 'collab',
  cancel_room_live_schedule: 'social',
  invite_to_live_stage: 'social',
  live_rooms_now: 'social',
  raise_live_hand: 'social',
  remove_from_live_stage: 'social',
  respond_live_stage: 'social',
  room_live_stage_role: 'social',
  schedule_room_live: 'social',
  send_live_reaction: 'social',
  set_room_live_rsvp: 'social',
  create_chat_room_invite: 'social',
  redeem_chat_room_invite: 'social',
  revoke_chat_room_invite: 'social',
  dismiss_chat_room_reports: 'social',
  // Editing your own room message within 15 minutes (0209).
  edit_chat_message: 'social',
  kick_chat_room_member: 'social',
  mute_chat_room_member: 'social',
  report_chat_room_content: 'social',
  set_chat_message_pinned: 'social',
  set_chat_room_member_role: 'social',
  set_chat_room_slow_mode: 'social',
  transfer_chat_room_ownership: 'social',
  unban_chat_room_member: 'social',
  unmute_chat_room_member: 'social',
  cancel_connection_request: 'social',
  community_live_config: 'social',
  create_chat_room: 'social',
  delete_chat_message: 'social',
  end_room_live: 'social',
  heartbeat_room_live: 'social',
  join_public_room: 'social',
  record_post_view: 'social',
  respond_connection_request: 'social',
  retry_nexow_reply: 'social',
  room_live_status: 'social',
  send_chat_message: 'social',
  send_connection_request: 'social',
  set_post_pinned: 'social',
  start_room_live: 'social',
  touch_room_presence: 'social',

  create_dm_group: 'messages',
  create_dm_group_event: 'messages',
  delete_direct_message: 'messages',
  delete_dm_group_message: 'messages',
  edit_direct_message: 'messages',
  edit_dm_group_message: 'messages',
  send_direct_message: 'messages',
  send_direct_message_media: 'messages',
  send_dm_group_message: 'messages',
  send_dm_group_message_media: 'messages',

  browse_marketplace_assets: 'marketplace',
  community_widget_import: 'marketplace',
  create_marketplace_order: 'marketplace',
  marketplace_asset_detail: 'marketplace',
  marketplace_asset_install: 'marketplace',
  marketplace_has_asset_access: 'marketplace',
  marketplace_royalties_earned: 'marketplace',
  marketplace_royalties_total: 'marketplace',
  // Widget store (20261122130000): rating an installed listing, and the catalogue read.
  rate_marketplace_asset: 'marketplace',
  widget_store_catalogue: 'marketplace',
  marketplace_royalty_chain: 'marketplace',
  publish_marketplace_asset: 'marketplace',
  record_asset_view: 'marketplace',

  collab_claim: 'collab',
  collab_docs_put: 'collab',
  collab_release: 'collab',
  collab_session_info: 'collab',
  end_collab_session: 'collab',
  leave_collab_session: 'collab',
  list_collab_sessions: 'collab',
  push_collab_layout: 'collab',
  remove_collab_member: 'collab',
  set_collab_role: 'collab',
  set_collab_settings: 'collab',

  game_scores_board: 'games',
  game_scores_me: 'games',
  game_scores_top: 'games',
  submit_game_score: 'games',

  install_shared_theme: 'themes',
  uninstall_shared_theme: 'themes',

  can_dm: 'reads',
  can_view_post: 'reads',
  my_marketplace_identity: 'reads',
  session_meets_mfa: 'reads',

  sync_push: 'legacy',
  // The public widget registry (0193): a person's own repos (register, push, chat,
  // pictures, hiding a fork of their own widget) and reads of the public tree. Code is
  // returned only under the same visibility + paywall check as any reader's.
  widget_repo_register: 'widgets',
  widget_repo_push: 'widgets',
  widget_repo_push_chat: 'widgets',
  widget_repo_set_thumb: 'widgets',
  widget_repo_hide_fork: 'widgets',
  widget_repo_tree: 'reads',
  widget_repo_commits: 'reads',
  widget_repo_checkout: 'marketplace',
}

/** A table whose name says it holds credentials or security state. */
const SENSITIVE_TABLE = /secret|token|credential|recovery|mfa|security|device|push_sub|ip_block|api_key|vault|ticket|password/

/** Sensitive-named tables a connected app can reach but that hold nothing secret. */
const SENSITIVE_TABLE_EXEMPT: Record<string, string> = {}

/** Nitro files that read the inbound Authorization header WITHOUT the connected-app
 *  check, and why that is safe. */
const BEARER_EXEMPT: Record<string, string> = {
  'server/utils/mcp/auth.ts': 'The MCP endpoint itself: the one place connected-app tokens are accepted.',
  'server/routes/[username]/api/widgets/[slug]/[controller]/[endpoint].ts': 'Accepts nxw_ API tokens only; any other Bearer falls back to the cookie session (serverSupabaseUser reads cookies), so a JWT is never an identity here.',
  'server/routes/[username]/apps/[slug]/[...path].ts': 'Accepts nxw_ API tokens only; any other Bearer falls back to the cookie session (serverSupabaseUser reads cookies), so a JWT is never an identity here.',
  'server/api/calls/livekit-webhook.post.ts': 'Machine endpoint: the Bearer is LiveKit\'s signed webhook JWT (verified against the API secret and body hash), not a user token.',
  'server/api/account/delete.post.ts': 'Reads the header only to label the surface (web or mobile); the caller is resolved through requestUser, which is guarded.'
}

/** Calls that put a request through the connected-app check. */
const GUARDED_BEARER = /assertNotConnectedAppToken|requireBearerToken|userIdFromBearerToken|\bbearerOf\(/

/** An INBOUND Authorization read (setting the header on an outgoing request is fine). */
const READS_AUTHORIZATION = /getRequestHeader\(\s*\w+\s*,\s*['"]authorization['"]|getHeader\(\s*\w+\s*,\s*['"]authorization['"]|headers\??\.get\(\s*['"]authorization['"]|getRequestHeaders\([^)]*\)(?:\.authorization|\[\s*['"]authorization['"]\s*\])|req\.headers(?:\.authorization|\[\s*['"]authorization['"]\s*\])/i

function serverFiles(dir = join(ROOT, 'server')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return serverFiles(path)
    return /\.(ts|mjs|js)$/.test(name) ? [path] : []
  })
}

// ---- The checks -------------------------------------------------------------

const callable = replayFunctions()
const byName = new Map(callable.map(f => [f.name, f]))
const guarded = guardedTables()

describe('connected-app boundary: SECURITY DEFINER RPCs', () => {
  it('reads the migrations it checks', () => {
    // A parser that silently matched nothing would pass every check below.
    expect(migrations.length).toBeGreaterThan(150)
    expect(callable.length).toBeGreaterThan(50)
    expect(guarded.has('user_secrets')).toBe(true)
  })

  it('classifies every RPC a signed-in token can call', () => {
    const unclassified = callable.map(f => f.name).filter(n => !(n in RPC_LEDGER)).sort()
    expect(
      unclassified,
      'New SECURITY DEFINER function(s) callable by authenticated. Add each to RPC_LEDGER in this file: '
      + '\'guarded\' (and call public.session_is_not_connected_app() in its body) if it touches credentials, '
      + 'account security or wipes account data; otherwise the OPEN reason that fits.'
    ).toEqual([])
  })

  it('has no stale ledger entries', () => {
    const stale = Object.keys(RPC_LEDGER).filter(n => !byName.has(n)).sort()
    expect(stale, 'No longer a SECURITY DEFINER function authenticated can call: remove from RPC_LEDGER').toEqual([])
  })

  it('makes every guarded RPC refuse connected-app tokens in every overload', () => {
    const missing = Object.entries(RPC_LEDGER)
      .filter(([, exposure]) => exposure === 'guarded')
      .filter(([name]) => {
        const fn = byName.get(name)
        return !fn || [...fn.bodies.values()].some(body => !GUARD_FN.test(body))
      })
      .map(([name]) => name)
    expect(missing, 'Classified guarded but its latest definition does not call public.session_is_not_connected_app()').toEqual([])
  })

  it('never leaves an RPC that touches a guarded table open', () => {
    const leaks = callable
      .filter(f => RPC_LEDGER[f.name] !== 'guarded')
      .flatMap(f => [...guarded].filter(t => [...f.bodies.values()].some(b => new RegExp(`\\b${t}\\b`, 'i').test(b))).map(t => `${f.name} -> ${t}`))
    expect(leaks, 'A definer RPC bypasses the restrictive RLS on these tables: classify it guarded and add the check').toEqual([])
  })
})

describe('connected-app boundary: tables', () => {
  it('guards or locks away every table that holds credentials or security state', () => {
    const unreachable = unreachableTables()
    const exposed = [...createdTables()]
      .filter(t => SENSITIVE_TABLE.test(t))
      .filter(t => !guarded.has(t) && !unreachable.has(t) && !(t in SENSITIVE_TABLE_EXEMPT))
      .sort()
    expect(
      exposed,
      'Reachable by authenticated without the "No connected apps" policy. Add it to the guarded list (as 0185 does), '
      + 'revoke all from authenticated if only the server uses it, or list it in SENSITIVE_TABLE_EXEMPT with the reason.'
    ).toEqual([])
  })

  it('keeps 0185\'s guard on the credential tables', () => {
    for (const t of ['user_secrets', 'sync_credentials', 'widget_api_tokens', 'widget_app_secrets', 'user_mfa_recovery_codes', 'user_security_policy', 'user_devices']) {
      expect(guarded.has(t), `${t} lost its "No connected apps" policy`).toBe(true)
    }
  })
})

describe('connected-app boundary: Nitro Bearer routes', () => {
  it('sends every inbound Authorization read through the connected-app check', () => {
    const unguarded = serverFiles()
      .map(path => ({ rel: relative(ROOT, path), src: readFileSync(path, 'utf8') }))
      .filter(({ src }) => READS_AUTHORIZATION.test(src))
      .filter(({ rel, src }) => !GUARDED_BEARER.test(src) && !(rel in BEARER_EXEMPT))
      .map(({ rel }) => rel)
      .sort()
    expect(
      unguarded,
      'Reads a Bearer token without assertNotConnectedAppToken. Resolve the caller with requestUserId / requestLiveUserId / '
      + 'requestClient / requireBearerToken, or call assertNotConnectedAppToken, or list the file in BEARER_EXEMPT with the reason.'
    ).toEqual([])
  })

  it('has no stale Bearer exemptions', () => {
    const stale = Object.keys(BEARER_EXEMPT).filter((rel) => {
      try {
        return !READS_AUTHORIZATION.test(readFileSync(join(ROOT, rel), 'utf8'))
      } catch {
        return true
      }
    })
    expect(stale, 'No longer reads the Authorization header (or is gone): remove from BEARER_EXEMPT').toEqual([])
  })
})
