// The phone step function: one call moves a phone ONE step toward what the user
// asked for, and records what it did before it does anything else.
//
// It is driven from three places — the phones:tick sweep (production cron), the
// owner's browser calling /sync while it watches a transition, and the viewer
// heartbeat — because scheduled tasks never run on dev or staging. That is why it
// is a step function rather than a workflow: whoever holds the lease can advance
// the row, and the row is the only state there is.
//
// Rules the money depends on:
//
//   * at most ONE provider mutation per call, and its id is written to the row
//     (conditioned on the lease) the instant the provider answers. A retried
//     step finds the id and skips the purchase; a step whose write was lost
//     ADOPTS the resource by its deterministic name instead of buying again;
//   * charges are idempotent on a key derived from the row (the metering cursor,
//     the rent period), so a crash between charge and row write charges once;
//   * the device bills at the provider from the moment it is accepted until it
//     is OFFLINE, so the cursor starts at start-disposable and the final tick
//     runs when OFFLINE is observed;
//   * Genymotion's own inactivity timeout stops WITHOUT saving. Idle phones are
//     saved by us first; the provider timeouts are backstops set well past ours;
//   * a phone WITHOUT a number (phoneHasNumber false — the "Android device only"
//     choice) never charges rent and never reaches the number provider: it
//     provisions straight from the device image and is never suspended for rent.
//
// Pure in the ways that matter for tests: every provider, the ledger and the
// clock arrive through `PhoneDeps`.

import type { Json } from '~/types/database.types'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'
import { backoffMs } from '~/bots/health'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import type { FlatChargeInput, FlatChargeResult } from '../billing/credits'
import type { PhoneDb, PhoneRow } from './claim'
import { phoneCountry, phoneWebhookUrls, type PhonesConfig } from './config'
import { TwilioError, TWILIO_REGULATORY_CODES, type TwilioClient } from './twilio'
import {
  GENY_DEAD_STATES,
  GenymotionError,
  genyImageFailed,
  genyImageReady,
  type GenymotionClient
} from './genymotion'

export interface PhoneUsageDoc {
  id: string
  time: number
  kind: 'phone'
  mode: 'platform'
  model: string
  label: string
  phoneId: string
  credits: number
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
  phone: Record<string, Json>
}

export interface PhoneDeps {
  /** Null when the number provider is not configured (device-only deployments). */
  twilio: TwilioClient | null
  geny: GenymotionClient
  config: PhonesConfig
  charge: (userId: string, input: FlatChargeInput) => Promise<FlatChargeResult>
  refund: (userId: string, input: { credits: number; idempotencyKey: string; label: string }) => Promise<void>
  writeUsageDoc: (userId: string, doc: PhoneUsageDoc) => Promise<void>
  now: () => number
}

export interface AdvanceOutcome {
  /** The row after this step, or null once it has been deleted. */
  row: PhoneRow | null
}

/** Thrown when a write found the lease gone: another driver owns the row now. */
export class PhoneLeaseLost extends Error {
  constructor() {
    super('phone lease lost')
    this.name = 'PhoneLeaseLost'
  }
}

// Cadence, in ms, of the next step per situation.
const STEP_SOON_MS = 5_000
const STEP_IMAGE_WAIT_MS = 15_000
const STEP_ONLINE_MS = 60_000
const STEP_NO_SLOT_MS = 60_000
const STEP_SUSPENDED_MS = 24 * 60 * 60 * 1000
/** A device-only phone that is off has nothing due; a daily look is plenty. */
const STEP_OFF_DEVICE_MS = 24 * 60 * 60 * 1000
const RENT_PERIOD_MS = 30 * 24 * 60 * 60 * 1000
const MAX_STEP_ATTEMPTS = 5
const BACKOFF_BASE_MS = 60_000
const BACKOFF_CAP_MS = 10 * 60 * 1000
/** Waits (× STEP_IMAGE_WAIT_MS) before a stuck image duplicate is given up on. */
const IMAGE_WAIT_MAX = 80
const START_TIMEOUT_MS = 10 * 60 * 1000
const STOP_TIMEOUT_MS = 15 * 60 * 1000
/** A metering tick never charges more than this at once (a lost sweep is not a bill). */
const MAX_CATCHUP_MINUTES = 60

const MINUTE_MODEL = 'genymotion-android'
const RENT_MODEL = 'twilio-number'

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function ms(value: string | null | undefined): number | null {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? t : null
}

function friendlyName(row: PhoneRow): string {
  return `nexow:${row.id}`
}

function imageName(row: PhoneRow): string {
  return `nexow-phone-${row.id}`
}

function instanceName(row: PhoneRow): string {
  return `phone-${row.id}`
}

/** What a charge line calls the phone: its number, else its country, else what
 *  it is — a device-only phone has neither. */
function phoneLabel(row: PhoneRow): string {
  return row.phone_number ?? row.country_code ?? 'Android device'
}

/** When an OFF phone next needs a step: the rent date with a number, a slow
 *  re-check without one (there is no rent to fall due). */
function offNextRun(deps: PhoneDeps, row: PhoneRow): string {
  if (!phoneHasNumber(row)) return iso(deps.now() + STEP_OFF_DEVICE_MS)
  return row.rent_paid_until ?? iso(deps.now())
}

/** The number provider, or an error the step's own handling turns into a retry. */
function numberProvider(deps: PhoneDeps): TwilioClient {
  if (!deps.twilio) throw new Error('numbers_not_configured')
  return deps.twilio
}

function zeroUsage() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

/** The one write primitive: patch the row, conditioned on still holding the lease. */
async function patch(db: PhoneDb, row: PhoneRow, lease: string, fields: Partial<PhoneRow>): Promise<PhoneRow> {
  const { data, error } = await db
    .from('phones')
    .update(fields)
    .eq('id', row.id)
    .eq('lease_until', lease)
    .select('*')
  if (error) throw new Error(`phone write failed: ${error.message}`)
  if (!data?.length) throw new PhoneLeaseLost()
  return data[0]!
}

/** Bump the failure count and schedule the retry, or land on `terminal` once the
 *  step has failed enough. Returns the updated row. */
async function failStep(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  message: string,
  terminal: Partial<PhoneRow>
): Promise<PhoneRow> {
  const attempts = (row.attempts ?? 0) + 1
  if (attempts > MAX_STEP_ATTEMPTS) {
    return patch(db, row, lease, { ...terminal, attempts: 0, error: message.slice(0, 500) })
  }
  const delay = Math.min(backoffMs(BACKOFF_BASE_MS, attempts), BACKOFF_CAP_MS)
  return patch(db, row, lease, { attempts, error: message.slice(0, 500), next_run_at: iso(deps.now() + delay) })
}

async function rentCents(deps: PhoneDeps, row: PhoneRow): Promise<number | null> {
  const country = phoneCountry(deps.config, row.country_code)
  if (country?.monthlyCents) return country.monthlyCents
  if (!deps.twilio || !row.country_code) return null
  return deps.twilio.monthlyPriceCents(row.country_code, row.number_type === 'mobile' ? 'mobile' : 'local')
}

/** Charge one rent period. `key` makes the charge replay-safe. */
async function chargeRent(
  deps: PhoneDeps,
  row: PhoneRow,
  key: string,
  route: string
): Promise<{ ok: true; credits: number; cents: number } | { ok: false; credits: number }> {
  const cents = await rentCents(deps, row)
  if (cents === null) throw new Error(`No number price known for ${row.country_code}`)
  const credits = numberRentCredits(cents)
  const result = await deps.charge(row.user_id, {
    credits,
    min: credits,
    kind: 'phone',
    model: RENT_MODEL,
    label: `Phone number rent ${phoneLabel(row)}`,
    route,
    idempotencyKey: key,
    usage: { ...zeroUsage(), phone: { phoneId: row.id, kind: 'rent', cents, number: row.phone_number ?? null } }
  })
  if (result.insufficient || result.charged < credits) return { ok: false, credits }
  await deps.writeUsageDoc(row.user_id, {
    id: `usage:${key}`,
    time: deps.now(),
    kind: 'phone',
    mode: 'platform',
    model: RENT_MODEL,
    label: `Phone number rent ${phoneLabel(row)}`,
    phoneId: row.id,
    credits,
    usage: zeroUsage(),
    phone: { kind: 'rent', cents, number: row.phone_number ?? null, period: key }
  })
  return { ok: true, credits, cents }
}

/**
 * Charge the device minutes elapsed since the metering cursor. Returns the new
 * cursor plus whether the account could not pay in full. `final` charges the
 * remainder (rounded up, at least one minute) when the session has ended.
 */
async function meter(
  deps: PhoneDeps,
  row: PhoneRow,
  route: string,
  final = false
): Promise<{ billedUntil: string | null; insufficient: boolean }> {
  const cursor = ms(row.billed_until)
  if (cursor === null) return { billedUntil: row.billed_until, insufficient: false }
  const now = deps.now()
  const elapsedMin = (now - cursor) / 60_000
  let minutes = final ? Math.max(1, Math.ceil(elapsedMin)) : Math.floor(elapsedMin)
  if (minutes < 1) return { billedUntil: row.billed_until, insufficient: false }
  minutes = Math.min(minutes, MAX_CATCHUP_MINUTES)
  const cents = minutes * deps.config.genymotion.minuteCents
  const credits = deviceMinutesCredits(minutes, deps.config.genymotion.minuteCents)
  const result = await deps.charge(row.user_id, {
    credits,
    min: 1,
    kind: 'phone',
    model: MINUTE_MODEL,
    label: `Phone ${phoneLabel(row)} · ${minutes} min`,
    route,
    idempotencyKey: `phone:${row.id}:on:${row.billed_until}`,
    usage: {
      ...zeroUsage(),
      phone: {
        phoneId: row.id,
        kind: 'minutes',
        instanceUuid: row.geny_instance_uuid,
        minutes,
        cents,
        from: row.billed_until,
        number: row.phone_number ?? null
      }
    }
  })
  const billedUntil = iso(final ? now : cursor + minutes * 60_000)
  const sessionStart = ms(row.online_since) ?? cursor
  const sessionMinutes = Math.max(1, Math.round((Date.parse(billedUntil) - sessionStart) / 60_000))
  await deps.writeUsageDoc(row.user_id, {
    id: `usage:phone:${row.id}:session:${row.online_since ?? row.billed_until}`,
    time: now,
    kind: 'phone',
    mode: 'platform',
    model: MINUTE_MODEL,
    label: `Phone ${phoneLabel(row)} · ${sessionMinutes} min`,
    phoneId: row.id,
    credits: deviceMinutesCredits(sessionMinutes, deps.config.genymotion.minuteCents),
    usage: zeroUsage(),
    phone: { kind: 'minutes', minutes: sessionMinutes, instanceUuid: row.geny_instance_uuid, since: row.online_since }
  })
  return { billedUntil, insufficient: result.insufficient || result.charged < credits }
}

/** The session is over (device gone or saved): settle the last minutes and clear
 *  the instance. `status` is where the row lands. */
async function endSession(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  route: string,
  extra: Partial<PhoneRow>
): Promise<PhoneRow> {
  const { billedUntil } = await meter(deps, row, route, true)
  // No number, no rent: a device-only phone always comes back to ready.
  const stillRentPaid = !phoneHasNumber(row) || (ms(row.rent_paid_until) ?? 0) > deps.now()
  const status = phoneHasNumber(row) && (row.pause_reason === 'rent' || !stillRentPaid) ? 'suspended' : 'ready'
  return patch(db, row, lease, {
    status,
    power: 'off',
    geny_instance_uuid: null,
    instance_state: null,
    online_since: null,
    billed_until: null,
    last_seen_at: null,
    attempts: 0,
    next_run_at: status === 'suspended' ? iso(deps.now()) : offNextRun(deps, row),
    ...extra,
    ...(status === 'suspended'
      ? {
        pause_reason: 'rent',
        rent_grace_until: row.rent_grace_until ?? iso(deps.now() + deps.config.phones.rentGraceDays * 24 * 60 * 60 * 1000)
      }
      : {}),
    ...(billedUntil ? {} : {})
  })
}

/** Ask the device to save and stop. The row moves to `stopping`; the final tick
 *  runs when OFFLINE is observed. */
async function beginStop(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  route: string,
  pause: PhoneRow['pause_reason'] | undefined,
  billedUntil: string | null
): Promise<PhoneRow> {
  if (!row.geny_instance_uuid) return endSession(db, deps, { ...row, billed_until: billedUntil }, lease, route, pause ? { pause_reason: pause } : {})
  await deps.geny.saveInstance(row.geny_instance_uuid)
  return patch(db, row, lease, {
    status: 'stopping',
    power: 'off',
    instance_state: 'SAVING',
    billed_until: billedUntil,
    attempts: 0,
    ...(pause ? { pause_reason: pause } : {}),
    next_run_at: iso(deps.now() + STEP_SOON_MS)
  })
}

// ---- the steps ---------------------------------------------------------------------

async function stepProvisioning(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  const withNumber = phoneHasNumber(row)

  if (withNumber && !row.rent_paid_until) {
    const rent = await chargeRent(deps, row, `phone:${row.id}:rent:first`, route)
    if (!rent.ok) {
      return patch(db, row, lease, {
        status: 'error',
        error: 'insufficient_credits',
        phase: 'rent',
        next_run_at: iso(now + STEP_SUSPENDED_MS)
      })
    }
    return patch(db, row, lease, { rent_paid_until: iso(now + RENT_PERIOD_MS), phase: 'number', attempts: 0, error: null, next_run_at: iso(now) })
  }

  if (withNumber && !row.twilio_number_sid) {
    const country = phoneCountry(deps.config, row.country_code)
    if (!country) return patch(db, row, lease, { status: 'error', error: 'country_unavailable', phase: 'number' })
    try {
      const twilio = numberProvider(deps)
      let bought = await twilio.findByFriendlyName(friendlyName(row))
      if (!bought) {
        const type = country.type
        const candidates = await twilio.searchNumbers(country.cc, type, 5)
        const pick = candidates.find((c) => c.capabilities.sms) ?? candidates[0]
        if (!pick) {
          await deps.refund(row.user_id, { credits: numberRentCredits((await rentCents(deps, row)) ?? 0), idempotencyKey: `phone:${row.id}:rent:first:refund`, label: 'Phone number rent refund' })
          return patch(db, row, lease, { status: 'error', error: 'no_numbers', phase: 'number', rent_paid_until: null })
        }
        if (!deps.config.twilio) throw new Error('numbers_not_configured')
        const urls = phoneWebhookUrls(deps.config.twilio)
        bought = await twilio.buyNumber({
          phoneNumber: pick.phoneNumber,
          friendlyName: friendlyName(row),
          smsUrl: urls.sms,
          voiceUrl: urls.voice,
          ...(country.addressSid ? { addressSid: country.addressSid } : {}),
          ...(country.bundleSid ? { bundleSid: country.bundleSid } : {})
        })
      }
      return patch(db, row, lease, {
        twilio_number_sid: bought.sid,
        phone_number: bought.phoneNumber,
        phase: 'image',
        attempts: 0,
        error: null,
        next_run_at: iso(now)
      })
    } catch (err) {
      if (err instanceof TwilioError && !err.retryable) {
        const regulatory = err.code !== null && TWILIO_REGULATORY_CODES.has(err.code)
        await deps.refund(row.user_id, { credits: numberRentCredits((await rentCents(deps, row)) ?? 0), idempotencyKey: `phone:${row.id}:rent:first:refund`, label: 'Phone number rent refund' })
        return patch(db, row, lease, {
          status: 'error',
          error: regulatory ? 'regulatory' : `number_purchase: ${err.message}`.slice(0, 500),
          phase: 'number',
          rent_paid_until: null
        })
      }
      return failStep(db, deps, row, lease, err instanceof Error ? err.message : String(err), { status: 'error', phase: 'number' })
    }
  }

  if (!row.geny_image_uuid) {
    try {
      const existing = await deps.geny.findImageByName(imageName(row))
      const image = existing ?? (await deps.geny.duplicateImage(deps.config.genymotion.goldenImageUuid, imageName(row)))
      return patch(db, row, lease, { geny_image_uuid: image.uuid, phase: 'image_wait', attempts: 0, error: null, next_run_at: iso(now + STEP_IMAGE_WAIT_MS) })
    } catch (err) {
      return failStep(db, deps, row, lease, err instanceof Error ? err.message : String(err), { status: 'error', phase: 'image' })
    }
  }

  // Recipe: wait for the image, then create.
  try {
    const image = await deps.geny.getImage(row.geny_image_uuid)
    if (!image) return patch(db, row, lease, { status: 'error', error: 'image_missing', phase: 'image_wait', geny_image_uuid: null })
    if (genyImageFailed(image)) return patch(db, row, lease, { status: 'error', error: 'image_failed', phase: 'image_wait' })
    if (!genyImageReady(image)) {
      const waits = (row.attempts ?? 0) + 1
      if (waits > IMAGE_WAIT_MAX) return patch(db, row, lease, { status: 'error', error: 'image_timeout', phase: 'image_wait', attempts: 0 })
      return patch(db, row, lease, { attempts: waits, next_run_at: iso(now + STEP_IMAGE_WAIT_MS) })
    }
    const recipe =
      (await deps.geny.findRecipeByName(imageName(row))) ??
      (await deps.geny.createRecipe({
        hardwareProfileUuid: deps.config.genymotion.hardwareProfileUuid,
        osImageUuid: row.geny_image_uuid,
        name: imageName(row)
      }))
    return patch(db, row, lease, {
      geny_recipe_uuid: recipe.uuid,
      status: 'ready',
      phase: null,
      attempts: 0,
      error: null,
      next_run_at: offNextRun(deps, row)
    })
  } catch (err) {
    return failStep(db, deps, row, lease, err instanceof Error ? err.message : String(err), { status: 'error', phase: 'recipe' })
  }
}

async function stepReady(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()

  if (row.power === 'on') {
    if (!row.geny_recipe_uuid) return patch(db, row, lease, { status: 'error', error: 'recipe_missing', power: 'off' })
    try {
      const existing = await deps.geny.findInstanceByName(instanceName(row))
      const instance =
        existing && !GENY_DEAD_STATES.has(existing.state)
          ? existing
          : await deps.geny.startDisposable(row.geny_recipe_uuid, {
            instanceName: instanceName(row),
            timeouts: { global: deps.config.genymotion.timeoutGlobal, inactivity: deps.config.genymotion.timeoutInactivity }
          })
      return patch(db, row, lease, {
        geny_instance_uuid: instance.uuid,
        instance_state: instance.state,
        status: 'starting',
        online_since: iso(now),
        billed_until: iso(now),
        last_seen_at: iso(now),
        pause_reason: null,
        attempts: 0,
        error: null,
        next_run_at: iso(now + STEP_SOON_MS)
      })
    } catch (err) {
      const noSlot = err instanceof GenymotionError && (err.status === 404 || err.status === 409)
      const attempts = (row.attempts ?? 0) + 1
      if (noSlot && attempts <= MAX_STEP_ATTEMPTS) {
        return patch(db, row, lease, { attempts, error: 'no_slots', next_run_at: iso(now + STEP_NO_SLOT_MS) })
      }
      if (noSlot) {
        return patch(db, row, lease, { power: 'off', pause_reason: 'session_cap', error: 'no_slots', attempts: 0, next_run_at: offNextRun(deps, row) })
      }
      return failStep(db, deps, row, lease, err instanceof Error ? err.message : String(err), { power: 'off', pause_reason: 'provider' })
    }
  }

  // Off: only the rent can be due — and only with a number.
  if (!phoneHasNumber(row)) return patch(db, row, lease, { next_run_at: offNextRun(deps, row) })
  const paidUntil = ms(row.rent_paid_until) ?? 0
  if (paidUntil <= now) {
    const rent = await chargeRent(deps, row, `phone:${row.id}:rent:${row.rent_paid_until}`, route)
    if (!rent.ok) {
      return patch(db, row, lease, {
        status: 'suspended',
        pause_reason: 'rent',
        rent_grace_until: iso(now + deps.config.phones.rentGraceDays * 24 * 60 * 60 * 1000),
        next_run_at: iso(now + STEP_SUSPENDED_MS)
      })
    }
    const nextPaid = iso(Math.max(paidUntil, now) + RENT_PERIOD_MS)
    return patch(db, row, lease, { rent_paid_until: nextPaid, rent_grace_until: null, next_run_at: nextPaid })
  }
  return patch(db, row, lease, { next_run_at: row.rent_paid_until! })
}

async function stepStarting(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  if (!row.geny_instance_uuid) return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'instance_missing' })
  const instance = await deps.geny.getInstance(row.geny_instance_uuid)
  if (!instance || GENY_DEAD_STATES.has(instance.state)) {
    return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'device_lost_before_online' })
  }
  if (row.power === 'off') {
    // Nothing to save yet — throw the half-booted session away.
    await deps.geny.stopDisposable(row.geny_instance_uuid)
    return endSession(db, deps, row, lease, route, {})
  }
  const { billedUntil, insufficient } = await meter(deps, row, route)
  if (insufficient) return beginStop(db, deps, { ...row, instance_state: instance.state }, lease, route, 'credits', billedUntil)
  if (instance.state === 'ONLINE') {
    return patch(db, row, lease, { status: 'online', instance_state: 'ONLINE', billed_until: billedUntil, attempts: 0, error: null, next_run_at: iso(now + STEP_ONLINE_MS) })
  }
  if ((ms(row.online_since) ?? now) + START_TIMEOUT_MS < now) {
    await deps.geny.stopDisposable(row.geny_instance_uuid)
    return endSession(db, deps, { ...row, billed_until: billedUntil }, lease, route, { pause_reason: 'provider', error: 'start_timeout' })
  }
  return patch(db, row, lease, { instance_state: instance.state, billed_until: billedUntil, next_run_at: iso(now + STEP_SOON_MS) })
}

async function stepOnline(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  const instanceUuid = row.geny_instance_uuid
  if (!instanceUuid) return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'instance_missing' })

  const { billedUntil, insufficient } = await meter(deps, row, route)
  if (insufficient) return beginStop(db, deps, row, lease, route, 'credits', billedUntil)
  if (row.power === 'off') return beginStop(db, deps, row, lease, route, undefined, billedUntil)

  const idleMs = deps.config.phones.idleMinutes * 60_000
  const seen = ms(row.last_seen_at) ?? ms(row.online_since) ?? now
  if (now - seen > idleMs) return beginStop(db, deps, row, lease, route, 'idle', billedUntil)

  const capMs = deps.config.phones.maxSessionMinutes * 60_000
  if (now - (ms(row.online_since) ?? now) > capMs) return beginStop(db, deps, row, lease, route, 'session_cap', billedUntil)

  if (phoneHasNumber(row) && (ms(row.rent_paid_until) ?? 0) <= now) {
    const rent = await chargeRent(deps, row, `phone:${row.id}:rent:${row.rent_paid_until}`, route)
    if (!rent.ok) return beginStop(db, deps, row, lease, route, 'rent', billedUntil)
    row = await patch(db, row, lease, { rent_paid_until: iso(now + RENT_PERIOD_MS), rent_grace_until: null, billed_until: billedUntil })
  }

  const instance = await deps.geny.getInstance(instanceUuid)
  if (!instance || GENY_DEAD_STATES.has(instance.state)) {
    return endSession(db, deps, { ...row, billed_until: billedUntil }, lease, route, {
      pause_reason: 'provider',
      error: 'device_lost'
    })
  }
  return patch(db, row, lease, { instance_state: instance.state, billed_until: billedUntil, attempts: 0, next_run_at: iso(now + STEP_ONLINE_MS) })
}

async function stepStopping(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  if (!row.geny_instance_uuid) return endSession(db, deps, row, lease, route, {})
  const instance = await deps.geny.getInstance(row.geny_instance_uuid)
  if (!instance || instance.state === 'OFFLINE' || instance.state === 'RECYCLED') {
    return endSession(db, deps, row, lease, route, {})
  }
  if (instance.state === 'ERROR' || instance.state === 'EXPIRED' || instance.state === 'REVOKED') {
    await deps.geny.stopDisposable(row.geny_instance_uuid)
    return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'save_failed' })
  }
  const waits = (row.attempts ?? 0) + 1
  if (waits * STEP_SOON_MS > STOP_TIMEOUT_MS) {
    await deps.geny.stopDisposable(row.geny_instance_uuid)
    return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'save_timeout' })
  }
  const { billedUntil } = await meter(deps, row, route)
  return patch(db, row, lease, { instance_state: instance.state, billed_until: billedUntil, attempts: waits, next_run_at: iso(now + STEP_SOON_MS) })
}

async function stepSuspended(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  // Suspension is for unpaid rent; a phone without a number owes none.
  if (!phoneHasNumber(row)) {
    return patch(db, row, lease, { status: 'ready', pause_reason: null, rent_grace_until: null, next_run_at: offNextRun(deps, row) })
  }
  if ((ms(row.rent_grace_until) ?? Number.POSITIVE_INFINITY) <= now) {
    return patch(db, row, lease, { status: 'deleting', power: 'off', phase: null, next_run_at: iso(now) })
  }
  const rent = await chargeRent(deps, row, `phone:${row.id}:rent:${row.rent_paid_until}`, route)
  if (!rent.ok) return patch(db, row, lease, { next_run_at: iso(now + STEP_SUSPENDED_MS) })
  const nextPaid = iso(now + RENT_PERIOD_MS)
  return patch(db, row, lease, {
    status: 'ready',
    pause_reason: null,
    error: null,
    rent_paid_until: nextPaid,
    rent_grace_until: null,
    next_run_at: nextPaid
  })
}

async function stepDeleting(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string): Promise<PhoneRow | null> {
  const now = deps.now()
  try {
    if (row.geny_instance_uuid) {
      await deps.geny.stopDisposable(row.geny_instance_uuid)
      return patch(db, row, lease, { geny_instance_uuid: null, instance_state: null, phase: 'recipe', next_run_at: iso(now) })
    }
    if (row.geny_recipe_uuid) {
      await deps.geny.deleteRecipe(row.geny_recipe_uuid, { deleteOsImage: true })
      return patch(db, row, lease, { geny_recipe_uuid: null, geny_image_uuid: null, phase: 'number', next_run_at: iso(now) })
    }
    if (row.geny_image_uuid) {
      await deps.geny.deleteImage(row.geny_image_uuid)
      return patch(db, row, lease, { geny_image_uuid: null, phase: 'number', next_run_at: iso(now) })
    }
    if (row.twilio_number_sid) {
      await numberProvider(deps).releaseNumber(row.twilio_number_sid)
      return patch(db, row, lease, { twilio_number_sid: null, phase: null, next_run_at: iso(now) })
    }
  } catch (err) {
    // Teardown never gives up: back off, keep the ids, try again.
    const attempts = (row.attempts ?? 0) + 1
    const delay = Math.min(backoffMs(BACKOFF_BASE_MS, attempts), 6 * 60 * 60 * 1000)
    if (attempts > MAX_STEP_ATTEMPTS) console.error('[phones] teardown keeps failing', row.id, err instanceof Error ? err.message : err)
    return patch(db, row, lease, { attempts, error: (err instanceof Error ? err.message : String(err)).slice(0, 500), next_run_at: iso(now + delay) })
  }
  const { error } = await db.from('phones').delete().eq('id', row.id).eq('lease_until', lease)
  if (error) throw new Error(`phone delete failed: ${error.message}`)
  return null
}

/**
 * Advance `row` one step. The caller holds `lease` (see claimPhone) and releases
 * it afterwards. `route` labels the charges this step makes.
 */
export async function advancePhone(
  db: PhoneDb,
  row: PhoneRow,
  lease: string,
  deps: PhoneDeps,
  route: string
): Promise<AdvanceOutcome> {
  switch (row.status) {
    case 'provisioning':
      return { row: await stepProvisioning(db, deps, row, lease, route) }
    case 'ready':
      return { row: await stepReady(db, deps, row, lease, route) }
    case 'starting':
      return { row: await stepStarting(db, deps, row, lease, route) }
    case 'online':
      return { row: await stepOnline(db, deps, row, lease, route) }
    case 'stopping':
      return { row: await stepStopping(db, deps, row, lease, route) }
    case 'suspended':
      return { row: await stepSuspended(db, deps, row, lease, route) }
    case 'deleting':
      return { row: await stepDeleting(db, deps, row, lease) }
    case 'error':
    default:
      return { row }
  }
}

/** Is there anything a step could do for this row right now? */
export function phoneHasWork(row: PhoneRow, nowMs: number): boolean {
  if (row.status === 'error') return false
  const due = ms(row.next_run_at)
  return due === null || due <= nowMs
}
