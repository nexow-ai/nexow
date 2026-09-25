// Edit and delete in a private thread (0155), as both threads drive it: the
// composer takes the message's text and gives back what was being typed,
// errors name the window that closed, and only "delete for everyone" asks.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useMessageEditing } from '~/composables/community/useMessageEditing'

const notices = vi.hoisted(() => [] as Array<{ level: string, title: string }>)
vi.mock('~/utils/notify', () => ({ notify: (n: { level: string, title: string }) => notices.push(n) }))
mockNuxtImport('useAuth', () => () => ({ userId: ref('me') }))

const api = {
  edit: vi.fn(async (_id: string, _body: string) => ({}) as { error?: string }),
  remove: vi.fn(async (_id: string, _forEveryone: boolean) => ({}) as { error?: string })
}

let editing: ReturnType<typeof useMessageEditing>
let draft: Ref<string>

async function setup() {
  await mountSuspended(defineComponent({
    setup() {
      draft = ref('half-typed')
      editing = useMessageEditing(api, draft)
      return () => null
    }
  }))
}

const fresh = { id: 'm1', senderId: 'me', createdAt: new Date().toISOString(), body: 'teh cat' }

describe('useMessageEditing', () => {
  beforeEach(() => {
    notices.length = 0
    api.edit.mockReset().mockResolvedValue({})
    api.remove.mockReset().mockResolvedValue({})
  })

  it('edits in the composer, then gives back what was being typed', async () => {
    await setup()
    editing.startEdit(fresh)
    expect(draft.value).toBe('teh cat')
    draft.value = 'the cat'
    await expect(editing.saveEdit()).resolves.toBe(true)
    expect(api.edit).toHaveBeenCalledWith('m1', 'the cat')
    expect(draft.value).toBe('half-typed')
    expect(editing.editing.value).toBeNull()
  })

  it('cancelling puts the draft back untouched', async () => {
    await setup()
    editing.startEdit(fresh)
    draft.value = 'changed my mind'
    editing.cancelEdit()
    expect(draft.value).toBe('half-typed')
    expect(api.edit).not.toHaveBeenCalled()
  })

  it('a closed window says so, and keeps the edit open', async () => {
    await setup()
    api.edit.mockResolvedValue({ error: 'edit window has passed' })
    editing.startEdit(fresh)
    await expect(editing.saveEdit()).resolves.toBe(false)
    expect(notices.at(-1)).toMatchObject({ level: 'error', title: 'A message can only be edited for 15 minutes.' })
    expect(editing.editing.value?.id).toBe('m1')
  })

  it('offers the menu the message allows, and asks before deleting for everyone', async () => {
    await setup()
    const mine = editing.menuItems(fresh).flat().map((i) => i.label)
    expect(mine).toEqual(['Copy', 'Edit', 'Delete for me', 'Delete for everyone'])
    const theirs = editing.menuItems({ ...fresh, senderId: 'them' }).flat().map((i) => i.label)
    expect(theirs).toEqual(['Copy', 'Delete for me'])

    const everyone = editing.menuItems(fresh).flat().find((i) => i.label === 'Delete for everyone')!
    everyone.onSelect()
    expect(api.remove).not.toHaveBeenCalled()
    expect(editing.confirmingDelete.value).toBe('m1')
    editing.confirmDelete()
    expect(api.remove).toHaveBeenCalledWith('m1', true)

    const forMe = editing.menuItems(fresh).flat().find((i) => i.label === 'Delete for me')!
    forMe.onSelect()
    expect(api.remove).toHaveBeenLastCalledWith('m1', false)
  })
})
