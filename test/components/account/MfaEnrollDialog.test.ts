import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import MfaEnrollDialog from '~/components/account/MfaEnrollDialog.vue'

// The QR is the one thing in this dialog that no other test could catch failing:
// a broken <img> still EXISTS, still has a `data:` src, and still passes any
// "is it rendered" assertion — it just quietly shows alt text instead of a code
// nobody can then scan. It shipped broken once, because Supabase's `totp.qr_code`
// already contains a complete data URI while auth-js's own JSDoc says to prepend
// one; doing both produced `data:image/svg+xml;utf-8,data%3Aimage%2F…`.
//
// So these tests assert the src DECODES back to the original SVG, for both shapes
// the server might send.

const SVG = '<?xml version="1.0"?>\n<svg width="231" height="231"><rect width="100%" height="100%"/></svg>'

const enrolment = ref<{ factorId: string; qrCode: string; secret: string; uri: string } | null>(null)

mockNuxtImport('useMfa', () => () => ({
  factors: ref([]),
  verified: computed(() => []),
  enrolled: ref(false),
  loaded: ref(true),
  busy: ref(false),
  needsChallenge: computed(() => false),
  stepped: computed(() => true),
  refresh: vi.fn(async () => {}),
  reset: vi.fn(),
  startEnrol: vi.fn(async () => ({ enrolment: enrolment.value ?? undefined })),
  completeEnrol: vi.fn(async () => ({})),
  verifySignIn: vi.fn(async () => ({})),
  cancelEnrol: vi.fn(async () => {}),
  disable: vi.fn(async () => ({})),
  generateRecoveryCodes: vi.fn(),
  spendRecoveryCode: vi.fn(),
  reportState: vi.fn()
}))

/**
 * Open the dialog and wait for the enrolment to land.
 *
 * Two harness details, both load-bearing: the body is TELEPORTED to document.body
 * by UModal (so query the document, not the wrapper), and enrolment starts on the
 * open TRANSITION — mounting with `open: true` never fires the watcher, which is
 * also exactly how the app drives it.
 */
async function openWith(qrCode: string) {
  enrolment.value = { factorId: 'f1', qrCode, secret: 'KRLBQP3OSB5QLQL2', uri: 'otpauth://totp/Nexow' }
  const wrapper = await mountSuspended(MfaEnrollDialog, { props: { open: false } })
  await wrapper.setProps({ open: true })
  await vi.waitFor(() => {
    if (!document.querySelector('img')) throw new Error('no img yet')
  })
  return wrapper
}

const qrImg = () => document.querySelector('img')
const dialogText = () => document.body.textContent ?? ''
const buttons = () => [...document.querySelectorAll('button')]

/** Decode whatever we put in the src back to the SVG it should be. */
function decodeSrc(src: string): string {
  const [meta, payload] = [src.slice(0, src.indexOf(',')), src.slice(src.indexOf(',') + 1)]
  expect(meta).toBe('data:image/svg+xml;base64')
  return Buffer.from(payload, 'base64').toString('utf8')
}

beforeEach(() => {
  enrolment.value = null
  vi.clearAllMocks()
})

describe('MfaEnrollDialog — the QR source', () => {
  it('renders a decodable base64 SVG for a bare SVG payload', async () => {
    await openWith(SVG)
    expect(decodeSrc(qrImg()?.getAttribute('src') ?? '')).toBe(SVG)
  })

  it('does NOT double-prefix a payload that is already a data URI', async () => {
    // This is the shape Supabase actually returns. The old code produced
    // `data:image/svg+xml;utf-8,data%3Aimage%2F…`, which decoded to nothing.
    await openWith(`data:image/svg+xml;utf-8,${encodeURIComponent(SVG)}`)
    const src = qrImg()?.getAttribute('src') ?? ''
    expect(src.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(src).not.toContain('data%3A')
    expect(decodeSrc(src)).toBe(SVG)
  })

  it('survives an unencoded data URI containing a bare percent sign', async () => {
    // `width="100%"` makes decodeURIComponent throw; the fallback keeps the tail.
    await openWith(`data:image/svg+xml;utf-8,${SVG}`)
    expect(decodeSrc(qrImg()?.getAttribute('src') ?? '')).toBe(SVG)
  })

  it('shows the typed secret alongside the QR, for anyone who cannot scan', async () => {
    await openWith(SVG)
    // Grouped in fours purely for reading it off the screen.
    expect(document.querySelector('code')?.textContent?.trim()).toBe('KRLB QP3O SB5Q LQL2')
    expect(dialogText()).toContain('Cannot scan?')
  })

  it('keeps "Verify" disabled until six digits are entered', async () => {
    const wrapper = await openWith(SVG)
    const verify = () => buttons().find((b) => (b.textContent ?? '').includes('Verify')) as HTMLButtonElement
    expect(verify().disabled).toBe(true)

    const input = document.querySelector('input') as HTMLInputElement
    input.value = '123456'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(verify().disabled).toBe(false)
  })
})
