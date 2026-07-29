// Contact Picker: invite someone from the phone's address book.
//
// Chrome on Android only, and deliberately narrow by design — the spec gives no
// way to READ contacts, only to show an OS picker and receive back the entries
// the user personally selected, one interaction at a time. That's the whole
// feature: no sync, no upload, no address-book scraping. Nexow never sees a
// contact the user didn't hand over for one specific invite.
//
// Nothing is sent anywhere: the picked address is composed into a mailto:/sms:
// link and handed to the OS, so the invite is sent by the user from their own
// mail or messages app.

export interface PickedContact {
  name: string
  email?: string
  tel?: string
}

export function useContactPicker() {
  const { isSupported } = useNativeCapabilities()

  const contactsSupported = computed(() => isSupported('contacts'))

  /** Open the OS picker. Returns [] when the user cancels or picks nothing
   *  usable. MUST be called from a user gesture. */
  async function pickContacts(multiple = false): Promise<PickedContact[]> {
    if (!import.meta.client || !contactsSupported.value) return []
    try {
      // Only what an invite needs. Asking for more (addresses, icons) would show
      // the user a scarier consent sheet for data we'd throw away.
      const selected = await navigator.contacts!.select(['name', 'email', 'tel'], { multiple })
      return selected
        .map(c => ({
          name: c.name?.[0] ?? '',
          email: c.email?.[0],
          tel: c.tel?.[0]
        }))
        .filter(c => c.email || c.tel)
    } catch {
      // Cancelling throws AbortError; a second concurrent picker throws
      // InvalidStateError. Neither is worth reporting.
      return []
    }
  }

  /**
   * Hand the OS a pre-filled invite for one contact. Email wins when both exist:
   * a link survives an inbox better than an SMS, and the recipient is more likely
   * to open it on the device they'd actually use Nexow on.
   */
  function composeInvite(contact: PickedContact, invite: { subject: string, body: string }): boolean {
    if (!import.meta.client) return false
    const href = contact.email
      ? `mailto:${encodeURIComponent(contact.email)}?subject=${encodeURIComponent(invite.subject)}&body=${encodeURIComponent(invite.body)}`
      : contact.tel
        ? `sms:${encodeURIComponent(contact.tel)}?&body=${encodeURIComponent(invite.body)}`
        : null
    if (!href) return false
    window.location.href = href
    return true
  }

  return { contactsSupported, pickContacts, composeInvite }
}
