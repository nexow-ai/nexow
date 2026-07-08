// Curated highlights for the release banner. Update alongside package.json bumps
// (runtimeConfig.public.appVersion) so each shipped version can surface its
// headline features once, until the user dismisses the banner.

export interface ReleaseFeature {
  key: string
  icon: string
}

export interface ReleaseNotesEntry {
  version: string
  features: ReleaseFeature[]
}

/** Newest first — lookup is by exact version string. */
export const RELEASE_NOTES: ReleaseNotesEntry[] = [
  {
    version: '0.4.0-dev.5',
    features: [
      { key: 'bots', icon: 'i-lucide-bot' },
      { key: 'community', icon: 'i-lucide-users' },
      { key: 'sync', icon: 'i-lucide-cloud' },
      { key: 'profile', icon: 'i-lucide-user-circle' }
    ]
  }
]

export function releaseNotesFor(version: string): ReleaseNotesEntry | undefined {
  return RELEASE_NOTES.find(n => n.version === version)
}
