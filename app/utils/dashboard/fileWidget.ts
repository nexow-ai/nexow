// The File widget: one uploaded image, video, audio, PDF, Word or Excel file, shown — and
// edited — by the host's file viewer (app/components/files/FileViewer.vue).
//
// Like the web element (embedWidget.ts) it is an ORDINARY widget whose code is one call,
// here `ctx.embed.file(path)`: the sandbox can't render a PDF or a .docx itself (no
// frame-src, no Office player), so the host draws the viewer over the widget box, the same
// way it draws a camera or a website. Because it is ordinary code in an ordinary tree,
// marketplace, library, groups, wires and mobile reflow need nothing new.
//
// The tree is two files: this `index.js` and the file's pointer (`assets/<name>.json`, see
// ~/widgets/assets). The path below is the pointer's DISPLAY path (`assets/report.pdf`).

export interface FileWidgetInput {
  /** The file's display path in the widget's tree (`assets/report.pdf`). */
  path: string
}

/** The `const file = {…};` line fileWidgetCode writes, on its own line. */
const FILE_PAYLOAD_RE = /^ {2}const file = (\{.*\});$/m

/**
 * The file a widget shows when it is EXACTLY the File widget starter — or null for
 * anything else (including a widget the builder wrote that also calls ctx.embed.file).
 *
 * A round trip, like readEmbedWidget: the answer decides whether "Edit widget" opens the
 * file editor instead of the AI builder, and code the model wrote has logic a file editor
 * can't express.
 */
export function readFileWidget(code: string | null | undefined): FileWidgetInput | null {
  if (!code) return null
  const payload = FILE_PAYLOAD_RE.exec(code)?.[1]
  if (!payload) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const { path } = parsed as { path?: unknown }
  if (typeof path !== 'string') return null
  const input: FileWidgetInput = { path }
  return fileWidgetCode(input) === code || legacyFileWidgetCode(input) === code ? input : null
}

const SHOW_FILE = `  try {
    await ctx.embed.file(file.path);
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    ctx.mount.innerHTML = '<pre style="margin:0;padding:8px;white-space:pre-wrap;color:#f87171;font:12px ui-monospace,monospace"></pre>';
    ctx.mount.querySelector('pre').textContent = message;
  }
`

/** The File widget's code. Besides showing the file it is WIREABLE: it emits `file` with
 *  what the file holds (ctx.files.content — rows, text) at load and after every save, so
 *  a chart wired to a spreadsheet follows its cells. */
export function fileWidgetCode(input: FileWidgetInput): string {
  const file = { path: input.path }
  return `export async function render(ctx) {
  const file = ${JSON.stringify(file)};
${SHOW_FILE}  // Wires: { name, kind, mime, size, sheets?: [{ name, rows }], text?, pages?, truncated? }
  const share = () => ctx.files.content(file.path).then((content) => ctx.emit('file', content), () => {});
  share();
  ctx.files.onChange(share);
}
`
}

/** The code File widgets were written with before they emitted `file` — still a File
 *  widget (it opens the file editor), just not wireable until it is re-added. */
function legacyFileWidgetCode(input: FileWidgetInput): string {
  return `export async function render(ctx) {
  const file = ${JSON.stringify({ path: input.path })};
${SHOW_FILE}}
`
}
