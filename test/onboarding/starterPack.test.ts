// @vitest-environment node
//
// The starter pack's format, and the integrity of the pack actually committed.
//
// Two jobs. The first half pins the parser: what a malformed folder degrades to, and
// what the install stamps say — because a seeded example that arrives without its
// marketplace origin is an anonymous copy, and the user who improves it starts a rival
// lineage instead of continuing the official one.
//
// The second half reads `starter/` off disk and runs it through the SAME parser the app
// uses at seed time. `starter/scripts/lib/pack.ts` writes that folder from a different
// module (plain Node can't resolve Nuxt's `~` aliases), so this is what keeps the writer
// and the reader honest about each other.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  buildStarterScreens,
  parseManifest,
  parseStarterChat,
  parseTemplate,
  resolveAsset,
  starterArtifact,
  starterInstall,
  starterOrigin,
  type StarterEntry,
  type StarterTemplate
} from '~/onboarding/starterPack'

const PACK = resolve(process.cwd(), 'starter')
const WIDGETS = resolve(PACK, 'widgets')

/** A minimal, valid template — the base every "what if this field is wrong" case
 *  varies one thing from. */
function template(over: Partial<StarterTemplate> = {}): StarterTemplate {
  return {
    slug: 'demo',
    title: 'Demo',
    activeVersionId: 'v2',
    codeHash: 'abc',
    asset: { id: 'asset-1', rootId: 'root-1', version: 3, authorUsername: 'nexow' },
    versions: [
      { id: 'v1', file: 'v1.js', createdAt: 1 },
      { id: 'v2', file: 'v2.js', createdAt: 2 }
    ],
    ...over
  }
}

const code = (file: string) => (file === 'v1.js' ? 'export function render(){}' : 'export function render(){/*2*/}')

describe('starter pack format', () => {
  it('parses a manifest and clamps geometry into the canvas', () => {
    const manifest = parseManifest({
      workspace: { icon: '✨' },
      screens: [{ key: 'a', widgets: [{ slug: 'x', fx: -1, fy: 2, fw: 0.4, fh: 0.4 }] }]
    })
    expect(manifest?.workspace?.icon).toBe('✨')
    expect(manifest?.screens[0]?.widgets[0]).toMatchObject({ slug: 'x', fx: 0, fy: 1 })
  })

  it('rejects a manifest with no usable screens', () => {
    expect(parseManifest({ screens: [{ key: '', widgets: [] }] })).toBeNull()
    expect(parseManifest({})).toBeNull()
  })

  it('drops a version whose code file is missing rather than shipping a blank widget', () => {
    const artifact = starterArtifact(template(), (file) => (file === 'v2.js' ? code(file) : undefined), [])
    expect(artifact?.versions.map((v) => v.id)).toEqual(['v2'])
    expect(artifact?.activeVersionId).toBe('v2')
  })

  it('skips the widget entirely when nothing is runnable', () => {
    expect(starterArtifact(template(), () => undefined, [])).toBeNull()
  })

  it('falls back to the newest version when the active pointer names a dropped one', () => {
    const artifact = starterArtifact(
      template({ activeVersionId: 'gone' }),
      (file) => (file === 'v2.js' ? code(file) : undefined),
      []
    )
    expect(artifact?.activeVersionId).toBe('v2')
  })

  it('keeps the conversation and the whole rail', () => {
    const chat = parseStarterChat([
      { role: 'user', content: 'build me a clock', at: 5, versionId: 'v1' },
      { role: 'assistant', content: 'here it is', versionId: 'v1' },
      { role: 'system', content: 'ignored' },
      { role: 'user', content: '   ' }
    ])
    expect(chat).toHaveLength(2)
    const artifact = starterArtifact(template(), code, chat)
    expect(artifact?.versions).toHaveLength(2)
    expect(artifact?.chat).toHaveLength(2)
    expect(artifact?.scope).toEqual({ versions: 'all', chat: true })
  })

  it('drops an avatar that is not https, since a reader renders it', () => {
    const chat = parseStarterChat([
      { role: 'user', content: 'hi', authorUsername: 'nexow', authorAvatarUrl: 'http://x/a.png' }
    ])
    expect(chat[0]?.authorAvatarUrl).toBeUndefined()
    expect(chat[0]?.authorUsername).toBe('nexow')
  })

  it('stamps a seeded copy as the marketplace install it actually is', () => {
    const asset = template().asset!
    expect(starterInstall(asset, 100)).toEqual({
      source: 'marketplace',
      at: 100,
      assetId: 'asset-1',
      assetVersion: 3,
      rootAssetId: 'root-1',
      authorUsername: 'nexow'
    })
    expect(starterOrigin(asset, 100)).toMatchObject({
      kind: 'widget',
      assetId: 'asset-1',
      rootId: 'root-1',
      version: 3,
      // With no separate origin author, the publisher IS the creator.
      originAuthorUsername: 'nexow',
      installedAt: 100
    })
  })

  it('re-points a template at this database\'s asset ids', () => {
    const local = resolveAsset(template(), { asset_id: 'dev-1', root_id: 'dev-root', version: 1 })
    expect(local.asset).toMatchObject({ id: 'dev-1', rootId: 'dev-root', version: 1 })
    // No row (offline, or a project that was never seeded) keeps the bundled ids.
    expect(resolveAsset(template(), undefined).asset?.id).toBe('asset-1')
    // A template built but never published has no stamp at all — a row is then the
    // only source of one, and supplies the whole thing rather than correcting it.
    const unpublished = resolveAsset(
      { ...template(), asset: undefined },
      { asset_id: 'dev-1', root_id: 'dev-root', version: 2 }
    )
    expect(unpublished.asset).toMatchObject({ id: 'dev-1', rootId: 'dev-root', version: 2 })
  })

  it('seeds an unpublished example as ordinary local work', () => {
    const built = { ...template(), asset: undefined }
    const screens = buildStarterScreens(
      { screens: [{ key: 'one', widgets: [{ slug: 'demo', fx: 0, fy: 0, fw: 1, fh: 1 }] }] },
      new Map<string, StarterEntry>([['demo', { template: built, chat: [], code }]])
    )
    // It still arrives — it just carries no stamp, which is the truth about it.
    expect(screens[0]?.widgets[0]?.artifact.versions).toHaveLength(2)
    expect(screens[0]?.widgets[0]?.asset).toBeUndefined()
  })

  it('lays screens out in manifest order and skips slugs with no folder', () => {
    const entries = new Map<string, StarterEntry>([
      ['present', { template: template({ slug: 'present' }), chat: [], code }]
    ])
    const screens = buildStarterScreens(
      {
        screens: [
          { key: 'one', widgets: [
            { slug: 'present', fx: 0, fy: 0, fw: 0.5, fh: 1 },
            { slug: 'absent', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
          ] },
          { key: 'empty', widgets: [{ slug: 'absent', fx: 0, fy: 0, fw: 1, fh: 1 }] }
        ]
      },
      entries
    )
    expect(screens).toHaveLength(1)
    expect(screens[0]?.key).toBe('one')
    expect(screens[0]?.widgets.map((w) => w.slug)).toEqual(['present'])
  })
})

// ---------------------------------------------------------------------------
// The committed pack
// ---------------------------------------------------------------------------

function slugsOnDisk(): string[] {
  if (!existsSync(WIDGETS)) return []
  return readdirSync(WIDGETS, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(resolve(WIDGETS, e.name, 'template.json')))
    .map((e) => e.name)
}

function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

describe('the committed starter pack', () => {
  const manifest = parseManifest(json(resolve(PACK, 'manifest.json')))
  const listed = manifest?.screens.flatMap((s) => s.widgets.map((w) => w.slug)) ?? []
  const present = slugsOnDisk()

  it('has a manifest', () => {
    expect(manifest).not.toBeNull()
    expect(listed.length).toBeGreaterThan(0)
  })

  it('lists every slug exactly once', () => {
    expect(new Set(listed).size).toBe(listed.length)
  })

  it('places every widget inside its screen without overlaps', () => {
    for (const screen of manifest?.screens ?? []) {
      for (const w of screen.widgets) {
        expect(w.fx + w.fw, `${w.slug} runs off the right edge`).toBeLessThanOrEqual(1.0001)
        expect(w.fy + w.fh, `${w.slug} runs off the bottom`).toBeLessThanOrEqual(1.0001)
      }
      for (let i = 0; i < screen.widgets.length; i++) {
        for (let j = i + 1; j < screen.widgets.length; j++) {
          const a = screen.widgets[i]!
          const b = screen.widgets[j]!
          const overlaps = a.fx < b.fx + b.fw - 0.001 && b.fx < a.fx + a.fw - 0.001
            && a.fy < b.fy + b.fh - 0.001 && b.fy < a.fy + a.fh - 0.001
          expect(overlaps, `${a.slug} overlaps ${b.slug} on ${screen.key}`).toBe(false)
        }
      }
    }
  })

  it('has no folder the manifest does not place', () => {
    for (const slug of present) expect(listed, `${slug} has a folder but no placement`).toContain(slug)
  })

  // Live from the moment the first widget is captured. An EMPTY pack is the documented
  // pre-capture state (the seeder simply adds no workspace); a PARTIAL one is a bug —
  // it would seed a workspace quietly missing boxes.
  it.runIf(present.length > 0)('has a folder for every placed slug', () => {
    for (const slug of listed) expect(present, `${slug} is placed but was never captured`).toContain(slug)
  })

  it.each(present)('%s parses, runs and carries its conversation', (slug) => {
    const dir = resolve(WIDGETS, slug)
    const parsed = parseTemplate(json(resolve(dir, 'template.json')))
    expect(parsed, 'template.json did not parse').not.toBeNull()
    expect(parsed!.slug).toBe(slug)

    const chat = parseStarterChat(json(resolve(dir, 'chat.json')))
    const artifact = starterArtifact(
      parsed!,
      (file) => (existsSync(resolve(dir, file)) ? readFileSync(resolve(dir, file), 'utf8') : undefined),
      chat
    )
    expect(artifact, 'no runnable version').not.toBeNull()
    // Every version's body must be present: a rail with holes is what the writer's
    // "stale .js files are removed" rule exists to prevent.
    expect(artifact!.versions).toHaveLength(parsed!.versions.length)
    // The whole point of the pack.
    expect(artifact!.scope).toEqual({ versions: 'all', chat: true })
    expect(chat.length, 'published without its build conversation').toBeGreaterThan(0)
    // A turn that claims to have produced a version must name a real one.
    const ids = new Set(parsed!.versions.map((v) => v.id))
    for (const turn of chat) {
      if (turn.versionId) expect(ids, `chat references unknown version ${turn.versionId}`).toContain(turn.versionId)
    }
    // The identity a seeded copy inherits. Without it every install would read as an
    // unrelated widget that happened to share some code.
    expect(parsed!.lineage?.id, 'no lineage — rebuild with starter:build').toBeTruthy()
    // The stamp, when there is one, has to point somewhere.
    if (parsed!.asset) {
      expect(parsed!.asset.id).toBeTruthy()
      expect(parsed!.asset.authorUsername).toBeTruthy()
    }
  })

  // `starter:seed` stamps every template it publishes, so a pack with SOME stamps is a
  // half-published one: the unstamped examples would seed as anonymous local work while
  // their siblings carry the official lineage. All or nothing.
  it.runIf(present.length > 0)('is stamped all-or-nothing', () => {
    const stamped = present.filter((slug) => {
      const parsed = parseTemplate(json(resolve(WIDGETS, slug, 'template.json')))
      return !!parsed?.asset?.id
    })
    expect(
      stamped.length === 0 || stamped.length === present.length,
      `${stamped.length}/${present.length} templates are published — publish the rest with starter:seed`
    ).toBe(true)
  })
})
