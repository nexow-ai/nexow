// The ONE place the server imports the spl-governance SDK, by deep path.
//
// The package root (`@realms-today/spl-governance`) also re-exports its RPC helpers
// (api.ts), which pull in axios and a web3.js Connection — neither belongs in a
// Worker. Importing the individual builder/account modules keeps the bundle to the
// instruction encoders and the borsh account parsers we actually use, and keeps every
// other file free to say `from './sdk'`.

export {
  GovernanceAccountType,
  GoverningTokenType,
  Governance,
  Proposal,
  ProposalTransaction,
  Realm,
  TokenOwnerRecord,
  VoteRecord,
  VoteType,
  getNativeTreasuryAddress,
  getProposalDepositAddress,
  getProposalTransactionAddress,
  getRealmConfigAddress,
  getTokenOwnerRecordAddress,
  getVoteRecordAddress
} from '@realms-today/spl-governance/lib/governance/accounts'
export { GovernanceInstruction, Vote, VoteKind, YesNoVote, VoteChoice } from '@realms-today/spl-governance/lib/governance/instructions'
export {
  GovernanceAccountParser,
  createInstructionData,
  getGovernanceInstructionSchema
} from '@realms-today/spl-governance/lib/governance/serialisation'
export { withCastVote } from '@realms-today/spl-governance/lib/governance/withCastVote'
export { withCreateProposal } from '@realms-today/spl-governance/lib/governance/withCreateProposal'
export { withCreateTokenOwnerRecord } from '@realms-today/spl-governance/lib/governance/withCreateTokenOwnerRecord'
export { withDepositGoverningTokens } from '@realms-today/spl-governance/lib/governance/withDepositGoverningTokens'
export { withExecuteTransaction } from '@realms-today/spl-governance/lib/governance/withExecuteTransaction'
export { withFinalizeVote } from '@realms-today/spl-governance/lib/governance/withFinalizeVote'
export { withInsertTransaction } from '@realms-today/spl-governance/lib/governance/withInsertTransaction'
export { withRefundProposalDeposit } from '@realms-today/spl-governance/lib/governance/withRefundProposalDeposit'
export { withRevokeGoverningTokens } from '@realms-today/spl-governance/lib/governance/withRevokeGoverningTokens'
export { withSignOffProposal } from '@realms-today/spl-governance/lib/governance/withSignOffProposal'
