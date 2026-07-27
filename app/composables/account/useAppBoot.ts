// The boot gate for the cloud-default app: who is signed in, and is their data
// ready to mount?
//
//   pending    session restoration / PKCE ?code= exchange still settling — splash stays
//   wall       no session — the full-screen auth wall renders (splash finishes)
//   hydrating  signed in, cloud data downloading — splash stays
//   ready      workspace can mount (cloud cache hydrated, or privacy mode booting local)
//   error      hydration failed — splash finishes into a retry surface
//
// Module-level refs (not useState): the state is driven from plugins before the app
// mounts and read by the splash plugin outside component setup.
//
// 'ready' means data is in memory and AppWorkspace MAY mount — the splash plugin
// still waits a nextTick + two animation frames so that surface has painted before
// the overlay fades (suspense alone resolves against the empty pending placeholder).

import { ref, type Ref } from 'vue'

export type AppBootState = 'pending' | 'wall' | 'hydrating' | 'ready' | 'error'

/** States that mount a real surface under the splash (see pages/index.vue). */
export function isSettledBoot(state: AppBootState): boolean {
  return state === 'ready' || state === 'error' || state === 'wall'
}

const _state: Ref<AppBootState> = ref('pending')
const _error: Ref<string | null> = ref(null)
let _retry: (() => void) | null = null

export function useAppBoot(): {
  bootState: Ref<AppBootState>
  bootError: Ref<string | null>
  retryBoot: () => void
} {
  return {
    bootState: _state,
    bootError: _error,
    retryBoot: () => _retry?.()
  }
}

export function setBootState(state: AppBootState, error?: string | null): void {
  _state.value = state
  _error.value = error ?? null
}

export function bootState(): AppBootState {
  return _state.value
}

/** The auth plugin registers how to re-run a failed hydration. */
export function setBootRetry(fn: () => void): void {
  _retry = fn
}

/** Test hook. */
export function __resetAppBoot(): void {
  _state.value = 'pending'
  _error.value = null
  _retry = null
}
