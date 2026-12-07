// SMALL FILES, ALWAYS — the widget builder's module-size rule, in one place.
//
// A widget is a folder of modules, and every later build pays for the files it has to READ:
// a 600-line module costs its whole size in context each time a turn needs one function out of
// it, and a module too big to rewrite in one step is where builds got cut off and retried. So
// the builder writes many small, single-purpose modules — and the rule is enforced in three
// places that every executor shares (the server route, the sweep's slices, the BYOK tab):
//   * the prompt states it (WIDGET_CHAT_DIRECTIVE, the build agents' brief, the planner);
//   * a write that leaves a module oversized says so in its tool result (repoDraft), while
//     the model is still building and a split costs least;
//   * before the turn ends, any module THIS turn grew past the limit gets one split pass
//     (runWidgetToolLoop), so an oversized file never reaches the next build.

import type { WidgetFile } from '~/widgets/files'

/** What a module should aim for. */
export const MODULE_TARGET_LINES = 150
/** Past this, a module must be split. */
export const MODULE_MAX_LINES = 250
/** Model calls the end-of-turn split pass may take (a read, the new modules, the rewiring). */
export const MAX_SPLIT_CALLS = 4

/** The rule applies to code. Data (`.json`), styles (`.css`) and docs (`.md`) are exempt:
 *  a fixture or a README is meant to be read whole. */
export function isSizedModule(path: string): boolean {
  return path.endsWith('.js')
}

export function lineCount(code: string): number {
  return code ? code.split('\n').length : 0
}

export interface OversizedModule {
  path: string
  lines: number
}

/** Lines a module that was ALREADY over the limit may gain before the turn has to split it. */
export const OVERSIZED_GROWTH_LINES = 40

/** Did this change make the module too big (or an already big one notably bigger)? A fix in a
 *  large old module is just a fix: splitting it then costs more calls than the fix did, and
 *  moves code nobody asked to touch. */
export function outgrew(lines: number, linesBefore: number): boolean {
  return lines > MODULE_MAX_LINES && (linesBefore <= MODULE_MAX_LINES || lines - linesBefore >= OVERSIZED_GROWTH_LINES)
}

/** The modules over MODULE_MAX_LINES — of `only` (the paths a turn changed) when given, and
 *  only those it outgrew since `baseline` (the tree it started from) when given. */
export function oversizedModules(files: readonly WidgetFile[], only?: ReadonlySet<string>, baseline?: readonly WidgetFile[]): OversizedModule[] {
  const before = baseline && new Map(baseline.map((f) => [f.path, lineCount(f.code)]))
  return files
    .filter((f) => isSizedModule(f.path) && (!only || only.has(f.path)))
    .map((f) => ({ path: f.path, lines: lineCount(f.code) }))
    .filter((m) => (before ? outgrew(m.lines, before.get(m.path) ?? 0) : m.lines > MODULE_MAX_LINES))
}

/** Appended to a write / edit result that left a module over the limit. */
export function oversizedWriteNote(path: string, lines: number): string {
  return ` ${path} is now ${lines} lines — over the ${MODULE_MAX_LINES}-line limit for one module. `
    + `Split it before you finish: move each self-contained part (a component, the data layer, helpers, constants) `
    + `into its own module of ~${MODULE_TARGET_LINES} lines, import them, and keep ${path} to the wiring.`
}

/** The end-of-turn pass for modules this turn left oversized. */
export function splitModulesPrompt(modules: readonly OversizedModule[]): string {
  const list = modules.map((m) => `- ${m.path} (${m.lines} lines)`).join('\n')
  return `Before this build is done: these modules are over the ${MODULE_MAX_LINES}-line limit for one file.\n${list}\n\n`
    + `Split each into small single-purpose modules of ~${MODULE_TARGET_LINES} lines (by component, data layer, helpers, `
    + 'constants), in a folder named for what they do. MOVE the code as-is — do not change behaviour — then import the new '
    + 'modules where the code was, update the README "## Files" list, and keep every export the rest of the widget uses. '
    + 'Read the file first, write the new modules, then edit the original down to the wiring. '
    + 'Your reply to the user is already on screen and stays there; at most one short sentence about the split, for the build log.'
}

/** A module's own one-line description — its leading comment — for the file map, so a later
 *  build can pick the file it needs without reading the others. */
export function moduleSummary(code: string): string {
  const head = code.trimStart()
  const m = /^\/\/\s?(.+)/.exec(head) ?? /^\/\*\*?\s*\n?\s*\*?\s?(.+?)(?:\*\/|\n)/.exec(head)
  const text = (m?.[1] ?? '').replace(/\*\/\s*$/, '').trim()
  return text.length > 100 ? `${text.slice(0, 99)}…` : text
}
