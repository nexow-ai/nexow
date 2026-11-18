// Client side of the WhatsApp (QR link) Fast Connector. The socket lives in the
// workers/whatsapp container; the Nexow server forwards to it and the browser only ever
// sees the link state and the QR text to draw. Polled every couple of seconds while linking.

export type WhatsappLinkStatus = 'idle' | 'connecting' | 'qr' | 'open' | 'expired'

export interface WhatsappState {
  status: WhatsappLinkStatus
  /** The text to render as a QR code while status is 'qr'. */
  qr: string | null
  linked?: boolean
  phone?: string
  name?: string
}

const call = async <T>(body: object): Promise<T> =>
  (await $fetch<unknown>('/api/connections/whatsapp', { method: 'POST', body })) as T

export const fetchWhatsappState = () => call<WhatsappState>({ op: 'status' })

/** Starts a link (a new QR) after the user accepted the unofficial-protocol risk. */
export const startWhatsappLink = () => call<WhatsappState>({ op: 'start', acceptRisk: true })

export const unlinkWhatsapp = () => call<{ ok: true }>({ op: 'logout' })
