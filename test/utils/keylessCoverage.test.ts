// @vitest-environment node
//
// THE COVERAGE GUARD for keyless connectors.
//
// A venue whose adapter declares `requiresKey: false` is one a user can drop into
// a widget with no credential and no setup — which also makes it the venue whose
// quiet death nobody notices. There is no key to expire, no connect step to fail,
// no error in anyone's inbox: the upstream changes a field name or retires a host,
// the mapper returns an empty array, and the widget just renders nothing. That is
// exactly how LMAX Exchange came to advertise keyless FX data while serving 204 No
// Content all weekend, and how Kalshi charts went blank when its candlestick
// payload switched to *_dollars strings.
//
// test/live/* answers "does it still work?" against the real internet. This file
// answers the question that keeps that suite honest: "is every keyless venue
// actually IN it?" It is HERMETIC — no network — so it runs on every CI build and
// fails the moment a new keyless adapter is registered without live coverage.
//
// Adding a keyless connector? Add a live test for it, then list it below. If a
// venue genuinely cannot be verified unattended, put it in UNVERIFIABLE with the
// reason — an explicit, reviewed exemption rather than a silent gap.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PROVIDERS } from '~/connections/providers'
import apiConnectors from '~/assets/connections/api_connectors.json'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** The live suite files that together must name every keyless venue. */
const LIVE_FILES = [
  'test/live/live-markets.test.ts',
  'test/live/live-social.test.ts',
  'test/live/live-openData.test.ts',
  'test/live/live-wallets.test.ts',
  'test/live/live-serverside.test.ts',
  'test/live/live-apiConnectors.test.ts'
]

/**
 * The keyless API connectors are covered by DATA, not by name: live-apiConnectors.test.ts
 * iterates every keyless entry of api_connectors.json and calls each of its actions. So an
 * entry there counts as covered — provided that file still reads the JSON.
 */
const DATA_DRIVEN_LIVE = { file: 'test/live/live-apiConnectors.test.ts', reads: 'api_connectors.json' }
const API_CONNECTOR_KEYLESS = new Set(
  (apiConnectors as unknown as { connectors: { id: string; auth?: unknown }[] }).connectors
    .filter((c) => !c.auth)
    .map((c) => c.id)
)

/**
 * Keyless venues that CANNOT be verified by an unattended live test, with the
 * reason. Keep this list tiny and argued — every entry is a venue whose breakage
 * a user finds before we do. (Empty today: every keyless connector is covered.
 * The wallet venues are NOT here because they are not keyless — they take a
 * public address, so `requiresKey` is true and this guard never sees them.)
 */
const UNVERIFIABLE: Record<string, string> = {}

/** Venue ids that are ALIASES of another adapter, not their own connector. */
const ALIASES = new Set(['polygon_io'])

/**
 * The spellings a live test may refer to a venue by. Registry ids are
 * underscored (`curve_finance`), but the adapter FILES and the venues'
 * human names are hyphenated (`curve-finance`, "open-meteo"), and a test
 * legitimately reaches a venue through either. Accepting both is what keeps this
 * a check on COVERAGE rather than on naming style.
 */
function venueNeedles(id: string): string[] {
  return id.includes('_') ? [id, id.replace(/_/g, '-')] : [id]
}

/** Every registered adapter that serves data without a credential. */
function keylessVenueIds(): string[] {
  return Object.entries(PROVIDERS)
    .filter(([id, p]) => !!p && p.requiresKey === false && !ALIASES.has(id))
    .map(([id]) => id)
    .sort()
}

/** The concatenated source of the live suite — what we search for venue names. */
function liveSuiteSource(): string {
  return LIVE_FILES.map((f) => readFileSync(`${root}/${f}`, 'utf8')).join('\n')
}

describe('keyless connector coverage', () => {
  it('every keyless venue is named by the live suite (or explicitly exempted)', () => {
    const source = liveSuiteSource()
    const dataDriven = readFileSync(`${root}/${DATA_DRIVEN_LIVE.file}`, 'utf8').includes(DATA_DRIVEN_LIVE.reads)
    const missing = keylessVenueIds().filter((id) => {
      if (id in UNVERIFIABLE) return false
      if (dataDriven && API_CONNECTOR_KEYLESS.has(id)) return false
      // A venue counts as covered when the live suite mentions it — every test
      // imports that adapter's own mappers, so the venue's name appears in the
      // import path or the describe title. This is deliberately a TRIPWIRE for
      // "forgot entirely", not proof the test is thorough: deriving it from the
      // registry rather than a parallel hand-kept list is what makes it survive
      // a new connector landing.
      return !venueNeedles(id).some((needle) => source.includes(needle))
    })
    expect(
      missing,
      `These keyless connectors have NO live test: ${missing.join(', ')}. ` +
        'A keyless venue fails silently — add a test to test/live/* that drives its real endpoint ' +
        "through the adapter's own mappers, or add it to UNVERIFIABLE with a reason."
    ).toEqual([])
  })

  it('every exemption still refers to a real keyless venue', () => {
    // Stops the exemption list from outliving what it exempts: a stale entry is
    // an invisible hole the moment that id is reused or the venue gains a key.
    const keyless = new Set(keylessVenueIds())
    const stale = Object.keys(UNVERIFIABLE).filter((id) => !keyless.has(id))
    expect(stale, `UNVERIFIABLE lists venues that are no longer keyless adapters: ${stale.join(', ')}`).toEqual([])
  })

  it('the live suite files it depends on all exist', () => {
    // The guard is only as good as its inputs: a renamed live file would make
    // every venue look "uncovered", or (worse) an emptied one would silently
    // pass nothing. Reading them is the check.
    for (const f of LIVE_FILES) {
      const src = readFileSync(`${root}/${f}`, 'utf8')
      expect(src.length, `${f} is empty`).toBeGreaterThan(500)
      expect(src, `${f} does not gate on the NEXOW_LIVE flag`).toContain('describe.runIf(LIVE)')
    }
  })

  it('keyless venues declare no required credential fields', () => {
    // The invariant behind "keyless": if an adapter asks for a field, the connect
    // form blocks on it and the venue is not actually usable with zero setup.
    // (Optional fields are fine — Lemmy/Mastodon take an optional instance host.)
    for (const id of keylessVenueIds()) {
      const required = (PROVIDERS[id]!.fields ?? []).filter((f) => !f.optional)
      expect(required.map((f) => f.key), `${id} claims to be keyless but requires: ${required.map((f) => f.key).join(', ')}`).toEqual([])
    }
  })
})
