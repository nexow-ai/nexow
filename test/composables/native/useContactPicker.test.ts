// @vitest-environment nuxt
//
// The Contact Picker is a privacy promise as much as a feature, and these tests
// pin the parts of it that are a promise:
//  - it asks the OS for exactly ['name', 'email', 'tel'] and nothing else, because
//    a wider request shows the user a scarier consent sheet for data the app then
//    throws away;
//  - it never runs at all where the API is absent (Chrome Android only), which is
//    the common path — every other browser must get [] and no exception;
//  - cancelling (AbortError) and a second concurrent picker (InvalidStateError)
//    are ordinary outcomes, not errors to surface;
//  - contacts with neither an email nor a phone number are dropped, since there is
//    no way to invite them;
//  - composeInvite prefers email over SMS and hands the OS a link — nothing is
//    sent by the app itself.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useContactPicker } from '~/composables/native/useContactPicker'
import { useNativeCapabilities } from '~/composables/native/useNativeCapabilities'

type Api = ReturnType<typeof useContactPicker>

const select = vi.fn(
  async (_properties: string[], _options?: { multiple?: boolean }): Promise<ContactInfo[]> => []
)

/** Track what we bolt onto the happy-dom globals so each test can undo it. */
const added: { target: Record<string, unknown>, key: string }[] = []

function stub(target: object, key: string, value: unknown) {
  added.push({ target: target as Record<string, unknown>, key })
  Object.defineProperty(target, key, { value, configurable: true, writable: true })
}

/** Where composeInvite tried to send the browser. */
let navigatedTo: string | null = null
const originalHref = Object.getOwnPropertyDescriptor(window.location, 'href')

function captureNavigation() {
  Object.defineProperty(window.location, 'href', {
    configurable: true,
    get: () => 'http://localhost:3000/',
    set: (value: string) => { navigatedTo = value }
  })
}

function releaseNavigation() {
  if (originalHref) Object.defineProperty(window.location, 'href', originalHref)
  else delete (window.location as unknown as Record<string, unknown>).href
}

/** Mount a harness so the composable runs under a Nuxt context, with the shared
 *  capability cache re-probed against whatever this test stubbed. */
async function withPicker(): Promise<Api> {
  let api!: Api
  await mountSuspended(defineComponent({
    setup() {
      useNativeCapabilities().refresh()
      api = useContactPicker()
      return () => null
    }
  }))
  return api
}

beforeEach(() => {
  select.mockReset()
  select.mockResolvedValue([])
  navigatedTo = null
  captureNavigation()
})

afterEach(() => {
  releaseNavigation()
  while (added.length) {
    const { target, key } = added.pop()!
    delete target[key]
  }
})

describe('capability gate', () => {
  it('is unsupported on a browser with no contacts API — every browser but Chrome Android', async () => {
    const { contactsSupported, pickContacts } = await withPicker()
    expect(contactsSupported.value).toBe(false)
    await expect(pickContacts()).resolves.toEqual([])
    expect(select).not.toHaveBeenCalled()
  })

  it('is supported once navigator.contacts.select exists', async () => {
    stub(navigator, 'contacts', { select })
    const { contactsSupported } = await withPicker()
    expect(contactsSupported.value).toBe(true)
  })
})

describe('pickContacts', () => {
  beforeEach(() => {
    stub(navigator, 'contacts', { select })
  })

  it('asks the OS for exactly the three fields an invite needs', async () => {
    const { pickContacts } = await withPicker()
    await pickContacts()
    expect(select).toHaveBeenCalledTimes(1)
    expect(select.mock.calls[0]![0]).toEqual(['name', 'email', 'tel'])
  })

  it('defaults to a single pick and forwards the multiple flag', async () => {
    const { pickContacts } = await withPicker()
    await pickContacts()
    expect(select.mock.calls[0]![1]).toEqual({ multiple: false })

    await pickContacts(true)
    expect(select.mock.calls[1]![1]).toEqual({ multiple: true })
  })

  it('flattens the first of each field the OS returns', async () => {
    select.mockResolvedValue([
      { name: ['Ada Lovelace', 'Ada'], email: ['ada@example.com', 'ada@work.example'], tel: ['+441234'] }
    ])
    const { pickContacts } = await withPicker()
    await expect(pickContacts()).resolves.toEqual([
      { name: 'Ada Lovelace', email: 'ada@example.com', tel: '+441234' }
    ])
  })

  it('keeps a nameless contact but drops one with no way to reach them', async () => {
    // A picked entry with neither an address nor a number cannot be invited, so
    // it must never reach the UI as a selectable row.
    select.mockResolvedValue([
      { email: ['noname@example.com'] },
      { name: ['Just A Name'] },
      { name: ['Phone Only'], tel: ['+15550100'] }
    ])
    const { pickContacts } = await withPicker()
    await expect(pickContacts()).resolves.toEqual([
      { name: '', email: 'noname@example.com', tel: undefined },
      { name: 'Phone Only', email: undefined, tel: '+15550100' }
    ])
  })

  it('treats cancelling as an empty selection, not an error', async () => {
    select.mockRejectedValue(new DOMException('user cancelled', 'AbortError'))
    const { pickContacts } = await withPicker()
    await expect(pickContacts()).resolves.toEqual([])
  })

  it('swallows a second concurrent picker', async () => {
    select.mockRejectedValue(new DOMException('already open', 'InvalidStateError'))
    const { pickContacts } = await withPicker()
    await expect(pickContacts()).resolves.toEqual([])
  })
})

describe('composeInvite', () => {
  const invite = { subject: 'Join me on Nexow', body: 'Here is my board: https://nexow.ai/x' }

  it('prefers a mailto: link when the contact has an address', async () => {
    const { composeInvite } = await withPicker()
    const sent = composeInvite({ name: 'Ada', email: 'ada@example.com', tel: '+441234' }, invite)

    expect(sent).toBe(true)
    expect(navigatedTo).toBe(
      `mailto:${encodeURIComponent('ada@example.com')}`
      + `?subject=${encodeURIComponent(invite.subject)}`
      + `&body=${encodeURIComponent(invite.body)}`
    )
  })

  it('falls back to an sms: link when there is only a number', async () => {
    const { composeInvite } = await withPicker()
    const sent = composeInvite({ name: 'Grace', tel: '+1 555 0100' }, invite)

    expect(sent).toBe(true)
    expect(navigatedTo).toContain('sms:')
    expect(navigatedTo).toContain(encodeURIComponent('+1 555 0100'))
    expect(navigatedTo).toContain(encodeURIComponent(invite.body))
    // SMS carries no subject line.
    expect(navigatedTo).not.toContain('subject=')
  })

  it('refuses, without navigating, when there is nothing to send to', async () => {
    const { composeInvite } = await withPicker()
    expect(composeInvite({ name: 'Nobody' }, invite)).toBe(false)
    expect(navigatedTo).toBeNull()
  })
})
