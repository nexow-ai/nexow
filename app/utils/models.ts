// The codegen model contract. Lists the Claude models the user can pick for
// widget/link generation in private mode, shared between the settings UI and the
// AI composables. DOM-free so it stays safe to import anywhere.
//
// Note: auto-naming (titleContract) always uses a small/fast model regardless of
// this choice — the selector only governs the heavier codegen calls.

export interface CodegenModel {
  /** The exact Anthropic model id sent to the API. */
  id: string
  label: string
  /** Short one-liner describing the speed/capability trade-off. */
  hint: string
}

/** UI order runs most-capable → fastest. The first entry is the default. */
export const CODEGEN_MODELS: CodegenModel[] = [
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', hint: 'Most capable — best for complex widgets' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'Faster and cheaper, still strong' },
  { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', hint: 'Fastest and most economical' }
]

export const DEFAULT_CODEGEN_MODEL = CODEGEN_MODELS[0]!.id

/** Whether an id is one we offer — guards persisted/user-supplied values. */
export function isCodegenModel(id: string): boolean {
  return CODEGEN_MODELS.some((m) => m.id === id)
}
