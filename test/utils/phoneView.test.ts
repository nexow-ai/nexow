// @vitest-environment node
//
// Every row shape maps to exactly one handset screen. The old inline switch drew a
// pending start, a slot wait and a provider error all as a plain "Power on".
import { describe, it, expect } from 'vitest'
import { knownPhoneError, phoneView, phoneViewTransitional } from '~/utils/phones/phoneView'

const v = (row: Record<string, unknown> | null, loading = false) => phoneView(row as never, { loading })

describe('phoneView', () => {
  it('loading vs gone without a row', () => {
    expect(v(null, true).kind).toBe('loading')
    expect(v(null).kind).toBe('gone')
  })

  it('keeps the user\'s power intent visible ahead of the status', () => {
    expect(v({ status: 'provisioning', power: 'on' })).toMatchObject({ kind: 'provisioning', queuedOn: true })
    expect(v({ status: 'stopping', power: 'on', pause_reason: 'idle' })).toMatchObject({ kind: 'saving', queuedOn: true, reason: 'idle' })
    expect(v({ status: 'ready', power: 'on' })).toMatchObject({ kind: 'pending' })
    expect(v({ status: 'ready', power: 'on', error: 'no_slots' })).toMatchObject({ kind: 'waitingSlot', error: null })
    expect(v({ status: 'ready', power: 'on', error: 'provider_capacity' })).toMatchObject({ kind: 'waitingSlot', error: 'provider_capacity' })
  })

  it('an off phone says why it is off', () => {
    expect(v({ status: 'ready', power: 'off', pause_reason: 'idle' })).toMatchObject({ kind: 'off', reason: 'idle' })
    expect(v({ status: 'ready', power: 'off', pause_reason: 'credits' })).toMatchObject({ kind: 'paused', reason: 'credits' })
    expect(v({ status: 'ready', power: 'off', pause_reason: 'provider', error: 'device_lost' })).toMatchObject({ kind: 'paused', reason: 'provider', error: 'device_lost' })
  })

  it('maps the device states', () => {
    expect(v({ status: 'starting', power: 'on' }).kind).toBe('starting')
    expect(v({ status: 'starting', power: 'off' }).kind).toBe('saving')
    expect(v({ status: 'online', power: 'on' }).kind).toBe('online')
    expect(v({ status: 'online', power: 'off' }).kind).toBe('saving')
    expect(v({ status: 'suspended', power: 'off' }).kind).toBe('suspended')
    expect(v({ status: 'error', power: 'off', error: 'image_failed' })).toMatchObject({ kind: 'error', error: 'image_failed' })
    expect(v({ status: 'deleting', power: 'off' }).kind).toBe('deleting')
  })

  it('knows which waits want the server nudged', () => {
    expect(['provisioning', 'pending', 'starting', 'saving', 'deleting'].every((k) => phoneViewTransitional(k as never))).toBe(true)
    expect(['off', 'online', 'error', 'waitingSlot'].some((k) => phoneViewTransitional(k as never))).toBe(false)
  })

  it('explains only the codes it has words for', () => {
    expect(knownPhoneError('save_timeout')).toBe('save_timeout')
    expect(knownPhoneError('Genymotion start failed with HTTP 500')).toBeNull()
  })
})
