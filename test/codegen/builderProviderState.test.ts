// @vitest-environment node
//
// The stored builder-provider choice (app/codegen/builderProviderState.ts): what a
// private-mode usage row is labelled with, and which model ids the picker accepts.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  builderModels,
  builderProvider,
  builderProviderModel,
  builderUsageModel,
  setBuilderModel,
  setBuilderProvider
} from '~/codegen/builderProviderState'

beforeEach(() => {
  builderProvider.value = 'anthropic'
  builderModels.value = {}
})

describe('builder provider state', () => {
  it('labels nothing while Claude builds', () => {
    expect(builderProviderModel()).toBeNull()
    expect(builderUsageModel()).toBeNull()
  })

  it("labels a provider's default model until one is picked", () => {
    setBuilderProvider('deepseek')
    expect(builderUsageModel()).toBe('deepseek:deepseek-chat')
    setBuilderModel('deepseek', ' deepseek-reasoner ')
    expect(builderUsageModel()).toBe('deepseek:deepseek-reasoner')
  })

  it('keeps OpenRouter ids (vendor/model) and refuses junk', () => {
    setBuilderProvider('openrouter')
    setBuilderModel('openrouter', 'google/gemini-4-argon')
    expect(builderProviderModel()).toBe('google/gemini-4-argon')
    setBuilderModel('openrouter', 'not a model')
    expect(builderProviderModel()).toBe('google/gemini-4-argon')
    setBuilderModel('anthropic', 'claude-x')
    expect(builderModels.value.anthropic).toBeUndefined()
  })

  it('ignores an unknown provider id', () => {
    setBuilderProvider('openai' as never)
    expect(builderProvider.value).toBe('anthropic')
  })
})
