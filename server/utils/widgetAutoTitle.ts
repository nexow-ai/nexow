// Server-side naming of a widget whose FIRST version was built with nobody watching.
//
// A connected client names a new widget itself, beside the build turn: the web's
// PromptChat and the mobile app both call /api/widgets/title on the first message.
// A build the server finishes on its own — the tab was closed, the phone locked or
// the app killed mid-turn — never got that call answered anywhere, so the widget
// landed named after its raw prompt. This gives that path the same title, from the
// same contract (titleContract.ts), filed where both clients read a head's name:
// `meta.title` (server/utils/widgetEmbed.ts titleFromHead, the mobile library, and
// 0156's accept_widget_share).
//
// A NAME ALREADY THERE IS NEVER REPLACED. The write is a compare-and-set: it only
// lands on the exact head row it read (same `updated_at`, still unnamed), so a rename
// made in the meantime — on any device — wins, and so does a title a client filed
// first. A model failure writes nothing: a prompt-derived name stays a display
// fallback in each client instead of being frozen in as the widget's name.

import Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import { NAME_AND_ICON_MAX_TOKENS, NAME_AND_ICON_SYSTEM_PROMPT, TITLE_MODEL, parseNameAndIconStrict } from '../../app/codegen/titleContract'
import type { WidgetIconPending } from '../../app/widgets/iconChoice'
import { usageFromMessage, zeroUsage } from '../../app/codegen/usage'
import { openCreditGateForUser, estimateTokens } from './billing/credits'

type Db = SupabaseClient<Database>

/** The same budget the client-side title call gets (see generateTitle). */
export const SERVER_TITLE_TIMEOUT_MS = 15_000

/** Longest prompt sent for naming; the subject is always in the first lines. */
const PROMPT_CAP = 2000

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

/** Does this head already carry a name, in any rung of the ladder clients read? */
export function headHasTitle(head: unknown): boolean {
  if (!head || typeof head !== 'object') return false
  const h = head as Record<string, unknown>
  const meta = h.meta && typeof h.meta === 'object' ? (h.meta as Record<string, unknown>) : null
  return nonEmpty(h.title) || nonEmpty(meta?.title) || nonEmpty(meta?.name)
}

/** Does this head already carry an icon — chosen, or picked and waiting to be drawn? */
export function headHasIcon(head: unknown): boolean {
  if (!head || typeof head !== 'object') return false
  const h = head as Record<string, unknown>
  return !!h.icon || !!h.iconPending
}

/**
 * The head with [title] filed as its name — and, when it has no icon yet, [icon] parked as
 * `iconPending` for the next browser to draw (~/widgets/iconChoice) — or null when it already
 * has a name. A chosen icon is never replaced.
 */
export function withAutoTitle(
  head: Record<string, unknown>,
  title: string,
  icon?: Omit<WidgetIconPending, 'at'> | null,
  now = Date.now()
): Record<string, unknown> | null {
  if (headHasTitle(head)) return null
  const meta = head.meta && typeof head.meta === 'object' ? (head.meta as Record<string, unknown>) : {}
  return {
    ...head,
    meta: { ...meta, title },
    ...(icon && !headHasIcon(head) ? { iconPending: { ...icon, at: now } } : {})
  }
}

/** One title from the model, or '' when it gave nothing nameable. Injected in tests. */
export type TitleModelCall = (prompt: string, maxTokens: number, signal: AbortSignal) => Promise<Anthropic.Message>

function defaultModelCall(apiKey: string): TitleModelCall {
  const client = new Anthropic({ apiKey })
  return (prompt, maxTokens, signal) =>
    client.messages.create(
      {
        model: TITLE_MODEL,
        max_tokens: maxTokens,
        system: NAME_AND_ICON_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }]
      },
      { signal }
    )
}

function serverApiKey(): string | undefined {
  try {
    const config = useRuntimeConfig() as { anthropicApiKey?: string }
    if (config.anthropicApiKey) return config.anthropicApiKey
  } catch {
    // Outside a Nitro context (tests, scripts): fall through to the environment.
  }
  return process.env.NUXT_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY || undefined
}

/**
 * Ask the title model for a name, metered like /api/widgets/title. '' when there is
 * no key, no credits, no answer in time, or an answer that is not a title.
 */
export async function askTitleModel(
  payerId: string,
  prompt: string,
  call?: TitleModelCall
): Promise<string> {
  return (await askNameAndIcon(payerId, prompt, call)).title
}

/** The title and the icon choice from one model call (see NAME_AND_ICON_SYSTEM_PROMPT). */
export async function askNameAndIcon(
  payerId: string,
  prompt: string,
  call?: TitleModelCall,
  /** The widget being named: files the spend under it in its Stats tab. */
  widgetId?: string | null
): Promise<{ title: string; icon: Omit<WidgetIconPending, 'at'> | null }> {
  const none = { title: '', icon: null }
  const text = prompt.trim().slice(0, PROMPT_CAP)
  if (!text) return none
  const modelCall = call ?? (() => {
    const key = serverApiKey()
    return key ? defaultModelCall(key) : null
  })()
  if (!modelCall) return none

  const gate = await openCreditGateForUser(payerId, {
    model: TITLE_MODEL,
    maxTokens: NAME_AND_ICON_MAX_TOKENS,
    inputCap: estimateTokens(text.length + NAME_AND_ICON_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'title',
    route: 'task:widgets:title',
    ...(widgetId ? { activity: { widgetId, kind: 'auto-title' } } : {})
  })
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), SERVER_TITLE_TIMEOUT_MS)
  try {
    const message = await modelCall(text, gate.cappedMaxTokens, ac.signal)
    await gate.finish({ usage: usageFromMessage(message) ?? zeroUsage(), label: text })
    const raw = message.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('')
    // Strict (sanitizeTitle, not resolveWidgetTitle): a prompt-derived name must not be
    // written as the widget's name (see the header).
    return parseNameAndIconStrict(raw)
  } catch {
    await gate.finish({ usage: zeroUsage() }) // nothing spent → full refund
    return none
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Name a widget's head when it has no name yet. Best effort and never throws:
 * returns the title it filed, or null when it filed nothing.
 */
export async function nameUnnamedWidget(
  db: Db,
  args: { userId: string, payerId?: string | null, widgetId: string, prompt: string, call?: TitleModelCall }
): Promise<string | null> {
  try {
    const readHead = async () => {
      const { data, error } = await db
        .from('user_docs')
        .select('data, updated_at, deleted')
        .eq('user_id', args.userId)
        .eq('collection', 'widget')
        .eq('doc_id', args.widgetId)
        .maybeSingle()
      if (error || !data || data.deleted) return null
      const head = data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : null
      return head ? { head, updatedAt: data.updated_at as string } : null
    }

    const first = await readHead()
    if (!first || headHasTitle(first.head)) return null

    const { title, icon } = await askNameAndIcon(args.payerId ?? args.userId, args.prompt, args.call, args.widgetId)
    if (!title) return null

    // Two tries: a concurrent write that is NOT a name (a device acking the turn,
    // a thumbnail-driven touch) moves `updated_at` without naming the widget.
    let current: Awaited<ReturnType<typeof readHead>> = first
    for (let attempt = 0; attempt < 2 && current; attempt++) {
      const next = withAutoTitle(current.head, title, icon)
      if (!next) return null // named meanwhile — that name stands
      const { data, error } = await db
        .from('user_docs')
        .update({ data: next as unknown as Json, origin: 'server:widget-build' })
        .eq('user_id', args.userId)
        .eq('collection', 'widget')
        .eq('doc_id', args.widgetId)
        .eq('deleted', false)
        .eq('updated_at', current.updatedAt)
        .select('doc_id')
      if (error) return null
      if (Array.isArray(data) && data.length) return title
      current = await readHead()
    }
    return null
  } catch (err) {
    console.warn('[widget-build] auto-title skipped', err instanceof Error ? err.message : err)
    return null
  }
}
