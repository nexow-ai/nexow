// @vitest-environment node
//
// Proposals created outside Nexow (Realms UI, scripts): only OPEN ones Nexow does
// not already track are recorded for the council.

import { describe, expect, it } from 'vitest'
import { foreignProposals } from '../../../server/utils/dao/foreign'
import { REALMS_STATE } from '~/dao/states'

describe('foreignProposals', () => {
  it('returns open proposals Nexow does not know', () => {
    const onChain = [
      { pubkey: 'known', state: REALMS_STATE.Voting },
      { pubkey: 'outside-voting', state: REALMS_STATE.Voting },
      { pubkey: 'outside-draft', state: REALMS_STATE.Draft },
      { pubkey: 'outside-passed', state: REALMS_STATE.Succeeded },
      { pubkey: 'outside-done', state: REALMS_STATE.Completed },
      { pubkey: 'outside-defeated', state: REALMS_STATE.Defeated }
    ]
    expect(foreignProposals(onChain, new Set(['known'])).map(p => p.pubkey)).toEqual(['outside-voting', 'outside-draft', 'outside-passed'])
  })

  it('returns nothing when every proposal is tracked', () => {
    expect(foreignProposals([{ pubkey: 'a', state: REALMS_STATE.Voting }], new Set(['a']))).toEqual([])
  })
})
