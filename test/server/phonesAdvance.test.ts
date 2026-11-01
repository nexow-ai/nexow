// @vitest-environment node
//
// The phone step function (server/utils/phones/advance.ts) against fake providers,
// a fake ledger and an in-memory phones table.
//
// What these protect is the behaviour that costs real money when it breaks:
//
//   * one provider mutation per step, and its id lands on the row before the next
//     step runs — a replayed step ADOPTS the number/image/instance it finds and
//     never buys or starts twice (the widget_build_jobs 0063 lesson);
//   * the first rent is taken before the number, and refunded when the purchase
//     can never succeed (no inventory, regulatory refusal);
//   * metering charges exactly the minutes since the cursor, under a replay-safe
//     key, and advances the cursor; a short account turns the phone off rather than
//     running up a bill it cannot pay;
//   * idle, the session cap and an explicit power-off all SAVE (never stop-disposable),
//     and the final tick settles the remainder when the device is OFFLINE;
//   * teardown runs in order, tolerates "already gone", and deletes the row last;
//   * a write that finds the lease gone throws rather than clobbering the new holder;
//   * a phone WITHOUT a number (no country — the Android device alone) never charges
//     rent, never calls the number provider, and is never suspended.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { advancePhone, PhoneLeaseLost, type PhoneDeps } from '~~/server/utils/phones/advance'
import type { PhoneRow } from '~~/server/utils/phones/claim'
import type { PhonesConfig } from '~~/server/utils/phones/config'
import { GenymotionError, type GenyInstance, type GenymotionClient } from '~~/server/utils/phones/genymotion'
import { TwilioError, type TwilioClient } from '~~/server/utils/phones/twilio'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'

type Row = Record<string, any>

// ---- in-memory phones table ---------------------------------------------------------

// Concrete keys (not an index signature) so `tables.phones` reads narrow under
// noUncheckedIndexedAccess; the query builder widens at its one lookup site.
const tables: { phones: Row[]; user_docs: Row[] } & Record<string, Row[]> = { phones: [], user_docs: [] }

class Query {
  private filters: { kind: 'eq' | 'neq' | 'is' | 'lt' | 'lte'; col: string; value: unknown }[] = []
  private selected = false
  private one = false
  constructor(private table: string, private op: 'select' | 'update' | 'delete' | 'upsert', private payload?: Row) {}
  eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
  neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
  is(col: string, value: unknown) { this.filters.push({ kind: 'is', col, value }); return this }
  lt(col: string, value: unknown) { this.filters.push({ kind: 'lt', col, value }); return this }
  lte(col: string, value: unknown) { this.filters.push({ kind: 'lte', col, value }); return this }
  select() { this.selected = true; return this }
  maybeSingle() { this.one = true; return this }
  single() { this.one = true; return this }
  private matches(r: Row) {
    return this.filters.every((f) => {
      if (f.kind === 'eq') return r[f.col] === f.value
      if (f.kind === 'neq') return r[f.col] !== f.value
      if (f.kind === 'is') return (r[f.col] ?? null) === f.value
      if (f.kind === 'lt') return String(r[f.col]) < String(f.value)
      return String(r[f.col]) <= String(f.value)
    })
  }
  private run() {
    const rows = tables[this.table] ?? (tables[this.table] = [])
    if (this.op === 'upsert') {
      rows.push({ ...(this.payload ?? {}) })
      return { data: null, error: null }
    }
    const hit = rows.filter((r) => this.matches(r))
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.payload)
    if (this.op === 'delete') tables[this.table] = rows.filter((r) => !hit.includes(r))
    const data = this.one ? (hit[0] ?? null) : hit
    return { data: this.selected ? data : null, error: null }
  }
  then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
    return Promise.resolve(this.run()).then(resolve, reject)
  }
}

const db = {
  from: (table: string) => ({
    select: () => new Query(table, 'select').select(),
    update: (payload: Row) => new Query(table, 'update', payload),
    delete: () => new Query(table, 'delete'),
    upsert: (payload: Row) => new Query(table, 'upsert', payload)
  })
} as any

// ---- fakes ------------------------------------------------------------------------------

const config: PhonesConfig = {
  twilio: { accountSid: 'AC1', apiKeySid: 'SK1', apiKeySecret: 's', authToken: 't', webhookBaseUrl: 'https://x.test' },
  genymotion: {
    apiToken: 'g',
    goldenImageUuid: 'golden',
    hardwareProfileUuid: 'hw',
    timeoutGlobal: 28800,
    timeoutInactivity: 1800,
    maxOnline: 2,
    minuteCents: 6
  },
  phones: {
    countries: [
      { cc: 'US', type: 'local' },
      { cc: 'GB', type: 'mobile', bundleSid: 'BU1', addressSid: 'AD1' }
    ],
    idleMinutes: 10,
    maxSessionMinutes: 240,
    rentGraceDays: 7
  }
}

const MONTHLY_CENTS = 115
const RENT_CREDITS = numberRentCredits(MONTHLY_CENTS)

let now = Date.parse('2026-10-19T10:00:00.000Z')
const iso = (t: number) => new Date(t).toISOString()
const minutesAgo = (m: number) => iso(now - m * 60_000)

interface Charge { key: string; credits: number; min: number; label: string; model: string }
let charges: Charge[]
let refunds: { key: string; credits: number }[]
let usageDocs: Row[]
let insufficientFor: ((c: Charge) => boolean) | null

let instances: Record<string, GenyInstance>
let imageStatus: string
let twilioCalls: string[]
let genyCalls: string[]
let existingNumber: { sid: string; phoneNumber: string } | null
let buyError: Error | null
let startError: Error | null

function makeDeps(): PhoneDeps & { twilio: TwilioClient } {
  const twilio: TwilioClient = {
    listCountries: vi.fn(async () => []),
    searchNumbers: vi.fn(async () => {
      twilioCalls.push('search')
      return [{ phoneNumber: '+15550001111', isoCountry: 'US', addressRequirements: 'none', capabilities: { sms: true, voice: true, mms: false } }]
    }),
    findByFriendlyName: vi.fn(async (name: string) => {
      twilioCalls.push(`find:${name}`)
      return existingNumber ? { ...existingNumber, friendlyName: name } : null
    }),
    buyNumber: vi.fn(async (input) => {
      twilioCalls.push(`buy:${input.phoneNumber}`)
      if (buyError) throw buyError
      return { sid: 'PN1', phoneNumber: input.phoneNumber, friendlyName: input.friendlyName }
    }),
    releaseNumber: vi.fn(async (sid: string) => { twilioCalls.push(`release:${sid}`) }),
    monthlyPriceCents: vi.fn(async () => MONTHLY_CENTS)
  }
  const geny: GenymotionClient = {
    duplicateImage: vi.fn(async (_src, name) => { genyCalls.push(`dup:${name}`); return { uuid: 'img1', name, status: 'CREATING' } }),
    getImage: vi.fn(async (uuid) => { genyCalls.push('getImage'); return { uuid, name: 'x', status: imageStatus } }),
    findImageByName: vi.fn(async () => null),
    deleteImage: vi.fn(async (uuid) => { genyCalls.push(`delImage:${uuid}`) }),
    createRecipe: vi.fn(async (input) => { genyCalls.push(`recipe:${input.name}`); return { uuid: 'rec1', name: input.name } }),
    findRecipeByName: vi.fn(async () => null),
    deleteRecipe: vi.fn(async (uuid) => { genyCalls.push(`delRecipe:${uuid}`) }),
    startDisposable: vi.fn(async (_recipe, input) => {
      genyCalls.push(`start:${input.instanceName}`)
      if (startError) throw startError
      const inst = { uuid: 'inst1', name: input.instanceName, state: 'CREATING', webrtcUrl: null, adbUrl: null, recipeUuid: _recipe }
      instances.inst1 = inst
      return inst
    }),
    getInstance: vi.fn(async (uuid) => { genyCalls.push(`get:${uuid}`); return instances[uuid] ?? null }),
    findInstanceByName: vi.fn(async () => null),
    saveInstance: vi.fn(async (uuid) => { genyCalls.push(`save:${uuid}`); if (instances[uuid]) instances[uuid]!.state = 'SAVING' }),
    stopDisposable: vi.fn(async (uuid) => { genyCalls.push(`stop:${uuid}`); delete instances[uuid] }),
    accessToken: vi.fn(async () => 'tok')
  }
  return {
    twilio,
    geny,
    config,
    charge: async (_userId, input) => {
      const c = { key: input.idempotencyKey, credits: input.credits, min: input.min, label: input.label, model: input.model }
      charges.push(c)
      if (insufficientFor?.(c)) return { charged: 0, granted: 0, insufficient: true }
      return { charged: input.credits, granted: input.credits, insufficient: false }
    },
    refund: async (_userId, input) => { refunds.push({ key: input.idempotencyKey, credits: input.credits }) },
    writeUsageDoc: async (_userId, doc) => { usageDocs.push(doc as unknown as Row) },
    now: () => now
  }
}

const LEASE = 'lease-1'

function phoneRow(overrides: Partial<PhoneRow> = {}): PhoneRow {
  const row: PhoneRow = {
    id: 'p1',
    user_id: 'u1',
    status: 'provisioning',
    phase: 'rent',
    power: 'off',
    label: null,
    country_code: 'US',
    number_type: 'local',
    phone_number: null,
    twilio_number_sid: null,
    geny_image_uuid: null,
    geny_recipe_uuid: null,
    geny_instance_uuid: null,
    instance_state: null,
    online_since: null,
    last_seen_at: null,
    billed_until: null,
    rent_paid_until: null,
    rent_grace_until: null,
    pause_reason: null,
    error: null,
    attempts: 0,
    lease_until: LEASE,
    next_run_at: iso(now),
    terms_version: '2026-10',
    terms_accepted_at: iso(now),
    created_at: iso(now),
    updated_at: iso(now),
    ...overrides
  }
  tables.phones = [row]
  return row
}

const step = (row: PhoneRow, deps: PhoneDeps = makeDeps()) => advancePhone(db, row, LEASE, deps, 'test')
const stored = () => tables.phones[0] as PhoneRow | undefined

beforeEach(() => {
  tables.phones = []
  tables.user_docs = []
  charges = []
  refunds = []
  usageDocs = []
  insufficientFor = null
  instances = {}
  imageStatus = 'READY'
  twilioCalls = []
  genyCalls = []
  existingNumber = null
  buyError = null
  startError = null
  now = Date.parse('2026-10-19T10:00:00.000Z')
})

// ---- provisioning ----------------------------------------------------------------------

describe('provisioning', () => {
  it('takes the first rent before buying anything, all-or-nothing', async () => {
    const row = phoneRow()
    const { row: next } = await step(row)
    expect(charges).toEqual([expect.objectContaining({ key: 'phone:p1:rent:first', credits: RENT_CREDITS, min: RENT_CREDITS })])
    expect(twilioCalls).toEqual([])
    expect(next?.rent_paid_until).toBeTruthy()
    expect(next?.phase).toBe('number')
    expect(usageDocs[0]).toMatchObject({ kind: 'phone', credits: RENT_CREDITS })
  })

  it('lands on error with nothing bought when the rent cannot be paid', async () => {
    insufficientFor = () => true
    const { row: next } = await step(phoneRow())
    expect(next?.status).toBe('error')
    expect(next?.error).toBe('insufficient_credits')
    expect(twilioCalls).toEqual([])
    expect(genyCalls).toEqual([])
  })

  it('buys a number and persists the sid before moving on', async () => {
    const row = phoneRow({ rent_paid_until: iso(now + 86_400_000), phase: 'number' })
    const { row: next } = await step(row)
    expect(twilioCalls).toEqual(['find:nexow:p1', 'search', 'buy:+15550001111'])
    expect(next?.twilio_number_sid).toBe('PN1')
    expect(next?.phone_number).toBe('+15550001111')
    expect(next?.phase).toBe('image')
    expect(stored()?.twilio_number_sid).toBe('PN1')
  })

  it('adopts a number already bought under the phone name instead of buying again', async () => {
    existingNumber = { sid: 'PN-old', phoneNumber: '+15550009999' }
    const { row: next } = await step(phoneRow({ rent_paid_until: iso(now + 86_400_000), phase: 'number' }))
    expect(twilioCalls).toEqual(['find:nexow:p1'])
    expect(next?.twilio_number_sid).toBe('PN-old')
  })

  it('never buys a second number when the step is replayed with the sid set', async () => {
    const row = phoneRow({ rent_paid_until: iso(now + 86_400_000), twilio_number_sid: 'PN1', phone_number: '+15550001111', phase: 'image' })
    await step(row)
    expect(twilioCalls).toEqual([])
    expect(genyCalls).toEqual(['dup:nexow-phone-p1'])
  })

  it('passes the bundle and address for a regulated country', async () => {
    const deps = makeDeps()
    await step(phoneRow({ country_code: 'GB', number_type: 'mobile', rent_paid_until: iso(now + 86_400_000), phase: 'number' }), deps)
    expect(deps.twilio.buyNumber).toHaveBeenCalledWith(expect.objectContaining({ bundleSid: 'BU1', addressSid: 'AD1', smsUrl: 'https://x.test/api/phones/twilio/sms' }))
  })

  it('refunds the rent and stops on a regulatory refusal (terminal, no retry)', async () => {
    buyError = new TwilioError('bundle required', 400, 21649)
    const { row: next } = await step(phoneRow({ rent_paid_until: iso(now + 86_400_000), phase: 'number' }))
    expect(next?.status).toBe('error')
    expect(next?.error).toBe('regulatory')
    expect(refunds).toEqual([{ key: 'phone:p1:rent:first:refund', credits: RENT_CREDITS }])
  })

  it('backs off and retries on a transient provider failure, keeping the rent', async () => {
    buyError = new TwilioError('upstream', 503)
    const { row: next } = await step(phoneRow({ rent_paid_until: iso(now + 86_400_000), phase: 'number' }))
    expect(next?.status).toBe('provisioning')
    expect(next?.attempts).toBe(1)
    expect(Date.parse(next!.next_run_at)).toBeGreaterThan(now)
    expect(refunds).toEqual([])
  })

  it('waits while the image is still being written, then creates the recipe and lands on ready', async () => {
    imageStatus = 'CREATING'
    const row = phoneRow({ rent_paid_until: iso(now + 86_400_000), twilio_number_sid: 'PN1', phone_number: '+1', geny_image_uuid: 'img1', phase: 'image_wait' })
    const { row: waiting } = await step(row)
    expect(waiting?.status).toBe('provisioning')
    expect(waiting?.attempts).toBe(1)
    expect(genyCalls).toEqual(['getImage'])

    imageStatus = 'READY'
    const { row: ready } = await step(waiting!)
    expect(genyCalls).toEqual(['getImage', 'getImage', 'recipe:nexow-phone-p1'])
    expect(ready?.status).toBe('ready')
    expect(ready?.geny_recipe_uuid).toBe('rec1')
    expect(ready?.power).toBe('off')
  })
})

// ---- power on / starting ----------------------------------------------------------------

describe('power on', () => {
  const readyRow = (extra: Partial<PhoneRow> = {}) =>
    phoneRow({ status: 'ready', phase: null, rent_paid_until: iso(now + 86_400_000), twilio_number_sid: 'PN1', phone_number: '+1', geny_image_uuid: 'img1', geny_recipe_uuid: 'rec1', ...extra })

  it('starts the device and opens the metering cursor at acceptance', async () => {
    const { row: next } = await step(readyRow({ power: 'on' }))
    expect(genyCalls).toEqual(['start:phone-p1'])
    expect(next?.status).toBe('starting')
    expect(next?.geny_instance_uuid).toBe('inst1')
    expect(next?.billed_until).toBe(iso(now))
    expect(next?.online_since).toBe(iso(now))
  })

  it('retries a full provider a few times, then gives up with session_cap', async () => {
    startError = new GenymotionError('no slots', 404)
    let row = readyRow({ power: 'on' })
    for (let i = 0; i < 5; i++) {
      row = (await step(row)).row!
      expect(row.status).toBe('ready')
      expect(row.power).toBe('on')
      expect(row.error).toBe('no_slots')
    }
    row = (await step(row)).row!
    expect(row.power).toBe('off')
    expect(row.pause_reason).toBe('session_cap')
  })

  it('moves to online once the device reports ONLINE', async () => {
    instances.inst1 = { uuid: 'inst1', name: 'phone-p1', state: 'ONLINE', webrtcUrl: 'wss://x', adbUrl: null, recipeUuid: 'rec1' }
    const { row: next } = await step(readyRow({ status: 'starting', power: 'on', geny_instance_uuid: 'inst1', online_since: iso(now), billed_until: iso(now), last_seen_at: iso(now) }))
    expect(next?.status).toBe('online')
  })

  it('treats a device that died while booting as lost: power off, provider pause, final tick', async () => {
    const { row: next } = await step(readyRow({ status: 'starting', power: 'on', geny_instance_uuid: 'inst1', online_since: minutesAgo(2), billed_until: minutesAgo(2) }))
    expect(next?.status).toBe('ready')
    expect(next?.power).toBe('off')
    expect(next?.pause_reason).toBe('provider')
    expect(next?.geny_instance_uuid).toBeNull()
    expect(charges).toEqual([expect.objectContaining({ key: `phone:p1:on:${minutesAgo(2)}`, credits: deviceMinutesCredits(2, 6) })])
  })
})

// ---- online: metering, idle, caps, power off ---------------------------------------------

describe('online', () => {
  const onlineRow = (extra: Partial<PhoneRow> = {}) => {
    instances.inst1 = { uuid: 'inst1', name: 'phone-p1', state: 'ONLINE', webrtcUrl: 'wss://x', adbUrl: null, recipeUuid: 'rec1' }
    return phoneRow({
      status: 'online',
      power: 'on',
      rent_paid_until: iso(now + 86_400_000),
      twilio_number_sid: 'PN1',
      phone_number: '+1',
      geny_image_uuid: 'img1',
      geny_recipe_uuid: 'rec1',
      geny_instance_uuid: 'inst1',
      instance_state: 'ONLINE',
      online_since: minutesAgo(30),
      last_seen_at: iso(now),
      billed_until: minutesAgo(3),
      ...extra
    })
  }

  it('charges the whole minutes since the cursor under a replay-safe key and advances the cursor', async () => {
    const row = onlineRow()
    const { row: next } = await step(row)
    expect(charges).toEqual([
      expect.objectContaining({ key: `phone:p1:on:${minutesAgo(3)}`, credits: deviceMinutesCredits(3, 6), min: 1, model: 'genymotion-android' })
    ])
    expect(next?.billed_until).toBe(iso(now))
    expect(next?.status).toBe('online')
    expect(usageDocs[0]).toMatchObject({ id: `usage:phone:p1:session:${minutesAgo(30)}`, credits: deviceMinutesCredits(30, 6) })
  })

  it('charges nothing for a partial minute', async () => {
    const { row: next } = await step(onlineRow({ billed_until: iso(now - 30_000) }))
    expect(charges).toEqual([])
    expect(next?.billed_until).toBe(iso(now - 30_000))
  })

  it('caps a catch-up charge at an hour', async () => {
    await step(onlineRow({ billed_until: minutesAgo(600) }))
    expect(charges[0]?.credits).toBe(deviceMinutesCredits(60, 6))
  })

  it('saves (never stops) and pauses for credits when the account cannot pay', async () => {
    insufficientFor = (c) => c.key.includes(':on:')
    const { row: next } = await step(onlineRow())
    expect(genyCalls).toContain('save:inst1')
    expect(genyCalls).not.toContain('stop:inst1')
    expect(next?.status).toBe('stopping')
    expect(next?.power).toBe('off')
    expect(next?.pause_reason).toBe('credits')
  })

  it('saves an idle phone once no viewer has been seen for the idle window', async () => {
    const { row: next } = await step(onlineRow({ last_seen_at: minutesAgo(11) }))
    expect(genyCalls).toContain('save:inst1')
    expect(next?.status).toBe('stopping')
    expect(next?.pause_reason).toBe('idle')
  })

  it('keeps a watched phone on', async () => {
    const { row: next } = await step(onlineRow({ last_seen_at: minutesAgo(9) }))
    expect(next?.status).toBe('online')
    expect(genyCalls).not.toContain('save:inst1')
  })

  it('saves at the session cap', async () => {
    const { row: next } = await step(onlineRow({ online_since: minutesAgo(241), billed_until: iso(now) }))
    expect(next?.status).toBe('stopping')
    expect(next?.pause_reason).toBe('session_cap')
  })

  it('saves on an explicit power-off with no pause reason', async () => {
    const { row: next } = await step(onlineRow({ power: 'off' }))
    expect(next?.status).toBe('stopping')
    expect(next?.pause_reason).toBeNull()
  })

  it('treats a vanished device as lost and settles the time it observed', async () => {
    const row = onlineRow()
    delete instances.inst1
    const { row: next } = await step(row)
    expect(next?.status).toBe('ready')
    expect(next?.pause_reason).toBe('provider')
    expect(next?.error).toBe('device_lost')
    expect(next?.geny_instance_uuid).toBeNull()
  })
})

// ---- stopping ------------------------------------------------------------------------------

describe('stopping', () => {
  const stoppingRow = (extra: Partial<PhoneRow> = {}) =>
    phoneRow({
      status: 'stopping',
      power: 'off',
      rent_paid_until: iso(now + 86_400_000),
      twilio_number_sid: 'PN1',
      phone_number: '+1',
      geny_image_uuid: 'img1',
      geny_recipe_uuid: 'rec1',
      geny_instance_uuid: 'inst1',
      instance_state: 'SAVING',
      online_since: minutesAgo(10),
      billed_until: iso(now - 90_000),
      ...extra
    })

  it('waits while the device is saving', async () => {
    instances.inst1 = { uuid: 'inst1', name: 'phone-p1', state: 'SAVING', webrtcUrl: null, adbUrl: null, recipeUuid: 'rec1' }
    const { row: next } = await step(stoppingRow())
    expect(next?.status).toBe('stopping')
    expect(next?.attempts).toBe(1)
  })

  it('settles the remainder (rounded up) and lands on ready once the device is gone', async () => {
    const { row: next } = await step(stoppingRow())
    expect(charges).toEqual([expect.objectContaining({ key: `phone:p1:on:${iso(now - 90_000)}`, credits: deviceMinutesCredits(2, 6) })])
    expect(next?.status).toBe('ready')
    expect(next?.geny_instance_uuid).toBeNull()
    expect(next?.billed_until).toBeNull()
    expect(next?.online_since).toBeNull()
  })

  it('lands on suspended when the stop was for unpaid rent', async () => {
    const { row: next } = await step(stoppingRow({ pause_reason: 'rent' }))
    expect(next?.status).toBe('suspended')
    expect(next?.rent_grace_until).toBeTruthy()
  })
})

// ---- rent renewal / suspended -----------------------------------------------------------------

describe('rent', () => {
  it('renews a due rent on an off phone, keyed on the period that ended', async () => {
    const due = minutesAgo(1)
    const { row: next } = await step(phoneRow({ status: 'ready', phase: null, rent_paid_until: due, twilio_number_sid: 'PN1', phone_number: '+1', geny_recipe_uuid: 'rec1' }))
    expect(charges).toEqual([expect.objectContaining({ key: `phone:p1:rent:${due}`, credits: RENT_CREDITS, min: RENT_CREDITS })])
    expect(Date.parse(next!.rent_paid_until!)).toBeGreaterThan(now)
    expect(next?.status).toBe('ready')
  })

  it('suspends with a grace period when the renewal cannot be paid', async () => {
    insufficientFor = () => true
    const { row: next } = await step(phoneRow({ status: 'ready', phase: null, rent_paid_until: minutesAgo(1), twilio_number_sid: 'PN1', geny_recipe_uuid: 'rec1' }))
    expect(next?.status).toBe('suspended')
    expect(next?.pause_reason).toBe('rent')
    expect(Date.parse(next!.rent_grace_until!)).toBe(now + 7 * 86_400_000)
  })

  it('tears a suspended phone down once the grace period has passed', async () => {
    const { row: next } = await step(phoneRow({ status: 'suspended', pause_reason: 'rent', rent_paid_until: minutesAgo(1), rent_grace_until: minutesAgo(1), twilio_number_sid: 'PN1' }))
    expect(next?.status).toBe('deleting')
    expect(charges).toEqual([])
  })

  it('restores a suspended phone when a retry can pay', async () => {
    const { row: next } = await step(phoneRow({ status: 'suspended', pause_reason: 'rent', rent_paid_until: minutesAgo(1), rent_grace_until: iso(now + 86_400_000), twilio_number_sid: 'PN1' }))
    expect(next?.status).toBe('ready')
    expect(next?.pause_reason).toBeNull()
  })
})

// ---- deleting -----------------------------------------------------------------------------------

describe('deleting', () => {
  it('tears down in order — instance, recipe (+image), number — then deletes the row', async () => {
    instances.inst1 = { uuid: 'inst1', name: 'phone-p1', state: 'ONLINE', webrtcUrl: null, adbUrl: null, recipeUuid: 'rec1' }
    let row: PhoneRow | null = phoneRow({ status: 'deleting', twilio_number_sid: 'PN1', geny_image_uuid: 'img1', geny_recipe_uuid: 'rec1', geny_instance_uuid: 'inst1' })
    row = (await step(row)).row
    expect(genyCalls).toEqual(['stop:inst1'])
    expect(row?.geny_instance_uuid).toBeNull()
    row = (await step(row!)).row
    expect(genyCalls).toEqual(['stop:inst1', 'delRecipe:rec1'])
    expect(row?.geny_recipe_uuid).toBeNull()
    expect(row?.geny_image_uuid).toBeNull()
    row = (await step(row!)).row
    expect(twilioCalls).toEqual(['release:PN1'])
    expect(row?.twilio_number_sid).toBeNull()
    row = (await step(row!)).row
    expect(row).toBeNull()
    expect(tables.phones).toEqual([])
  })

  it('keeps the ids and backs off when a provider refuses, never giving up', async () => {
    const deps = makeDeps()
    ;(deps.twilio.releaseNumber as any).mockRejectedValueOnce(new TwilioError('down', 503))
    const { row: next } = await step(phoneRow({ status: 'deleting', twilio_number_sid: 'PN1' }), deps)
    expect(next?.status).toBe('deleting')
    expect(next?.twilio_number_sid).toBe('PN1')
    expect(next?.attempts).toBe(1)
  })
})

// ---- the Android device alone (no number) --------------------------------------------------------

describe('device only', () => {
  const DAY = 24 * 60 * 60 * 1000
  const deviceRow = (extra: Partial<PhoneRow> = {}) =>
    phoneRow({ country_code: null, number_type: null, phase: 'image', ...extra })
  /** Deps for a deployment with no number provider at all. */
  const noNumbers = () => ({ ...makeDeps(), twilio: null })

  it('provisions straight from the device image: no rent, no number provider', async () => {
    const { row: next } = await step(deviceRow(), noNumbers())
    expect(charges).toEqual([])
    expect(twilioCalls).toEqual([])
    expect(genyCalls).toEqual(['dup:nexow-phone-p1'])
    expect(next?.phase).toBe('image_wait')
    expect(next?.rent_paid_until).toBeNull()
  })

  it('lands on ready with nothing due for a day, rather than on a rent date', async () => {
    const { row: next } = await step(deviceRow({ phase: 'image_wait', geny_image_uuid: 'img1' }), noNumbers())
    expect(next?.status).toBe('ready')
    expect(next?.geny_recipe_uuid).toBe('rec1')
    expect(next?.next_run_at).toBe(iso(now + DAY))
  })

  it('charges no rent while off', async () => {
    const { row: next } = await step(deviceRow({ status: 'ready', phase: null, geny_image_uuid: 'img1', geny_recipe_uuid: 'rec1' }), noNumbers())
    expect(charges).toEqual([])
    expect(next?.status).toBe('ready')
    expect(next?.next_run_at).toBe(iso(now + DAY))
  })

  it('meters device minutes while online, and only those', async () => {
    instances.inst1 = { uuid: 'inst1', name: 'phone-p1', state: 'ONLINE', webrtcUrl: 'wss://x', adbUrl: null, recipeUuid: 'rec1' }
    const { row: next } = await step(deviceRow({
      status: 'online',
      power: 'on',
      phase: null,
      geny_image_uuid: 'img1',
      geny_recipe_uuid: 'rec1',
      geny_instance_uuid: 'inst1',
      instance_state: 'ONLINE',
      online_since: minutesAgo(30),
      last_seen_at: iso(now),
      billed_until: minutesAgo(3)
    }), noNumbers())
    expect(charges).toEqual([expect.objectContaining({ key: `phone:p1:on:${minutesAgo(3)}`, credits: deviceMinutesCredits(3, 6), model: 'genymotion-android' })])
    expect(charges[0]?.label).toBe('Phone Android device · 3 min')
    expect(next?.status).toBe('online')
  })

  it('comes back to ready, never suspended, once a session ends', async () => {
    const { row: next } = await step(deviceRow({
      status: 'stopping',
      power: 'off',
      phase: null,
      geny_image_uuid: 'img1',
      geny_recipe_uuid: 'rec1',
      geny_instance_uuid: 'inst1',
      instance_state: 'SAVING',
      online_since: minutesAgo(10),
      billed_until: iso(now - 90_000)
    }), noNumbers())
    expect(next?.status).toBe('ready')
    expect(next?.pause_reason).toBeNull()
    expect(next?.next_run_at).toBe(iso(now + DAY))
  })

  it('lifts a suspension, since it owes no rent', async () => {
    const { row: next } = await step(deviceRow({ status: 'suspended', pause_reason: 'rent', phase: null, rent_grace_until: iso(now + DAY) }), noNumbers())
    expect(next?.status).toBe('ready')
    expect(next?.pause_reason).toBeNull()
    expect(charges).toEqual([])
  })

  it('tears down without touching the number provider', async () => {
    let row: PhoneRow | null = deviceRow({ status: 'deleting', phase: null, geny_image_uuid: 'img1', geny_recipe_uuid: 'rec1' })
    row = (await step(row, noNumbers())).row
    row = (await step(row!, noNumbers())).row
    expect(row).toBeNull()
    expect(genyCalls).toEqual(['delRecipe:rec1'])
    expect(twilioCalls).toEqual([])
  })

  it('a phone WITH a number on a deployment that lost the number provider retries, buying nothing', async () => {
    const { row: next } = await step(phoneRow({ rent_paid_until: iso(now + DAY), phase: 'number' }), noNumbers())
    expect(next?.status).toBe('provisioning')
    expect(next?.error).toBe('numbers_not_configured')
    expect(next?.attempts).toBe(1)
    expect(refunds).toEqual([])
    expect(genyCalls).toEqual([])
  })
})

// ---- lease ---------------------------------------------------------------------------------------

describe('lease', () => {
  it('refuses to write once another driver holds the row', async () => {
    const row = phoneRow()
    tables.phones[0]!.lease_until = 'someone-else'
    await expect(step(row)).rejects.toBeInstanceOf(PhoneLeaseLost)
  })

  it('leaves an errored phone alone', async () => {
    const row = phoneRow({ status: 'error' })
    const { row: next } = await step(row)
    expect(next).toBe(row)
    expect(charges).toEqual([])
  })
})
