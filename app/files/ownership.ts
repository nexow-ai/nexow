// Who may EDIT a widget file: the account whose storage folder holds its bytes, on this
// device. (A file in privacy mode with no account stamped is this device's own.) Reading
// is a different question — ~/widgets/assetStore answers it per source.
import type { AssetPointer } from '~/widgets/assets'
import { isCloudMode } from '~/sync/mode'
import { uid } from '~/sync/session'

export function ownsAsset(p: Pick<AssetPointer, 'owner'>): boolean {
  const me = uid()
  if (p.owner) return !!me && p.owner === me
  return !isCloudMode()
}
