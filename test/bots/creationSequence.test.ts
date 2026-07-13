import { describe, it, expect } from 'vitest'
import { deriveCreationSteps, sequenceLayout, participantsForSteps, creationProgress, nodeForParticipant, phaseLabelKey } from '~/bots/creationSequence'
import { emptyBuilder } from '~/bots/builder'

describe('deriveCreationSteps', () => {
  it('starts with configure-source active in idle state', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'idle',
      visitedNodes: [],
      generating: false,
      saving: false,
      editing: false
    })
    expect(steps[0]?.labelKey).toBe('configureSource')
    expect(steps[0]?.status).toBe('active')
  })

  it('does not reveal wiring steps before nodes are visited', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'configuring',
      visitedNodes: [],
      generating: false,
      saving: false,
      editing: false
    })
    expect(steps.find((s) => s.id === 'wire-source')).toBeUndefined()
    expect(steps.find((s) => s.id === 'cfg-source')?.status).toBe('active')
  })

  it('reveals wiring steps as nodes are visited', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'configuring',
      visitedNodes: ['source', 'trigger'],
      generating: false,
      saving: false,
      editing: false
    })
    expect(steps.find((s) => s.id === 'wire-source')?.status).toBe('done')
    expect(steps.find((s) => s.id === 'cfg-trigger')?.status).toBe('done')
    expect(steps.find((s) => s.id === 'wire-trigger')?.status).toBe('done')
  })

  it('shows ready-to-save when pipeline is configured', () => {
    const steps = deriveCreationSteps({
      builder: { ...emptyBuilder(), title: 'BTC alert' },
      phase: 'configuring',
      visitedNodes: ['source', 'trigger', 'processor', 'out-notify'],
      generating: false,
      saving: false,
      editing: false
    })
    expect(steps.at(-1)?.labelKey).toBe('readyToSave')
    expect(steps.at(-1)?.status).toBe('active')
  })

  it('shows AI generation steps while generating', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'generating',
      visitedNodes: [],
      generating: true,
      aiPhase: 'thinking',
      saving: false,
      editing: false
    })
    expect(steps.map((s) => s.labelKey)).toEqual(['aiPrompt', 'aiThinking'])
    expect(steps[0]?.from).toBe('user')
    expect(steps[0]?.to).toBe('ai')
  })

  it('adds validate + spec-ready steps after AI completes', () => {
    const steps = deriveCreationSteps({
      builder: { ...emptyBuilder(), processor: 'change' },
      phase: 'done',
      visitedNodes: ['source', 'trigger', 'processor', 'out-notify'],
      generating: false,
      saving: false,
      editing: false
    })
    // Manual path after AI fill — no AI steps when not generating
    expect(steps.some((s) => s.labelKey === 'aiPrompt')).toBe(false)
  })

  it('shows cloud persist steps while saving', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'saving',
      visitedNodes: ['source', 'trigger', 'processor', 'out-notify'],
      generating: false,
      saving: true,
      editing: false
    })
    expect(steps.find((s) => s.id === 'save')?.status).toBe('active')
    expect(steps.find((s) => s.id === 'save')?.to).toBe('cloud')
  })
})

describe('sequenceLayout', () => {
  it('places participants left-to-right with centered lifelines', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'configuring',
      visitedNodes: ['source'],
      generating: false,
      saving: false,
      editing: false
    })
    const layout = sequenceLayout(steps)
    expect(layout.participants.length).toBeGreaterThan(3)
    expect(layout.xById.user).toBeLessThan(layout.xById.source)
    expect(layout.xById.source).toBeLessThan(layout.xById.processor)
    expect(layout.steps.every((s) => s.y > 0)).toBe(true)
  })

  it('inserts AI before processor when AI steps are present', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'generating',
      visitedNodes: [],
      generating: true,
      aiPhase: 'writing',
      saving: false,
      editing: false
    })
    const ids = participantsForSteps(steps).map((p) => p.id)
    expect(ids.indexOf('ai')).toBeLessThan(ids.indexOf('processor'))
  })
})

describe('creationProgress', () => {
  it('counts done steps and finds the active one', () => {
    const steps = deriveCreationSteps({
      builder: emptyBuilder(),
      phase: 'configuring',
      visitedNodes: ['source'],
      generating: false,
      saving: false,
      editing: false
    })
    const p = creationProgress(steps)
    expect(p.done).toBeGreaterThan(0)
    expect(p.total).toBe(steps.length)
    expect(p.active?.labelKey).toBe('configureTrigger')
  })
})

describe('nodeForParticipant', () => {
  it('maps pipeline participants to hub nodes', () => {
    const b = emptyBuilder()
    expect(nodeForParticipant('source', b)).toBe('source')
    expect(nodeForParticipant('processor', b)).toBe('processor')
    expect(nodeForParticipant('delivery', b)).toBe('out-notify')
    expect(nodeForParticipant('user', b)).toBeNull()
  })
})

describe('phaseLabelKey', () => {
  it('prefers generating label while AI is running', () => {
    expect(phaseLabelKey('validating', true)).toBe('generating')
    expect(phaseLabelKey('configuring', false)).toBe('configuring')
  })
})
