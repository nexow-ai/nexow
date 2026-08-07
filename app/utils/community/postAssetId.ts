/**
 * Marketplace listing id stamped on a community post's artifact, when this post
 * is the public face of a listing (widgets/screens/workspaces published through
 * ShareAssetModal). Null for text/media/link posts and for legacy widget shares
 * that never went through the marketplace.
 *
 * Callers that want the Marketplace detail page (gallery, live preview, buy/
 * install, room, activity) should open that listing instead of the post modal.
 */
export function postListingAssetId(post: { kind: string; artifact: unknown }): string | null {
  if (post.kind !== 'widget' && post.kind !== 'screen' && post.kind !== 'workspace') return null
  const artifact = post.artifact
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return null
  const id = (artifact as { assetId?: unknown }).assetId
  return typeof id === 'string' && id ? id : null
}
