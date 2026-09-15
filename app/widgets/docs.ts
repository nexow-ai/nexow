// A widget's DOCUMENTATION — the `.md` half of the source tree that ~/widgets/files.ts
// stores alongside the modules.
//
// Two rules, and they are the whole model:
//
//   1. `README.md` at the root is the widget's front page. Every widget has one.
//   2. Every OTHER markdown file lives under `docs/`.
//
// Fixing the layout rather than rendering "whatever .md files exist, wherever they are"
// is what lets the Docs tab have a stable shape (one front page, then a list), what lets
// the builder be told one sentence it can follow, and what lets a misplaced file be
// refused at the tool boundary with a concrete fix instead of quietly rendering somewhere
// nobody looks.
//
// Pure and dependency-free (files.ts is the only import), because the same answers are
// needed by the Docs tab, the upload path, the codegen file tools and the verifier — and
// none of those may import each other.

import type { WidgetFile } from '~/widgets/files'

/** The widget's front page. Exactly one, always at the root. */
export const README_PATH = 'README.md'

/** Where every other markdown file goes. */
export const DOCS_DIR = 'docs'

/**
 * The builder turn the Docs tab's empty state fires.
 *
 * Docs only — the code stays as it is. Extra files under `docs/` only when they
 * would actually help. Worded as a user message so it lands in the thread the
 * same way a typed "write the docs" would; the directive already knows the
 * README shape, this just says do that now and nothing else.
 */
export const CREATE_DOCS_PROMPT
  = `Write a ${README_PATH} for this widget from the code that is already there `
    + '(## Data, ## Files, ## Notes). '
    + `Add extra files under ${DOCS_DIR}/ only if they would actually help. `
    + 'Do not change any code files. Do not ask questions — just write the docs.'

/**
 * Shortest README worth calling a README.
 *
 * The check this backs exists to stop a build answering "write the docs" with `# Widget`,
 * which is worse than no README at all: it satisfies the presence check forever and the
 * reader learns nothing. 120 characters is roughly a title plus two useful sentences —
 * low enough that a genuinely tiny widget is not forced into padding.
 */
export const MIN_README_CHARS = 120

/** Is this path markdown at all? */
export function isMarkdownPath(path: string): boolean {
  return path.endsWith('.md')
}

/** Markdown in one of its two legal homes: the root README, or under `docs/`. */
export function isDocPath(path: string): boolean {
  if (!isMarkdownPath(path)) return false
  return path === README_PATH || path.startsWith(`${DOCS_DIR}/`)
}

/** Markdown filed somewhere it does not belong — `NOTES.md`, `lib/api.md`. */
export function isStrayDocPath(path: string): boolean {
  return isMarkdownPath(path) && !isDocPath(path)
}

/** Where a stray markdown file SHOULD live, so a refusal can name it. */
export function docHomeFor(path: string): string {
  return `${DOCS_DIR}/${path.split('/').pop()}`
}

/**
 * The widget's docs, in reading order: README first, then everything under `docs/`
 * sorted by path.
 *
 * Raw `<` on the path rather than localeCompare — same reason normalizeFiles sorts that
 * way: the order must not depend on the reader's locale.
 */
export function docFiles(files: readonly WidgetFile[]): WidgetFile[] {
  const readme = files.filter((f) => f.path === README_PATH)
  const rest = files
    .filter((f) => f.path !== README_PATH && isDocPath(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return [...readme, ...rest]
}

/** Markdown that is in the tree but not in a legal home — what the Docs tab still shows
 *  (hiding a file the author wrote would be worse) and what the lint asks to be moved. */
export function strayDocFiles(files: readonly WidgetFile[]): WidgetFile[] {
  return files
    .filter((f) => isStrayDocPath(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** Is there anything at all for the Docs tab to render? */
export function hasDocs(files: readonly WidgetFile[]): boolean {
  return files.some((f) => isMarkdownPath(f.path) && f.code.trim().length > 0)
}

/**
 * The DOCUMENTATION half of the build contract, checked the same way the code half is.
 *
 * Runs in the verifier (see buildVerifierLint), so a build that ships without touching
 * its README buys one automatic in-turn repair round instead of leaving the widget
 * undocumented forever. It is deliberately NOT part of lintWidgetCode: a missing README
 * is not a broken widget, and flagging the chat message red for it would put a
 * documentation gap on the same footing as a blocked fetch().
 *
 * Returns [] when `files` is absent — a caller with no tree (the one-shot generator,
 * which emits a bare module and has no file tools) cannot write docs and must not be
 * asked to.
 */
export function lintWidgetDocs(files?: readonly WidgetFile[]): string[] {
  if (!files?.length) return []
  const issues: string[] = []
  const readme = files.find((f) => f.path === README_PATH)
  if (!readme || !readme.code.trim()) {
    issues.push(
      `This widget has no ${README_PATH}. Write one with write_file: what the widget shows, `
      + 'where its data comes from, and what each file does. Every widget keeps a README.'
    )
  } else if (readme.code.trim().length < MIN_README_CHARS) {
    issues.push(
      `${README_PATH} is a stub (${readme.code.trim().length} characters). Fill it in: what the widget `
      + 'shows, where its data comes from, and what each file does.'
    )
  }
  for (const f of strayDocFiles(files)) {
    issues.push(
      `${f.path} is documentation outside ${DOCS_DIR}/. Move it with move_file to ${docHomeFor(f.path)} — `
      + `${README_PATH} is the only markdown file that belongs at the root.`
    )
  }
  return issues
}
