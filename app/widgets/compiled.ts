// COMPILED widgets: installed programs, not starting points.
//
// A widget may be published in one of three shapes (see WidgetPublishVisibility):
// public carries the code AND the conversation, private carries the code alone, and
// compiled carries ONE runnable version marked not-modifiable — an embeddable program
// someone can install and use without being handed the source rail or the words behind
// it.
//
// This module is the one place the rest of the app asks "may this copy be changed?", so
// the answer cannot drift between the code editor, the build chat, the version rail and
// the publish dialog. Every one of those must ask; a surface that forgets is a surface
// that quietly reopens what the author closed.
//
// WHAT THIS IS NOT. It is not DRM and must never be described as such. Code that runs in
// a browser can be read by whoever runs it — the sandbox executes it on their machine.
// What compiling guarantees is narrower and still worth having: the build history and
// the conversation were never published, and this app will not offer to edit, re-chat or
// re-version the copy. Anyone claiming more than that is claiming something false.

import type { AssetOrigin } from '~/marketplace/assetTypes'

/** Anything that carries a marketplace provenance stamp: a live record, a library
 *  entry, or a bare origin. */
export interface MaybeCompiled {
  origin?: AssetOrigin
}

/**
 * True when this copy came from a version published as COMPILED.
 *
 * Reads the origin stamp rather than any local flag, because the constraint belongs to
 * the published version — a copy of a copy is still compiled, and nothing on the
 * installer's device should be able to promote it.
 */
export function isCompiledWidget(subject: MaybeCompiled | null | undefined): boolean {
  return subject?.origin?.compiled === true
}

/** True for a bare origin stamp (the install paths hold one before any record exists). */
export function originIsCompiled(origin: AssetOrigin | null | undefined): boolean {
  return origin?.compiled === true
}

/** What a compiled copy refuses. Named individually rather than as one boolean so each
 *  call site reads as the thing it is guarding, and so a future shape can differ. */
export const COMPILED_DENIES = {
  /** The code editor is read-only: no manual save, no new version from hand edits. */
  editCode: true,
  /** The build chat cannot iterate on it — there is no history for the agent to build on
   *  and no source the author agreed to hand over. */
  chat: true,
  /** No version rail to restore from: exactly one version exists by construction. */
  restoreVersion: true,
  /** It cannot be republished. Passing someone else's finished program off as a remix
   *  is precisely what publishing it compiled said no to — and unlike the other three,
   *  this one protects a third party, not just the installer's expectations. */
  republish: true
} as const
