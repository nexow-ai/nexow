// Durable background widget builds — the server half of the widget creator chat.
//
// Every platform-mode chat build turn is recorded as a widget_build_jobs row before
// the response streams (see api/widgets/generate.post.ts). When the browser stays
// connected, the client commits the result exactly as before and the job just flips
// to 'done'. When the browser DISCONNECTS mid-run (tab closed, laptop shut), the
// route requeues the job instead of losing the work, and the widgets:build sweep
// (server/tasks/widgets/build.ts) re-runs the full agentic turn here — detached from
// any client — then persists the outcome straight into the user's replicated
// user_docs widget record. The replicator on each signed-in device picks the row up
// and the built widget simply appears, chat transcript included.
//
// The runner deliberately mirrors the CLIENT turn pipeline (useWidgetAI.chat →
// useWidgetChat.send → useWidgetVersions.commitGeneratedCode → setWidgetChat): same
// tool loop, same sanitizer, same options parsing, same version/chat shapes, same
// pruning caps — so a record written here is indistinguishable from one written by
// a connected client.
//
// This module is the FACADE: the code lives in server/widgetBuild/ — outside server/utils,
// so Nitro does not auto-import its internals — and is re-exported here, so the auto-import
// names and every `…/utils/widgetBuildJobs` import (and vi.mock of it) stay as they were.
//   types.ts        the job row, payload, checkpoint and slice-outcome shapes
//   checkpoint.ts   building, recognizing and writing (pgSafe) a checkpoint
//   slicePolicy.ts  slice clock + purse, stall watchdog, escalation, resume notes
//   jobs.ts         widget_build_jobs row: create, settle, park, claim, lease, cancel
//   persist.ts      the replicated widget record: read it, persist a finished turn
//   failures.ts     error classification, failed-turn records, Retry (resume)
//   runner.ts       one slice of a durable build (executeBuildJob)

import { CheckpointWriteError as CheckpointWriteErrorClass } from '../widgetBuild/checkpoint'

export type { WidgetBuildPayload, BuildCheckpoint } from '../widgetBuild/types'

// Declared, not re-exported: Nitro's auto-import scan types a re-exported class as a value
// only, and the class itself was declared here (a value AND a type) before the split.
export const CheckpointWriteError = CheckpointWriteErrorClass
export type CheckpointWriteError = CheckpointWriteErrorClass

export { freshLoopCheckpoint, isBuildCheckpoint, makeBuildCheckpoint, createCheckpointWriter } from '../widgetBuild/checkpoint'

export {
  BUILD_MAX_REPAIR_ROUNDS,
  withBackendsOffNote,
  reportTurnTimings,
  ESCALATE_AFTER_IDLE_SLICES,
  SLICE_SPEND_FRACTION,
  BUILD_TIMEOUT_MESSAGE,
  BUILD_TRUNCATED_MESSAGE,
  createStallWatch,
  buildHoldTtlSeconds,
  createSliceBudget,
  resumeNoteFor
} from '../widgetBuild/slicePolicy'

export {
  BUILD_LEASE_MS,
  BUILD_HEARTBEAT_MS,
  createBuildJob,
  markJobDone,
  markJobError,
  requeueJob,
  PARKED_PHASES,
  PARKED_LEASE_MS,
  isParkedPhase,
  requeueContinuation,
  parkForRetry,
  isDueBuildJob,
  claimBuildJob,
  isContinuation,
  startLeaseHeartbeat,
  markJobCancelled,
  jobWasCancelled,
  pushProgress
} from '../widgetBuild/jobs'
export type { ParkedPhase } from '../widgetBuild/jobs'

export { readWidgetDoc, persistBuildResult, finishGenerationResult, settledTurn, turnAlreadySettled } from '../widgetBuild/persist'

export {
  isTransientUpstream,
  isTerminalUpstream,
  buildFailureDetail,
  failureFlags,
  persistBuildFailure,
  failBuildJob,
  resumeBuildJob
} from '../widgetBuild/failures'
export type { ResumeBuildOutcome } from '../widgetBuild/failures'

export { executeBuildJob } from '../widgetBuild/runner'
export type { BuildRunOutcome, BuildSink, ExecuteBuildOptions } from '../widgetBuild/types'
