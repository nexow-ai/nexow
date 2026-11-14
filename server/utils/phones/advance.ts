// The phone step function: one call moves a phone ONE step toward what the user
// asked for, and records what it did before it does anything else.
//
// It is driven from three places — the phones:tick sweep (production cron), the
// owner's browser calling /sync while a phone widget is on screen, and the viewer
// heartbeat — because scheduled tasks never run on dev or staging. That is why it
// is a step function rather than a workflow: whoever holds the lease can advance
// the row, and the row is the only state there is. The production sweep runs the
// code on `main` against the SAME database as dev, so the row shape (statuses,
// phases, column meanings) must stay readable by the previous version too.
//
// Rules the money and the user's data depend on:
//
//   * at most ONE provider mutation per call, and its id is written to the row
//     (conditioned on the lease) the instant the provider answers. A retried
//     step finds the id and skips the purchase; a step whose write was lost
//     ADOPTS the resource by its deterministic name instead of buying again;
//   * metering moves the cursor BEFORE it charges (write-ahead), under a key
//     derived from the window's start, so a crash between the two can only ever
//     under-bill — never double-charge, never misread a replay as "can't pay";
//   * the device bills at the provider from start-disposable until it is gone, so
//     the cursor starts at start and the final tick runs when it is observed gone;
//   * PERSISTENCE: a power-off, an idle stop, a cap — every stop we choose — is a
//     SAVE (the instance is written back into the phone's own image). The session
//     only ends once the instance is gone AND the image reads READY again, so the
//     next power-on boots the saved disk. Liveness is checked before any save: a
//     device that already died cannot be saved and must not wedge the row;
//   * Genymotion's own timeouts stop WITHOUT saving, so ours come first: see
//     genyTimeouts (config.ts);
//   * the user's intent (`power`, delete) is written lease-free by the routes; a
//     step never clobbers a newer intent (see patch) — so "Power on" pressed while
//     the phone is saving queues a restart instead of being lost;
//   * a phone WITHOUT a number (phoneHasNumber false — the "Android device only"
//     choice) never charges rent and never reaches the number provider.
//
// `last_seen_at` is the viewer heartbeat while a phone is online, and the moment
// the stop was requested while it is `stopping` (nothing heartbeats then).
//
// Pure in the ways that matter for tests: every provider, the ledger and the
// clock arrive through `PhoneDeps`.

import type { Json } from '~/types/database.types'
import { deviceMinutesCredits, numberRentCredits } from '~/billing/phonePricing'
import { backoffMs } from '~/bots/health'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import type { FlatChargeInput, FlatChargeResult } from '../billing/credits'
import type { PhoneDb, PhoneRow } from './claim'
import { genyTimeouts, phoneCountry, phoneWebhookUrls, type PhonesConfig } from './config'
import { TwilioError, TWILIO_NUMBER_TAKEN_CODES, TWILIO_REGULATORY_CODES, type TwilioClient } from './twilio'
import {
  GENY_ENDING_STATES,
  GenymotionError,
  genyImageFailed,
  genyImageReady,
  genyInstanceGone,
  type GenyInstance,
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
  /** Devices running platform-wide right now (rows starting/online/stopping).
   *  Absent: no platform cap is enforced inside the step. */
  onlineCount?: () => Promise<number>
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
/** Waiting for a free device slot gives up after this many minutes of tries. */
const NO_SLOT_MAX_ATTEMPTS = 30
const BACKOFF_BASE_MS = 60_000
const BACKOFF_CAP_MS = 10 * 60 * 1000
/** Waits (× STEP_IMAGE_WAIT_MS) before a stuck image duplicate is given up on. */
const IMAGE_WAIT_MAX = 80
const START_TIMEOUT_MS = 10 * 60 * 1000
/** Wall clock a save may take before the device is stopped without it. */
const SAVE_TIMEOUT_MS = 25 * 60 * 1000
/** Wall clock the saved image may take to read READY after the instance is gone. */
const SAVE_IMAGE_TIMEOUT_MS = 20 * 60 * 1000
/** A metering tick never charges more than this at once (a lost sweep is not a bill). */
const MAX_CATCHUP_MINUTES = 60

const MINUTE_MODEL = 'genymotion-android'
const RENT_MODEL = 'twilio-number'

/** Fields that record what HAPPENED at a provider or in the ledger. When a step
 *  loses a race with a delete, these still land — the teardown needs the ids. */
const FACT_FIELDS = [
  'twilio_number_sid',
  'phone_number',
  'geny_image_uuid',
  'geny_recipe_uuid',
  'geny_instance_uuid',
  'instance_state',
  'online_since',
  'billed_until',
  'rent_paid_until'
] as const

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

/** The first-rent idempotency key. `rent_epoch` moves when a refunded phone is
 *  retried, so the new attempt is a new charge (0 / absent keeps the old key). */
function firstRentKey(row: PhoneRow): string {
  const epoch = Number((row as { rent_epoch?: number | null }).rent_epoch ?? 0)
  return `phone:${row.id}:rent:first${epoch > 0 ? `:${epoch}` : ''}`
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

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 500)
}

/**
 * The one write primitive: patch the row, conditioned on still holding the lease.
 *
 * It also refuses to clobber the user's newer intent. The routes write `power`
 * and `status: 'deleting'` without the lease, so a step that planned on an older
 * read could undo them. Two guards:
 *   * a patch that writes `power` only lands while `power` still reads what the
 *     step saw; otherwise it lands WITHOUT the power field (the user's wins);
 *   * a patch never lands on a row that became `deleting` under the step;
 *     instead only the provider FACTS are written (the teardown needs the ids)
 *     and the step reports a lost lease, so the next one plans the teardown.
 */
async function patch(db: PhoneDb, row: PhoneRow, lease: string, fields: Partial<PhoneRow>): Promise<PhoneRow> {
  const guardPower = 'power' in fields
  let query = db.from('phones').update(fields).eq('id', row.id).eq('lease_until', lease)
  if (row.status !== 'deleting') query = query.neq('status', 'deleting')
  if (guardPower) query = query.eq('power', row.power)
  const { data, error } = await query.select('*')
  if (error) throw new Error(`phone write failed: ${error.message}`)
  if (data?.length) return data[0]!

  // Lost something. Find out what, without trusting the step's snapshot.
  const { data: fresh } = await db.from('phones').select('*').eq('id', row.id).eq('lease_until', lease).maybeSingle()
  const current = fresh as PhoneRow | null
  if (!current) throw new PhoneLeaseLost()
  if (current.status === 'deleting' && row.status !== 'deleting') {
    const facts: Partial<PhoneRow> = {}
    for (const key of FACT_FIELDS) if (key in fields) (facts as Record<string, unknown>)[key] = fields[key]
    if (Object.keys(facts).length) {
      await db.from('phones').update({ ...facts, next_run_at: iso(Date.now()) }).eq('id', row.id).eq('lease_until', lease)
    }
    throw new PhoneLeaseLost()
  }
  if (guardPower && current.power !== row.power) {
    // The user changed their mind under us: theirs stands, and the next step
    // re-plans from it right away.
    const { power: _ignored, ...rest } = fields
    return patch(db, { ...row, power: current.power }, lease, { ...rest, next_run_at: iso(Date.now()) })
  }
  throw new PhoneLeaseLost()
}

/** Best-effort column a newer migration adds (0215): never fails the step. */
async function patchOptional(db: PhoneDb, row: PhoneRow, lease: string, fields: Record<string, unknown>): Promise<PhoneRow> {
  const { error } = await db.from('phones').update(fields as Partial<PhoneRow>).eq('id', row.id).eq('lease_until', lease)
  return error ? row : ({ ...row, ...fields } as PhoneRow)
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
    return patch(db, row, lease, { next_run_at: offNextRun(deps, row), ...terminal, attempts: 0, error: message.slice(0, 500) })
  }
  const delay = Math.min(backoffMs(BACKOFF_BASE_MS, attempts), BACKOFF_CAP_MS)
  return patch(db, row, lease, { attempts, error: message.slice(0, 500), next_run_at: iso(deps.now() + delay) })
}

async function rentCents(deps: PhoneDeps, row: PhoneRow): Promise<number | null> {
  const country = phoneCountry(deps.config, row.country_code, row.number_type)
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

/** One rent period on from `paidUntil` (or from now, when it already lapsed) —
 *  the same rule online, off and suspended. */
function nextRentDate(deps: PhoneDeps, row: PhoneRow): string {
  return iso(Math.max(ms(row.rent_paid_until) ?? 0, deps.now()) + RENT_PERIOD_MS)
}

/** Make sure a bought number still points at THIS deployment's webhooks (the base
 *  URL can change; a number bought elsewhere is adopted). Best-effort. */
async function ensureWebhooks(deps: PhoneDeps, sid: string): Promise<void> {
  if (!deps.twilio || !deps.config.twilio) return
  const want = phoneWebhookUrls(deps.config.twilio)
  try {
    const have = await deps.twilio.numberUrls(sid)
    if (have && (have.smsUrl !== want.sms || have.voiceUrl !== want.voice)) {
      await deps.twilio.updateNumberUrls(sid, { smsUrl: want.sms, voiceUrl: want.voice })
    }
  } catch (err) {
    console.warn('[phones] webhook re-point failed', sid, errorText(err))
  }
}

/**
 * Charge the device minutes elapsed since the metering cursor. The cursor moves
 * FIRST (lease-guarded), then the charge runs under a key on the window's start:
 * a crash in between leaves those minutes unbilled, never billed twice, and a
 * replay can never be misread as a short balance. `final` charges the remainder
 * (rounded up, at least one minute) when the session has ended.
 */
async function meter(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  route: string,
  final = false
): Promise<{ row: PhoneRow; insufficient: boolean }> {
  const cursor = ms(row.billed_until)
  if (cursor === null) return { row, insufficient: false }
  const now = deps.now()
  const elapsedMin = (now - cursor) / 60_000
  let minutes = final ? Math.max(1, Math.ceil(elapsedMin)) : Math.floor(elapsedMin)
  if (minutes < 1) return { row, insufficient: false }
  minutes = Math.min(minutes, MAX_CATCHUP_MINUTES)
  const from = row.billed_until!
  const to = iso(final ? Math.max(now, cursor) : cursor + minutes * 60_000)
  const moved = await patch(db, row, lease, { billed_until: to })

  const cents = minutes * deps.config.genymotion.minuteCents
  const credits = deviceMinutesCredits(minutes, deps.config.genymotion.minuteCents)
  const result = await deps.charge(row.user_id, {
    credits,
    min: 1,
    kind: 'phone',
    model: MINUTE_MODEL,
    label: `Phone ${phoneLabel(row)} · ${minutes} min`,
    route,
    idempotencyKey: `phone:${row.id}:on:${from}`,
    usage: {
      ...zeroUsage(),
      phone: { phoneId: row.id, kind: 'minutes', instanceUuid: row.geny_instance_uuid, minutes, cents, from, number: row.phone_number ?? null }
    }
  })
  const sessionStart = ms(row.online_since) ?? cursor
  const sessionMinutes = Math.max(1, Math.round((Date.parse(to) - sessionStart) / 60_000))
  await deps.writeUsageDoc(row.user_id, {
    id: `usage:phone:${row.id}:session:${row.online_since ?? from}`,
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
  return { row: moved, insufficient: result.insufficient || result.charged < credits }
}

/** Pause reasons that block an automatic restart (the user must act first). */
const BLOCKING_PAUSES = new Set(['credits', 'rent'])

/**
 * The session is over: settle the last minutes, clear the instance and land the
 * row on `ready` (or `suspended` for a number whose rent lapsed). A power-on the
 * user queued while the device was saving survives here — the row comes back
 * `ready` + `power: 'on'` and the next step boots the saved image.
 */
async function endSession(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  route: string,
  extra: Partial<PhoneRow>,
  opts: { saved?: boolean } = {}
): Promise<PhoneRow> {
  const metered = await meter(db, deps, row, lease, route, true)
  row = metered.row
  const pause = extra.pause_reason !== undefined ? extra.pause_reason : row.pause_reason
  // No number, no rent: a device-only phone always comes back to ready.
  const stillRentPaid = !phoneHasNumber(row) || (ms(row.rent_paid_until) ?? 0) > deps.now()
  const status = phoneHasNumber(row) && (pause === 'rent' || !stillRentPaid) ? 'suspended' : 'ready'
  const restart = status === 'ready' && row.power === 'on' && !BLOCKING_PAUSES.has(String(pause ?? '')) && !extra.error
  let next = await patch(db, row, lease, {
    status,
    power: restart ? 'on' : 'off',
    geny_instance_uuid: null,
    instance_state: null,
    online_since: null,
    billed_until: null,
    last_seen_at: null,
    attempts: 0,
    next_run_at: restart ? iso(deps.now()) : status === 'suspended' ? iso(deps.now()) : offNextRun(deps, row),
    ...extra,
    ...(restart ? { pause_reason: null, error: null } : {}),
    ...(status === 'suspended'
      ? {
        pause_reason: 'rent',
        rent_grace_until: row.rent_grace_until ?? iso(deps.now() + deps.config.phones.rentGraceDays * 24 * 60 * 60 * 1000)
      }
      : {})
  })
  if (opts.saved) next = await patchOptional(db, next, lease, { last_saved_at: iso(deps.now()) })
  return next
}

/** Ask the device to save and stop. The row moves to `stopping` (last_seen_at =
 *  when the stop was asked); the session ends once the instance is gone and the
 *  image is READY. A device that is already gone cannot be saved. */
async function beginStop(
  db: PhoneDb,
  deps: PhoneDeps,
  row: PhoneRow,
  lease: string,
  route: string,
  pause: PhoneRow['pause_reason'] | undefined
): Promise<PhoneRow> {
  const extra: Partial<PhoneRow> = pause ? { pause_reason: pause } : {}
  if (!row.geny_instance_uuid) return endSession(db, deps, row, lease, route, extra)
  const outcome = await deps.geny.saveInstance(row.geny_instance_uuid)
  if (outcome === 'gone') {
    return endSession(db, deps, row, lease, route, { ...extra, pause_reason: 'provider', error: 'device_lost' })
  }
  return patch(db, row, lease, {
    status: 'stopping',
    power: 'off',
    instance_state: 'SAVING',
    last_seen_at: iso(deps.now()),
    attempts: 0,
    ...extra,
    next_run_at: iso(deps.now() + STEP_SOON_MS)
  })
}

/** The instance ended without us asking (Genymotion's own timeout, a crash): what
 *  ran since the last save is gone. Settle and say so. */
function lostExtra(): Partial<PhoneRow> {
  return { pause_reason: 'provider', error: 'device_lost' }
}

// ---- the steps ---------------------------------------------------------------------

async function stepProvisioning(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  const withNumber = phoneHasNumber(row)

  if (withNumber && !row.rent_paid_until) {
    const rent = await chargeRent(deps, row, firstRentKey(row), route)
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
    const country = phoneCountry(deps.config, row.country_code, row.number_type)
    if (!country) return patch(db, row, lease, { status: 'error', error: 'country_unavailable', phase: 'number' })
    const refundRent = async () => {
      await deps.refund(row.user_id, {
        credits: numberRentCredits((await rentCents(deps, row)) ?? 0),
        idempotencyKey: `${firstRentKey(row)}:refund`,
        label: 'Phone number rent refund'
      })
    }
    try {
      const twilio = numberProvider(deps)
      let bought = await twilio.findByFriendlyName(friendlyName(row))
      if (bought) {
        await ensureWebhooks(deps, bought.sid)
      } else {
        const candidates = await twilio.searchNumbers(country.cc, country.type, 5, { excludeAddressRequired: !country.addressSid })
        const ordered = [...candidates.filter((c) => c.capabilities.sms), ...candidates.filter((c) => !c.capabilities.sms)]
        if (!ordered.length) {
          await refundRent()
          return patch(db, row, lease, { status: 'error', error: 'no_numbers', phase: 'number', rent_paid_until: null })
        }
        if (!deps.config.twilio) throw new Error('numbers_not_configured')
        const urls = phoneWebhookUrls(deps.config.twilio)
        // A number can be sold to someone else between the search and the buy;
        // the next candidate is worth a try. Only one purchase ever succeeds.
        let lastTaken: unknown = null
        for (const pick of ordered.slice(0, 3)) {
          try {
            bought = await twilio.buyNumber({
              phoneNumber: pick.phoneNumber,
              friendlyName: friendlyName(row),
              smsUrl: urls.sms,
              voiceUrl: urls.voice,
              ...(country.addressSid ? { addressSid: country.addressSid } : {}),
              ...(country.bundleSid ? { bundleSid: country.bundleSid } : {})
            })
            break
          } catch (err) {
            if (err instanceof TwilioError && err.code !== null && TWILIO_NUMBER_TAKEN_CODES.has(err.code)) {
              lastTaken = err
              continue
            }
            throw err
          }
        }
        if (!bought) throw lastTaken ?? new Error('no_numbers')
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
        const taken = err.code !== null && TWILIO_NUMBER_TAKEN_CODES.has(err.code)
        await refundRent()
        return patch(db, row, lease, {
          status: 'error',
          error: regulatory ? 'regulatory' : taken ? 'no_numbers' : `number_purchase: ${err.message}`.slice(0, 500),
          phase: 'number',
          rent_paid_until: null
        })
      }
      return failStep(db, deps, row, lease, errorText(err), { status: 'error', phase: 'number' })
    }
  }

  if (!row.geny_image_uuid) {
    try {
      const existing = await deps.geny.findImageByName(imageName(row))
      const image = existing ?? (await deps.geny.duplicateImage(deps.config.genymotion.goldenImageUuid, imageName(row)))
      // Duplicates are usually READY at once (measured): go straight to the recipe.
      const ready = genyImageReady(image)
      return patch(db, row, lease, {
        geny_image_uuid: image.uuid,
        phase: 'image_wait',
        attempts: 0,
        error: null,
        next_run_at: iso(now + (ready ? 0 : STEP_IMAGE_WAIT_MS))
      })
    } catch (err) {
      return failStep(db, deps, row, lease, errorText(err), { status: 'error', phase: 'image' })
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
      // A power-on queued while provisioning boots right away.
      next_run_at: row.power === 'on' ? iso(now) : offNextRun(deps, row)
    })
  } catch (err) {
    return failStep(db, deps, row, lease, errorText(err), { status: 'error', phase: 'recipe' })
  }
}

/** Waiting for a device slot: keep the user's power-on, retry every minute, and
 *  give up (power off, error kept) only after a long while. */
// `code` is `no_slots` (the platform is busy) or `provider_capacity` (the provider
// refuses even with none of ours running: the provider ACCOUNT has no device
// slots — an ops fix, not a busy minute).
async function waitForSlot(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, code = 'no_slots'): Promise<PhoneRow> {
  const attempts = (row.attempts ?? 0) + 1
  if (attempts > NO_SLOT_MAX_ATTEMPTS) {
    return patch(db, row, lease, { power: 'off', error: code, attempts: 0, next_run_at: offNextRun(deps, row) })
  }
  return patch(db, row, lease, { attempts, error: code, next_run_at: iso(deps.now() + STEP_NO_SLOT_MS) })
}

async function stepReady(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()

  if (row.power === 'on') {
    if (!row.geny_recipe_uuid) {
      // The recipe is gone (or never landed): rebuild it from the phone's image.
      return patch(db, row, lease, { status: 'provisioning', phase: row.geny_image_uuid ? 'image_wait' : 'image', attempts: 0, error: null, next_run_at: iso(now) })
    }
    if (deps.onlineCount && (await deps.onlineCount()) >= deps.config.genymotion.maxOnline) {
      return waitForSlot(db, deps, row, lease)
    }
    try {
      const existing = await deps.geny.findInstanceByName(instanceName(row))
      const instance =
        existing ??
        (await deps.geny.startDisposable(row.geny_recipe_uuid, {
          instanceName: instanceName(row),
          timeouts: genyTimeouts(deps.config)
        }))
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
      if (err instanceof GenymotionError && err.noSlot) {
        const ours = deps.onlineCount ? await deps.onlineCount().catch(() => null) : null
        if (ours === 0) console.error('[phones] the device provider refuses every start with none of ours running — check the Genymotion account licence/billing', err.message)
        return waitForSlot(db, deps, row, lease, ours === 0 ? 'provider_capacity' : 'no_slots')
      }
      if (err instanceof GenymotionError && err.status === 404) {
        // 404 on start: the recipe is gone. Rebuild it rather than call it busy.
        const recipe = await deps.geny.findRecipeByName(imageName(row)).catch(() => null)
        if (!recipe) {
          return patch(db, row, lease, { status: 'provisioning', phase: 'image_wait', geny_recipe_uuid: null, attempts: 0, error: null, next_run_at: iso(now) })
        }
      }
      return failStep(db, deps, row, lease, errorText(err), { power: 'off', pause_reason: 'provider' })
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
    if (row.twilio_number_sid) await ensureWebhooks(deps, row.twilio_number_sid)
    const nextPaid = nextRentDate(deps, row)
    return patch(db, row, lease, { rent_paid_until: nextPaid, rent_grace_until: null, next_run_at: nextPaid })
  }
  return patch(db, row, lease, { next_run_at: row.rent_paid_until! })
}

async function stepStarting(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  if (!row.geny_instance_uuid) return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'instance_missing' })
  const instance = await deps.geny.getInstance(row.geny_instance_uuid)
  if (genyInstanceGone(instance) || GENY_ENDING_STATES.has(instance!.state)) {
    // Nothing was used yet, so nothing was lost: the boot itself failed.
    return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'device_lost_before_online' })
  }
  if (row.power === 'off') {
    // Nothing to save yet — throw the half-booted session away.
    await deps.geny.stopDisposable(row.geny_instance_uuid)
    return endSession(db, deps, row, lease, route, {})
  }
  const metered = await meter(db, deps, row, lease, route)
  row = metered.row
  if (metered.insufficient) {
    // A booting device has nothing worth saving; don't let it run unpaid.
    await deps.geny.stopDisposable(row.geny_instance_uuid!)
    return endSession(db, deps, row, lease, route, { pause_reason: 'credits' })
  }
  if (instance!.state === 'ONLINE') {
    return patch(db, row, lease, { status: 'online', instance_state: 'ONLINE', attempts: 0, error: null, last_seen_at: iso(now), next_run_at: iso(now + STEP_ONLINE_MS) })
  }
  if ((ms(row.online_since) ?? now) + START_TIMEOUT_MS < now) {
    await deps.geny.stopDisposable(row.geny_instance_uuid!)
    return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'start_timeout' })
  }
  return patch(db, row, lease, { instance_state: instance!.state, next_run_at: iso(now + STEP_SOON_MS) })
}

async function stepOnline(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  const instanceUuid = row.geny_instance_uuid
  if (!instanceUuid) return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'instance_missing' })

  // Liveness FIRST: a device that already died cannot be saved, and asking it to
  // would fail every step forever.
  const instance: GenyInstance | null = await deps.geny.getInstance(instanceUuid)
  if (genyInstanceGone(instance)) return endSession(db, deps, row, lease, route, lostExtra())
  if (GENY_ENDING_STATES.has(instance!.state)) {
    // Someone else is stopping it: a save we lost track of (SAVING/SAVED — the
    // data is being kept), or the provider's own stop (STOPPING/DELETING — it is
    // not). Follow it down; the stop step settles when it is gone.
    const saving = instance!.state === 'SAVING' || instance!.state === 'SAVED'
    return patch(db, row, lease, {
      status: 'stopping',
      power: 'off',
      instance_state: instance!.state,
      last_seen_at: iso(now),
      attempts: 0,
      ...(saving ? {} : lostExtra()),
      next_run_at: iso(now + STEP_SOON_MS)
    })
  }

  const metered = await meter(db, deps, row, lease, route)
  row = metered.row
  if (metered.insufficient) return beginStop(db, deps, row, lease, route, 'credits')
  if (row.power === 'off') return beginStop(db, deps, row, lease, route, undefined)

  const idleMs = deps.config.phones.idleMinutes * 60_000
  const seen = ms(row.last_seen_at) ?? ms(row.online_since) ?? now
  if (now - seen > idleMs) return beginStop(db, deps, row, lease, route, 'idle')

  const capMs = deps.config.phones.maxSessionMinutes * 60_000
  if (now - (ms(row.online_since) ?? now) > capMs) return beginStop(db, deps, row, lease, route, 'session_cap')

  if (phoneHasNumber(row) && (ms(row.rent_paid_until) ?? 0) <= now) {
    const rent = await chargeRent(deps, row, `phone:${row.id}:rent:${row.rent_paid_until}`, route)
    if (!rent.ok) return beginStop(db, deps, row, lease, route, 'rent')
    row = await patch(db, row, lease, { rent_paid_until: nextRentDate(deps, row), rent_grace_until: null })
  }

  return patch(db, row, lease, { instance_state: instance!.state, attempts: 0, error: null, next_run_at: iso(now + STEP_ONLINE_MS) })
}

async function stepStopping(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  const now = deps.now()
  const askedAt = ms(row.last_seen_at) ?? ms(row.updated_at) ?? now
  // The provider stopped it without a save (see stepOnline): nothing new was kept.
  const lostBeforeSave = row.error === 'device_lost'

  if (row.geny_instance_uuid) {
    const instance = await deps.geny.getInstance(row.geny_instance_uuid)
    if (!genyInstanceGone(instance)) {
      if (now - askedAt > SAVE_TIMEOUT_MS) {
        // The save never finished: stop it so it stops billing, and say so.
        await deps.geny.stopDisposable(row.geny_instance_uuid)
        return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'save_timeout' })
      }
      const metered = await meter(db, deps, row, lease, route)
      return patch(db, metered.row, lease, { instance_state: instance!.state, next_run_at: iso(now + STEP_SOON_MS) })
    }
    const failed = !!instance && ['ERROR', 'EXPIRED', 'REVOKED'].includes(instance.state)
    if (failed || !row.geny_image_uuid) {
      return endSession(db, deps, row, lease, route, failed ? { pause_reason: 'provider', error: 'save_failed' } : {}, { saved: !failed && !lostBeforeSave })
    }
    // Gone: settle the minutes now (the device stopped billing), then wait for the
    // saved image below — in this same step when it is already READY.
    const metered = await meter(db, deps, row, lease, route, true)
    row = await patch(db, metered.row, lease, { geny_instance_uuid: null, billed_until: null, instance_state: 'SAVED' })
  }

  // The instance is gone; the save lands in the image. Boot nothing from it
  // until it reads READY again.
  if (row.geny_image_uuid) {
    const image = await deps.geny.getImage(row.geny_image_uuid)
    if (image && !genyImageReady(image) && !genyImageFailed(image) && now - askedAt <= SAVE_TIMEOUT_MS + SAVE_IMAGE_TIMEOUT_MS) {
      return patch(db, row, lease, { instance_state: 'SAVED', next_run_at: iso(now + STEP_SOON_MS) })
    }
    if (!image) return endSession(db, deps, row, lease, route, { status: 'error', error: 'image_missing', geny_image_uuid: null, geny_recipe_uuid: null })
    if (genyImageFailed(image)) return endSession(db, deps, row, lease, route, { pause_reason: 'provider', error: 'save_failed' })
  }
  return endSession(db, deps, row, lease, route, {}, { saved: !lostBeforeSave })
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
  const nextPaid = nextRentDate(deps, row)
  return patch(db, row, lease, {
    status: 'ready',
    pause_reason: null,
    error: null,
    rent_paid_until: nextPaid,
    rent_grace_until: null,
    next_run_at: nextPaid
  })
}

/** A failed phone that still HOLDS a number keeps paying for it, or lets it go:
 *  rent falls due like any other phone's, an unpaid one is suspended and torn
 *  down after the grace period. Nothing else moves an error row. */
async function stepError(db: PhoneDb, deps: PhoneDeps, row: PhoneRow, lease: string, route: string): Promise<PhoneRow> {
  if (!phoneHasNumber(row) || !row.twilio_number_sid) return row
  const now = deps.now()
  if ((ms(row.rent_paid_until) ?? 0) > now) return patch(db, row, lease, { next_run_at: row.rent_paid_until! })
  const rent = await chargeRent(deps, row, `phone:${row.id}:rent:${row.rent_paid_until}`, route)
  if (!rent.ok) {
    return patch(db, row, lease, {
      status: 'suspended',
      pause_reason: 'rent',
      rent_grace_until: iso(now + deps.config.phones.rentGraceDays * 24 * 60 * 60 * 1000),
      next_run_at: iso(now + STEP_SUSPENDED_MS)
    })
  }
  const nextPaid = nextRentDate(deps, row)
  return patch(db, row, lease, { rent_paid_until: nextPaid, next_run_at: nextPaid })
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
    if (attempts > MAX_STEP_ATTEMPTS) console.error('[phones] teardown keeps failing', row.id, errorText(err))
    return patch(db, row, lease, { attempts, error: errorText(err), next_run_at: iso(now + delay) })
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
      return { row: await stepError(db, deps, row, lease, route) }
    default:
      return { row }
  }
}

/** Is there anything a step could do for this row right now? An error row only
 *  ever has rent to settle — and only while it still holds a number. */
export function phoneHasWork(row: PhoneRow, nowMs: number): boolean {
  if (row.status === 'error' && !(phoneHasNumber(row) && row.twilio_number_sid)) return false
  const due = ms(row.next_run_at)
  return due === null || due <= nowMs
}
