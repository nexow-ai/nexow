// Composer state per widget: the prompts typed while a turn runs, build/plan mode, and
// local notes. Shared by every instance of useWidgetChat (the chat panel, the runtime
// host's auto-repair scope, the Docs tab, the links rebuild bar, the Copilot's tool
// deps) and surviving any of them unmounting. Module-level plain refs, so it needs no
// Nuxt app (the send() tests run bare).
//
// A leaf on purpose: the widget host asks "is a follow-up queued?" when a build lands,
// and reaching that through useWidgetChat would put the codegen client and the builder
// prompt in the boot bundle (see the lazy import in components/widgets/View.vue).

import { ref, type Ref } from 'vue'
import type { ChatMode } from '~/widgets/chatCommands'
import type { StagedAttachment } from '~/composables/widgets/useWidgetChatAttachments'

/** A prompt typed while a turn was running, waiting its turn. */
export interface QueuedPrompt {
  id: string
  text: string
  attachments?: StagedAttachment[]
  plan?: boolean
  mentionedFiles?: string[]
  at: number
}

/** A local, never-persisted line in the transcript (`/help`, `/cost`). */
export interface ChatNote {
  id: string
  kind: 'help' | 'cost' | 'info'
  text?: string
  at: number
}

/** Why the queue stopped draining on its own. The queue panel offers Resume. */
export interface QueueHold {
  /** 'failed': the turn before it ended in an error, so the prompts behind it (which
   *  usually build on it) wait instead of failing one after another — or spending credits
   *  against a broken widget. 'refused': the next turn could not start at all. */
  reason: 'failed' | 'refused'
  at: number
}

export interface ComposerState {
  queue: Ref<QueuedPrompt[]>
  mode: Ref<ChatMode>
  notes: Ref<ChatNote[]>
  /** A send() is running for this widget, from the first line on: assembling a turn's
   *  context can take seconds before the AI layer reports `generating`. */
  inFlight: Ref<boolean>
  /** The queued prompt being edited in place. The drain never sends it half-edited. */
  editingId: Ref<string | null>
  /** The queue is paused (see QueueHold); null = it drains whenever the builder is free. */
  hold: Ref<QueueHold | null>
  /** The failed reply the user chose to carry on past (Resume): the drain does not pause
   *  on that one again. */
  resumedPast: Ref<string | null>
}

const _composerState = new Map<string, ComposerState>()

export function composerState(widgetId: string): ComposerState {
  let state = _composerState.get(widgetId)
  if (!state) {
    state = {
      queue: ref([]),
      mode: ref<ChatMode>('build'),
      notes: ref([]),
      inFlight: ref(false),
      editingId: ref<string | null>(null),
      hold: ref<QueueHold | null>(null),
      resumedPast: ref<string | null>(null)
    }
    _composerState.set(widgetId, state)
  }
  return state
}

/** Prompts are waiting behind the running turn, so the conversation is not over. */
export function hasQueuedPrompts(widgetId: string): boolean {
  return (_composerState.get(widgetId)?.queue.value.length ?? 0) > 0
}
