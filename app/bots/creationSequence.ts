// Pure layout + step derivation for the bot-creation sequence diagram. DOM-free
// and unit-tested (test/bots/creationSequence.test.ts): the Vue component renders
// what these return. Mirrors the Mission Control timeline pattern — geometry lives
// here, presentation lives in BotCreationSequence.vue.

import type { BotBuilder, BotNodeId } from '~/bots/builder'
import { sourceSummary } from '~/bots/builder'

/** Actors in the creation workflow (left → right in the diagram). */
export type SeqParticipantId = 'user' | 'source' | 'trigger' | 'processor' | 'delivery' | 'ai' | 'cloud'

export type SeqArrowKind = 'request' | 'response' | 'self'

export type SeqStepStatus = 'pending' | 'active' | 'done' | 'error'

export interface SeqParticipant {
  id: SeqParticipantId
  /** CSS color token for the header pill. */
  color: string
}

export interface SeqStep {
  id: string
  num: number
  from: SeqParticipantId
  /** Null = self-call on `from`. */
  to: SeqParticipantId | null
  kind: SeqArrowKind
  /** i18n key under bots.seq.* */
  labelKey: string
  /** Optional interpolation values for the label. */
  labelParams?: Record<string, string>
  status: SeqStepStatus
}

export type CreationPhase =
  | 'idle'
  | 'configuring'
  | 'generating'
  | 'validating'
  | 'saving'
  | 'done'
  | 'error'

export interface DeriveOpts {
  builder: BotBuilder
  phase: CreationPhase
  visitedNodes: readonly BotNodeId[]
  generating: boolean
  aiPhase?: 'thinking' | 'writing' | null
  saving: boolean
  saveError?: string
  genError?: string
  editing: boolean
}

/** Stable participant palette — high-contrast neon/pastel on dark backgrounds. */
export const SEQ_PARTICIPANTS: Record<SeqParticipantId, SeqParticipant> = {
  user: { id: 'user', color: '#5ec8f2' },
  source: { id: 'source', color: '#5ee89a' },
  trigger: { id: 'trigger', color: '#b48cf7' },
  processor: { id: 'processor', color: '#f5a855' },
  delivery: { id: 'delivery', color: '#f06eb0' },
  ai: { id: 'ai', color: '#8b9cf7' },
  cloud: { id: 'cloud', color: '#6ee7c8' }
}

const BASE_ORDER: SeqParticipantId[] = ['user', 'source', 'trigger', 'processor', 'delivery']

function visited(id: BotNodeId, nodes: readonly BotNodeId[]): boolean {
  return nodes.includes(id)
}

function step(
  id: string,
  num: number,
  from: SeqParticipantId,
  to: SeqParticipantId | null,
  kind: SeqArrowKind,
  labelKey: string,
  status: SeqStepStatus,
  labelParams?: Record<string, string>
): SeqStep {
  return { id, num, from, to, kind, labelKey, status, labelParams }
}

/** Derive the visible sequence steps from builder state + creation phase. Steps
 *  appear progressively as the user configures nodes or as AI/save progresses. */
export function deriveCreationSteps(opts: DeriveOpts): SeqStep[] {
  const { builder, phase, visitedNodes, generating, aiPhase, saving, saveError, genError, editing } = opts
  const steps: SeqStep[] = []
  let n = 1

  const sourceDone = visited('source', visitedNodes)
  const triggerDone = visited('trigger', visitedNodes)
  const processorDone = visited('processor', visitedNodes)
  const deliveryDone = visitedNodes.some((id) => id.startsWith('out-'))

  // ── AI generation path ──────────────────────────────────────────────────────
  if (generating || (phase === 'error' && genError && visitedNodes.length === 0)) {
    steps.push(step('ai-prompt', n++, 'user', 'ai', 'request', 'aiPrompt', generating ? 'active' : genError ? 'error' : 'done'))
    const aiStatus: SeqStepStatus = genError
      ? 'error'
      : phase === 'validating'
        ? 'done'
        : generating
          ? aiPhase === 'writing'
            ? 'active'
            : 'active'
          : 'done'
    steps.push(step('ai-gen', n++, 'ai', 'processor', 'request', aiPhase === 'writing' ? 'aiWriting' : 'aiThinking', aiStatus))
    if (phase === 'validating' || phase === 'done') {
      steps.push(step('ai-validate', n++, 'processor', null, 'self', 'validate', phase === 'validating' ? 'active' : 'done'))
    }
    if (phase === 'done' && !genError) {
      steps.push(step('ai-ready', n++, 'processor', 'user', 'response', 'specReady', 'done', { processor: builder.processor }))
    }
    return steps
  }

  // ── Manual configuration path ───────────────────────────────────────────────
  steps.push(step(
    'cfg-source',
    n++,
    'user',
    'source',
    'request',
    'configureSource',
    visited('source', visitedNodes) ? 'done' : phase === 'idle' ? 'active' : 'pending',
    sourceDone ? { summary: sourceSummary(builder.source) } : undefined
  ))

  if (sourceDone) {
    steps.push(step('wire-source', n++, 'source', 'processor', 'request', 'wireSource', 'done'))
  }

  steps.push(step(
    'cfg-trigger',
    n++,
    'user',
    'trigger',
    'request',
    'configureTrigger',
    triggerDone ? 'done' : sourceDone ? 'active' : 'pending',
    triggerDone ? { schedule: builder.schedule } : undefined
  ))

  if (triggerDone) {
    steps.push(step('wire-trigger', n++, 'trigger', 'processor', 'request', 'wireTrigger', 'done', { schedule: builder.schedule }))
  }

  steps.push(step(
    'cfg-processor',
    n++,
    'user',
    'processor',
    'request',
    'configureProcessor',
    processorDone ? 'done' : triggerDone ? 'active' : 'pending',
    processorDone ? { processor: builder.processor } : undefined
  ))

  steps.push(step(
    'cfg-delivery',
    n++,
    'processor',
    'delivery',
    'request',
    'wireDelivery',
    deliveryDone ? 'done' : processorDone ? 'active' : 'pending',
    deliveryDone ? { outputs: builder.delivery.join(', ') } : undefined
  ))

  // ── Save / persist ────────────────────────────────────────────────────────────
  if (saving || phase === 'done' || (phase === 'error' && saveError)) {
    const saveStatus: SeqStepStatus = saveError ? 'error' : saving ? 'active' : 'done'
    steps.push(step('save', n++, 'user', 'cloud', 'request', editing ? 'persistUpdate' : 'persistCreate', saveStatus))
    if (!saveError && (phase === 'done' || saving)) {
      steps.push(step('saved', n++, 'cloud', 'user', 'response', editing ? 'savedUpdate' : 'savedCreate', saving ? 'pending' : 'done'))
    }
  } else if (deliveryDone && processorDone) {
    steps.push(step('ready', n++, 'processor', 'user', 'response', 'readyToSave', 'active'))
  }

  return ensureActiveStep(steps, opts)
}

/** Keep one step highlighted when the workflow is in progress. */
function ensureActiveStep(steps: SeqStep[], opts: DeriveOpts): SeqStep[] {
  if (opts.generating || opts.saving || opts.phase === 'done' || opts.phase === 'error') return steps
  if (steps.some((s) => s.status === 'active' || s.status === 'error')) return steps
  const next = steps.find((s) => s.status === 'pending')
  if (!next) return steps
  return steps.map((s) => (s.id === next.id ? { ...s, status: 'active' as const } : s))
}

/** Which participants appear for a given step set (preserves left→right order). */
export function participantsForSteps(steps: SeqStep[]): SeqParticipant[] {
  const needed = new Set<SeqParticipantId>()
  for (const s of steps) {
    needed.add(s.from)
    if (s.to) needed.add(s.to)
  }
  const order: SeqParticipantId[] = [...BASE_ORDER]
  if (needed.has('ai')) order.splice(3, 0, 'ai')
  if (needed.has('cloud')) order.push('cloud')
  return order.filter((id) => needed.has(id)).map((id) => SEQ_PARTICIPANTS[id])
}

export interface SeqLayout {
  participants: SeqParticipant[]
  steps: Array<SeqStep & {
    y: number
    fromX: number
    toX: number
    labelX: number
  }>
  /** Total SVG viewBox height (0–100 space). */
  height: number
  /** Map participant id → center x (0–100). */
  xById: Record<SeqParticipantId, number>
}

const HEADER_H = 14
const ROW_H = 11
const PAD_BOTTOM = 4

/** Lay out participants + steps in a 0–100 viewBox (width fixed at 100). */
export function sequenceLayout(steps: SeqStep[]): SeqLayout {
  const participants = participantsForSteps(steps)
  const count = Math.max(participants.length, 1)
  const xById = Object.fromEntries(
    participants.map((p, i) => [p.id, ((i + 0.5) / count) * 100])
  ) as Record<SeqParticipantId, number>

  const laid = steps.map((s, i) => {
    const fromX = xById[s.from]
    const toX = s.to ? xById[s.to] : fromX
    const labelX = s.to ? (fromX + toX) / 2 : fromX + 6
    return {
      ...s,
      y: HEADER_H + i * ROW_H + ROW_H * 0.5,
      fromX,
      toX,
      labelX: Math.min(labelX, 94)
    }
  })

  return {
    participants,
    steps: laid,
    height: HEADER_H + steps.length * ROW_H + PAD_BOTTOM,
    xById
  }
}

/** Map a sequence participant to the hub node the user should configure. */
export function nodeForParticipant(id: SeqParticipantId, builder: BotBuilder): BotNodeId | null {
  switch (id) {
    case 'source': return 'source'
    case 'trigger': return 'trigger'
    case 'processor': return 'processor'
    case 'delivery':
      if (builder.delivery.includes('notify')) return 'out-notify'
      if (builder.delivery.includes('bus')) return 'out-bus'
      if (builder.delivery.includes('db')) return 'out-db'
      return 'out-notify'
    default: return null
  }
}

export interface CreationProgress {
  done: number
  total: number
  active: SeqStep | null
}

/** Summarize how far along the creation workflow is. */
export function creationProgress(steps: SeqStep[]): CreationProgress {
  return {
    done: steps.filter((s) => s.status === 'done').length,
    total: steps.length,
    active: steps.find((s) => s.status === 'active') ?? null
  }
}

/** i18n key under bots.seq.phase.* for the current creation phase. */
export function phaseLabelKey(phase: CreationPhase, generating: boolean): string {
  if (generating && phase !== 'error') return 'generating'
  return phase
}

/** Infer creation phase from panel state (keeps BotsPanel wiring simple). */
export function inferCreationPhase(opts: {
  generating: boolean
  saving: boolean
  saveError: string
  genError: string
  justSaved?: boolean
}): CreationPhase {
  if (opts.genError) return 'error'
  if (opts.saveError) return 'error'
  if (opts.generating) return 'validating' // brief validating flash handled by caller timing
  if (opts.saving) return 'saving'
  if (opts.justSaved) return 'done'
  return 'configuring'
}
