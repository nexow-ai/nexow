// @vitest-environment node
//
// useBoardPicker: "Save to board" is an app-level REQUEST, not a modal call — any
// feed card can raise one and the single CommunityBoardPickerModal per surface
// watches for it. Two things have to hold for that indirection to be safe.
//
// (1) The auth gate lives here so card menus stay dumb — and it is deliberately
// asymmetric: `userId` (JWT claims) can lag a live session by a beat, so the
// sign-in prompt only fires when `isAuthenticated` ALSO says signed out. Getting
// that wrong pops an auth modal at an already-signed-in user.
// (2) The request must be a fresh object every time, or a second save on the same
// post would not re-trigger the modal's watcher.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'

const store = new Map<string, Ref<unknown>>()
vi.mock('#app/composables/state', () => ({
  useState: <T>(key: string, init: () => T) => {
    if (!store.has(key)) store.set(key, ref(init()) as Ref<unknown>)
    return store.get(key)!
  }
}))

const userId: Ref<string | null> = ref('viewer-1')
const isAuthenticated = ref(true)
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId, isAuthenticated })
}))

const openAuth = vi.fn((_step?: string, _presetEmail?: string) => {})
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: () => ({ openAuth })
}))

async function boardPicker() {
  const { useBoardPicker } = await import('~/composables/community/useBoardPicker')
  return useBoardPicker()
}

describe('useBoardPicker', () => {
  beforeEach(() => {
    store.clear()
    openAuth.mockClear()
    userId.value = 'viewer-1'
    isAuthenticated.value = true
  })

  it('raises a request carrying the post id', async () => {
    const api = await boardPicker()

    api.requestSaveToBoard('post-1')

    expect(api.boardPickerRequest.value).toMatchObject({ postId: 'post-1' })
    expect(typeof api.boardPickerRequest.value!.nonce).toBe('number')
    expect(openAuth).not.toHaveBeenCalled()
  })

  it('replaces the request object each time, so the modal watcher re-fires', async () => {
    const api = await boardPicker()

    api.requestSaveToBoard('post-1')
    const first = api.boardPickerRequest.value
    api.requestSaveToBoard('post-1')

    expect(api.boardPickerRequest.value).not.toBe(first)
    expect(api.boardPickerRequest.value).toMatchObject({ postId: 'post-1' })
  })

  it('prompts for sign-in and raises nothing when truly signed out', async () => {
    userId.value = null
    isAuthenticated.value = false
    const api = await boardPicker()

    api.requestSaveToBoard('post-1')

    expect(openAuth).toHaveBeenCalledWith('email')
    expect(api.boardPickerRequest.value).toBeNull()
  })

  it('stays silent while the claims lag a live session — no modal at a signed-in user', async () => {
    // Session exists, JWT claims have not landed yet.
    userId.value = null
    isAuthenticated.value = true
    const api = await boardPicker()

    api.requestSaveToBoard('post-1')

    expect(openAuth).not.toHaveBeenCalled()
    // …and it does not raise a request it cannot attribute to an owner either.
    expect(api.boardPickerRequest.value).toBeNull()
  })

  it('clearing the request lets the modal close without replaying it on remount', async () => {
    const api = await boardPicker()
    api.requestSaveToBoard('post-1')

    api.clearBoardPickerRequest()

    expect(api.boardPickerRequest.value).toBeNull()
  })

  it('shares one request across every surface that asks for it', async () => {
    const card = await boardPicker()
    const modal = await boardPicker()

    card.requestSaveToBoard('post-9')
    expect(modal.boardPickerRequest.value).toMatchObject({ postId: 'post-9' })

    modal.clearBoardPickerRequest()
    expect(card.boardPickerRequest.value).toBeNull()
  })
})
