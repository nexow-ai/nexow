// CommunityConnectionRequestModal — the "ask to connect" form. Everything worth
// testing here is about consent and about not sending the wrong thing:
//
//   both fields are genuinely optional (a bare knock is a valid request),
//   the email is OPT-IN and stays editable — it is never read off the account
//     behind the user's back,
//   the form is rebuilt on every open, so a note written for one person can
//     never be sent to the next one, and
//   a refusal that describes a state change on the server (already connected,
//     already asked) closes the dialog, because that form can never succeed.
//
// UiModal teleports its body to document.body.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import ConnectionRequestModal from '~/components/community/ConnectionRequestModal.vue'

const { notifyMock } = vi.hoisted(() => ({ notifyMock: vi.fn() }))

// `ref` is unavailable inside vi.hoisted; the mock factories read these lazily.
const accountEmail = ref<string | null>('ada@example.com')
const sendMock = vi.fn(
  async (_profileId: string, _payload: { note?: string, email?: string }) =>
    ({}) as { error?: string }
)

mockNuxtImport('useAuth', () => () => ({ email: accountEmail }))
mockNuxtImport('useConnectionRequests', () => () => ({ send: sendMock }))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

const bodyText = () => document.body.textContent ?? ''
const buttons = () => [...document.body.querySelectorAll('button')]

function button(label: string): HTMLButtonElement {
  const match = buttons().find((b) => (b.textContent ?? '').trim() === label)
  if (!match) throw new Error(`no button labelled ${label}`)
  return match as HTMLButtonElement
}

function toggleShareEmail() {
  const shareSwitch = document.body.querySelector('button[role="switch"]')
  if (!shareSwitch) throw new Error('no share-email switch rendered')
  shareSwitch.dispatchEvent(new Event('click'))
}

function typeNote(value: string) {
  const textarea = document.body.querySelector('textarea')
  if (!textarea) throw new Error('no note field rendered')
  textarea.value = value
  textarea.dispatchEvent(new Event('input'))
}

function typeEmail(value: string) {
  const input = document.body.querySelector('input[type="email"]') as HTMLInputElement | null
  if (!input) throw new Error('no email field rendered')
  input.value = value
  input.dispatchEvent(new Event('input'))
}

async function settle(wrapper: VueWrapper) {
  for (let i = 0; i < 5; i++) {
    await wrapper.vm.$nextTick()
    await Promise.resolve()
  }
}

/** Mount closed, then open — the form is reset by the open WATCH. */
async function open(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = (await mountSuspended(ConnectionRequestModal, {
    props: { open: false, profileId: 'them-1', name: 'Grace', username: 'grace', ...props }
  })) as VueWrapper
  await wrapper.setProps({ open: true })
  await settle(wrapper)
  return wrapper
}

afterEach(() => {
  document.body.innerHTML = ''
})

beforeEach(() => {
  accountEmail.value = 'ada@example.com'
  sendMock.mockResolvedValue({})
  vi.clearAllMocks()
})

describe('CommunityConnectionRequestModal — the form', () => {
  it('says who is being asked and what accepting means', async () => {
    await open()
    expect(bodyText()).toContain('Send a connection request')
    expect(bodyText()).toContain('Grace')
    expect(bodyText()).toContain('@grace')
    expect(bodyText()).toContain("you'll follow each other")
  })

  it('marks the note optional and counts down from the server limit', async () => {
    await open()
    expect(bodyText()).toContain('Optional')
    expect(bodyText()).toContain('500 characters left')
  })

  it('counts the trimmed note, so trailing spaces cost nothing', async () => {
    const wrapper = await open()
    typeNote('  hello   ')
    await settle(wrapper)
    expect(bodyText()).toContain('495 characters left')
  })

  it('refuses to send an over-long note and says so in the count', async () => {
    const wrapper = await open()
    typeNote('x'.repeat(520))
    await settle(wrapper)
    expect(bodyText()).toContain('-20 characters left')
    expect(button('Send request').hasAttribute('disabled')).toBe(true)
  })

  it('keeps the email hidden until it is opted into', async () => {
    const wrapper = await open()
    expect(document.body.querySelector('input[type="email"]')).toBeNull()
    toggleShareEmail()
    await settle(wrapper)
    expect(document.body.querySelector('input[type="email"]')).toBeTruthy()
  })

  it('prefills the account address as a convenience and says who will see it', async () => {
    const wrapper = await open()
    toggleShareEmail()
    await settle(wrapper)
    const input = document.body.querySelector('input[type="email"]') as HTMLInputElement
    expect(input.value).toBe('ada@example.com')
    expect(bodyText()).toContain('Only this person sees it')
  })

  it('flags a malformed address and blocks the send', async () => {
    const wrapper = await open()
    toggleShareEmail()
    await settle(wrapper)
    typeEmail('not-an-email')
    await settle(wrapper)

    expect(bodyText()).toContain("That doesn't look like an email address.")
    expect(button('Send request').hasAttribute('disabled')).toBe(true)
  })

  it('treats a cleared field as "shared nothing", not as an error', async () => {
    const wrapper = await open()
    toggleShareEmail()
    await settle(wrapper)
    typeEmail('')
    await settle(wrapper)

    expect(bodyText()).not.toContain("That doesn't look like an email address.")
    expect(button('Send request').hasAttribute('disabled')).toBe(false)
  })

  it('cannot be sent to nobody', async () => {
    await open({ profileId: null })
    expect(button('Send request').hasAttribute('disabled')).toBe(true)
  })

  it('closes without sending from Cancel', async () => {
    const wrapper = await open()
    button('Cancel').dispatchEvent(new Event('click'))
    await settle(wrapper)
    expect(sendMock).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })
})

describe('CommunityConnectionRequestModal — sending', () => {
  it('sends a bare knock when nothing was filled in', async () => {
    const wrapper = await open()
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sendMock).toHaveBeenCalledWith('them-1', { note: '', email: undefined })
    expect(notifyMock).toHaveBeenCalledWith({
      level: 'success',
      title: 'Connection request sent to Grace.'
    })
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  it('withholds the email unless the toggle is on', async () => {
    // The address is prefilled the moment the modal opens; only the switch
    // decides whether it travels.
    const wrapper = await open()
    typeNote('we met at the meetup')
    await settle(wrapper)
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sendMock).toHaveBeenCalledWith('them-1', {
      note: 'we met at the meetup',
      email: undefined
    })
  })

  it('sends the address once it has been opted into', async () => {
    const wrapper = await open()
    toggleShareEmail()
    await settle(wrapper)
    typeEmail('ada@work.example')
    await settle(wrapper)
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(sendMock).toHaveBeenCalledWith('them-1', { note: '', email: 'ada@work.example' })
  })

  it('starts every open from a blank note and an un-shared email', async () => {
    // A note written for one profile must never be sent to the next one.
    const wrapper = await open()
    toggleShareEmail()
    await settle(wrapper)
    typeNote('for Grace only')
    await settle(wrapper)

    await wrapper.setProps({ open: false })
    await settle(wrapper)
    await wrapper.setProps({ open: true, profileId: 'them-2', name: 'Alan', username: 'alan' })
    await settle(wrapper)

    expect(document.body.querySelector('textarea')?.value ?? '').toBe('')
    expect(document.body.querySelector('input[type="email"]')).toBeNull()
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)
    expect(sendMock).toHaveBeenCalledWith('them-2', { note: '', email: undefined })
  })

  it('closes on a refusal the form can never satisfy', async () => {
    sendMock.mockResolvedValue({ error: 'alreadyPending' })
    const wrapper = await open()
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith({
      level: 'error',
      title: "You've already asked — they haven't answered yet."
    })
    expect(wrapper.emitted('update:open')?.at(-1)).toEqual([false])
  })

  it('stays open on a refusal worth retrying', async () => {
    sendMock.mockResolvedValue({ error: 'declinedRecently' })
    const wrapper = await open()
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }))
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
  })

  it('stays silent when the answer is just "sign in first"', async () => {
    sendMock.mockResolvedValue({ error: 'notSignedIn' })
    const wrapper = await open()
    button('Send request').dispatchEvent(new Event('click'))
    await settle(wrapper)

    expect(notifyMock).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:open')?.at(-1)).not.toEqual([false])
  })

  it('never fires twice from a double click', async () => {
    let release: (value: { error?: string }) => void = () => {}
    sendMock.mockReturnValue(new Promise((resolve) => { release = resolve }))
    const wrapper = await open()

    button('Send request').dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()
    button('Send request').dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()
    expect(sendMock).toHaveBeenCalledTimes(1)

    release({})
    await settle(wrapper)
  })
})
