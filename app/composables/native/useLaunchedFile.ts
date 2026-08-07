// A file the OS handed us, waiting for the surface that knows what to do with it.
//
// "Open with Nexow" (manifest file_handlers) delivers files through the launch
// queue in a plugin — outside any component, and possibly before the panel that
// imports them is even mounted. This is the hand-off point: the plugin parks the
// file here, the right component picks it up when it mounts.
//
// One slot, not a queue: opening two backups at once is not a workflow, and the
// second would silently overwrite the first's confirm dialog anyway.

export interface LaunchedFile {
  name: string
  text: string
  /** What the plugin decided it is, so consumers don't re-sniff it. */
  kind: 'backup' | 'theme'
}

export function useLaunchedFile() {
  const launchedFile = useState<LaunchedFile | null>('native-launched-file', () => null)

  function setLaunchedFile(file: LaunchedFile): void {
    launchedFile.value = file
  }

  /** Take the file if it is of `kind`, clearing the slot. Returns null otherwise,
   *  so two consumers can both poll without stealing each other's work. */
  function claimLaunchedFile(kind: LaunchedFile['kind']): LaunchedFile | null {
    const file = launchedFile.value
    if (!file || file.kind !== kind) return null
    launchedFile.value = null
    return file
  }

  return { launchedFile, setLaunchedFile, claimLaunchedFile }
}
