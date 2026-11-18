// A blank Word document for the "Insert Document" doors: a File widget that opens the
// document editor straight away. docx is lazy-loaded — it is heavy.
import { DOCX_MIME } from '~/files/docxConvert'

export async function blankDocFile(name: string): Promise<File> {
  const { tiptapToDocx } = await import('~/files/docxConvert')
  const blob = await tiptapToDocx({ type: 'doc', content: [{ type: 'paragraph' }] })
  return new File([blob], `${name}.docx`, { type: DOCX_MIME })
}
