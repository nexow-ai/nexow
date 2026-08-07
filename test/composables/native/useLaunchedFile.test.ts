// @vitest-environment nuxt
//
// The hand-off slot between "Open with Nexow" (a client plugin, running outside
// any component) and whichever panel knows what to do with the file.
//
// Two properties make it trustworthy, and both are called out in the source:
//  - a claim of the WRONG kind must leave the file exactly where it is. Two
//    consumers poll the same slot (SettingsBackup claims 'backup',
//    ThemeImportExport claims 'theme') and either one clearing the other's file
//    would lose it silently, with no error and no second chance;
//  - it is app-scoped state, so the plugin that parks a file before any panel
//    exists and the component that mounts a second later see the same slot.
//
// Plus the deliberate "one slot, not a queue" rule: a second file replaces the
// first rather than stacking behind it.

import { describe, it, expect } from 'vitest'
import { defineComponent } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useLaunchedFile, type LaunchedFile } from '~/composables/native/useLaunchedFile'

type Api = ReturnType<typeof useLaunchedFile>

const BACKUP: LaunchedFile = { name: 'nexow-backup.json', text: '{"widgets":[]}', kind: 'backup' }
const THEME: LaunchedFile = { name: 'ocean.json', text: '{"accent":"blue"}', kind: 'theme' }

/**
 * Two independent calls of the composable, mirroring the real pair: `plugin` is
 * the launch-queue side that parks a file, `panel` is the component that picks it
 * up. Separate calls on purpose — if the slot were per-call state rather than
 * useState, every assertion below would still pass on `plugin` alone.
 */
async function withSlot(): Promise<{ plugin: Api, panel: Api }> {
  let plugin!: Api
  let panel!: Api
  await mountSuspended(defineComponent({
    setup() {
      plugin = useLaunchedFile()
      panel = useLaunchedFile()
      return () => null
    }
  }))
  // useState survives across mounts in one test file; start every case empty.
  plugin.launchedFile.value = null
  return { plugin, panel }
}

describe('useLaunchedFile', () => {
  it('starts with an empty slot', async () => {
    const { panel } = await withSlot()
    expect(panel.launchedFile.value).toBeNull()
    expect(panel.claimLaunchedFile('backup')).toBeNull()
  })

  it('carries a file from the plugin to a component that asks later', async () => {
    const { plugin, panel } = await withSlot()
    plugin.setLaunchedFile(BACKUP)
    expect(panel.launchedFile.value).toEqual(BACKUP)
  })

  it('hands the file to the consumer whose kind matches, and empties the slot', async () => {
    const { plugin, panel } = await withSlot()
    plugin.setLaunchedFile(BACKUP)

    expect(panel.claimLaunchedFile('backup')).toEqual(BACKUP)
    expect(panel.launchedFile.value).toBeNull()
    // Claimed once means claimed: a re-poll (a component remounting) gets nothing.
    expect(panel.claimLaunchedFile('backup')).toBeNull()
  })

  it('leaves a file alone when the wrong consumer polls it', async () => {
    // The invariant: the backup panel polling while a THEME is parked must not
    // consume it, or the themes panel never sees the file it was opened for.
    const { plugin, panel } = await withSlot()
    plugin.setLaunchedFile(THEME)

    expect(panel.claimLaunchedFile('backup')).toBeNull()
    expect(panel.launchedFile.value).toEqual(THEME)
    expect(panel.claimLaunchedFile('theme')).toEqual(THEME)
  })

  it('holds one slot, so a second file replaces the first', async () => {
    const { plugin, panel } = await withSlot()
    plugin.setLaunchedFile(BACKUP)
    plugin.setLaunchedFile(THEME)

    expect(panel.launchedFile.value).toEqual(THEME)
    expect(panel.claimLaunchedFile('backup')).toBeNull()
    expect(panel.claimLaunchedFile('theme')).toEqual(THEME)
  })
})
