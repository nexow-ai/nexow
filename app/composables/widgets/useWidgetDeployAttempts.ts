// The deploy a builder commit started, per widget, for the chat's result card.
//
// The deployment row carries the outcome of any deploy that got as far as creating one. This
// covers what comes before it: a deploy on its way (the row's realtime event has not arrived,
// or there is no row yet), and a refusal that never reached a row at all, such as a tree the
// server will not accept or a plan's deployment cap. Those would otherwise leave nothing on
// screen to explain why the backend is not live.
//
// Module state rather than useState: written only from a tab's own commit, and read by code
// that also runs away from a component (an auto-repair turn).

import { ref } from 'vue'

export interface WidgetDeployAttempt {
  state: 'deploying' | 'refused' | 'settled'
  message?: string
  issues?: string[]
}

export interface WidgetApiPublishAttempt {
  state: 'publishing' | 'published' | 'refused'
  /** Endpoints published owner-only until the owner approves. */
  held?: string[]
  issues?: string[]
}

/** What the last build's automatic API publish did. */
export function useWidgetApiPublishAttempts() {
  return apiAttempts
}

const apiAttempts = ref<Record<string, WidgetApiPublishAttempt>>({})
const attempts = ref<Record<string, WidgetDeployAttempt>>({})

export function useWidgetDeployAttempts() {
  return {
    attempts,
    begin(widgetId: string): void {
      attempts.value = { ...attempts.value, [widgetId]: { state: 'deploying' } }
    },
    /** `refusal` null = the server took it, and the row has the rest of the story. */
    settle(widgetId: string, refusal: { message: string; issues?: string[] } | null): void {
      attempts.value = { ...attempts.value, [widgetId]: refusal ? { state: 'refused', ...refusal } : { state: 'settled' } }
    }
  }
}
