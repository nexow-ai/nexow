// Does this backend actually load? Asked of a DRAFT tree, while the builder can still act on
// the answer.
//
// The builder used to find out nothing: its files were committed, a person pressed Deploy,
// and any failure surfaced later in a tab it never read. Deploying the draft itself is not
// the answer, because one deployment row and one script exist per (lineage, deployer):
// uploading a draft overwrites production, and a failed one takes its public routes down. So
// this uploads a THROWAWAY script with no row, asks it what it exports, compares that with
// the manifest, and removes it.
//
// It deliberately runs no handler. A first build has no secrets yet and a job can have real
// side effects, so running them would produce false failures, and a builder repairing a
// false failure stubs out a feature that was fine.
//
// A check that could not run reports nothing: it never blocks a build. Only a real verdict
// about the tree reaches the builder.

import type { WidgetFile } from '~/widgets/files'
import { validateFiles } from '~/widgets/files'
import { lintManifestAgainstExports, validateBackendFiles, type BackendExports } from '~/widgets/apps/manifest'
import { appManifestOf, backendFiles, isAppWidget } from '~/widgets/apps/tree'
import { chooseEngine, widgetAppEngine, type WidgetAppEngine } from './engine'
import { invokeDeployment, type DeploymentRow } from './deployments'
import { signingKeyMaterial } from './invocationToken'

/** Every throwaway script carries this tag, so one left behind by a dead worker can be found. */
export const PREFLIGHT_TAG = 'preflight:yes'
const SCRIPT_NAME_MAX_CHARS = 60

export function preflightScriptName(runId: string): string {
  return `pf-${runId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, SCRIPT_NAME_MAX_CHARS) || 'run'}`
}

export async function preflightBackend(i: {
  files: readonly WidgetFile[]
  env?: Record<string, unknown> | null
  /** Names the throwaway script: stable per turn, so a re-run replaces rather than piles up. */
  runId: string
  engine?: WidgetAppEngine
}): Promise<string[]> {
  // A stray manifest or backend file is the lint's finding, not this check's.
  if (!isAppWidget(i.files)) return []
  const treeIssue = validateFiles(i.files as WidgetFile[]) ?? validateBackendFiles(i.files as WidgetFile[])
  if (treeIssue) return [treeIssue]
  const manifestResult = appManifestOf(i.files)
  if (!manifestResult?.ok) return manifestResult ? manifestResult.issues.map((x) => (x.at ? `app.json ${x.at}: ${x.message}` : `app.json: ${x.message}`)) : []
  const manifest = manifestResult.manifest

  // Nowhere to try it. The lint and manifest checks above still ran.
  if (!i.engine && chooseEngine(i.env ?? null) === 'off') return []
  if (!signingKeyMaterial()) return []

  let engine: WidgetAppEngine
  try {
    engine = i.engine ?? widgetAppEngine(i.env ?? null)
  } catch {
    return []
  }
  const scriptName = preflightScriptName(i.runId)
  const deployment = { id: scriptName, scriptName, manifest }
  try {
    const uploaded = await engine.deploy({ deployment, modules: backendFiles(i.files).map((f) => ({ path: f.path, code: f.code })), secrets: {}, tags: [PREFLIGHT_TAG] })
    if (!uploaded.ok) return [`The backend was refused when uploaded: ${uploaded.error}`]
    const { envelope } = await invokeDeployment({
      // Describing a backend calls nothing back: no row, and no database, is involved.
      supabase: null as never,
      env: i.env ?? null,
      deployment: { id: scriptName, script_name: scriptName, manifest, limits: null } as unknown as DeploymentRow,
      kind: 'describe',
      name: 'describe',
      trigger: 'test',
      caller: { id: null, role: 'owner' },
      engine
    })
    if (!envelope.ok) {
      // The platform not finding what it was just given is about the platform, not this tree.
      if (envelope.error?.code === 'notDeployed' || envelope.error?.code === 'notConfigured') return []
      return [`The backend failed to load: ${envelope.error?.message ?? 'unknown error'}`]
    }
    const seen = (envelope.result ?? {}) as Partial<BackendExports>
    return lintManifestAgainstExports(manifest, {
      api: seen.api ?? [],
      jobs: seen.jobs ?? [],
      events: seen.events ?? [],
      tools: seen.tools ?? []
    })
  } catch {
    return []
  } finally {
    // Best effort: a script left behind costs little and is found by its tag.
    await engine.remove(deployment).catch(() => {})
  }
}
