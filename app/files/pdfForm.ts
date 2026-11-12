// AcroForm filling for the PDF editor: read a document's fields into plain values the Form
// panel edits, and write the changed ones back with pdf-lib on save.
//
// pdf-lib loads lazily (only an editor that opens the panel or saves pays for it). Only
// the fields the user actually changed are written: setting a field regenerates its
// appearance, and an untouched field should keep the one its author made.

import type { PDFDocument, PDFField } from 'pdf-lib'

export type PdfFormValue = string | boolean | string[]
export type PdfFormFieldKind = 'text' | 'checkbox' | 'dropdown' | 'radio' | 'list'

export interface PdfFormField {
  /** Fully qualified field name (the key a value is written back under). */
  name: string
  /** What to show: the field's tooltip (/TU) when it has one, else its name. */
  label: string
  kind: PdfFormFieldKind
  value: PdfFormValue
  options?: string[]
  multiline?: boolean
  multiple?: boolean
  maxLength?: number
  readOnly: boolean
}

type PdfLib = typeof import('pdf-lib')

/** A PDF pdf-lib can't edit: 'encrypted' (it would write a broken file) or 'invalid'. */
export class PdfEditError extends Error {
  constructor(readonly code: 'encrypted' | 'invalid', cause?: unknown) {
    super(code === 'encrypted' ? 'The PDF is encrypted' : 'The PDF could not be read')
    this.name = 'PdfEditError'
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause
  }
}

/** Load bytes into pdf-lib, mapping its failures onto PdfEditError. */
export async function loadPdfLib(bytes: Uint8Array | ArrayBuffer): Promise<{ lib: PdfLib, doc: PDFDocument }> {
  const lib = await import('pdf-lib')
  try {
    return { lib, doc: await lib.PDFDocument.load(bytes) }
  } catch (err) {
    // pdf-lib's error classes are compiled to ES5, where `instanceof` doesn't hold; ask
    // the document itself instead.
    const encrypted = await lib.PDFDocument.load(bytes, { ignoreEncryption: true }).then((d) => d.isEncrypted, () => false)
    throw new PdfEditError(encrypted ? 'encrypted' : 'invalid', err)
  }
}

function fieldLabel(lib: PdfLib, field: PDFField): string {
  const tu = field.acroField.dict.lookup(lib.PDFName.of('TU'))
  const text = tu instanceof lib.PDFString || tu instanceof lib.PDFHexString ? tu.decodeText().trim() : ''
  return text || field.getName()
}

function describe(lib: PdfLib, field: PDFField): PdfFormField | null {
  const base = { name: field.getName(), label: fieldLabel(lib, field), readOnly: field.isReadOnly() }
  if (field instanceof lib.PDFTextField) {
    return { ...base, kind: 'text', value: field.getText() ?? '', multiline: field.isMultiline(), maxLength: field.getMaxLength() }
  }
  if (field instanceof lib.PDFCheckBox) return { ...base, kind: 'checkbox', value: field.isChecked() }
  if (field instanceof lib.PDFDropdown) {
    const multiple = field.isMultiselect()
    const selected = field.getSelected()
    return { ...base, kind: 'dropdown', options: field.getOptions(), multiple, value: multiple ? selected : (selected[0] ?? '') }
  }
  if (field instanceof lib.PDFRadioGroup) return { ...base, kind: 'radio', options: field.getOptions(), value: field.getSelected() ?? '' }
  if (field instanceof lib.PDFOptionList) {
    return { ...base, kind: 'list', options: field.getOptions(), multiple: field.isMultiselect(), value: field.getSelected() }
  }
  // Push buttons and signatures have nothing to fill in.
  return null
}

/** Read the form fields of a loaded document ([] when it has no AcroForm). */
export function readFormFields(lib: PdfLib, doc: PDFDocument): PdfFormField[] {
  // getForm() would CREATE an AcroForm on a document without one.
  if (!doc.catalog.getAcroForm()) return []
  const out: PdfFormField[] = []
  for (const field of doc.getForm().getFields()) {
    try {
      const d = describe(lib, field)
      if (d) out.push(d)
    } catch {
      // One malformed field must not hide the rest.
    }
  }
  return out
}

/** The fields of a PDF file's form. Throws PdfEditError for an encrypted or unreadable file. */
export async function readPdfForm(bytes: Uint8Array | ArrayBuffer): Promise<PdfFormField[]> {
  const { lib, doc } = await loadPdfLib(bytes)
  return readFormFields(lib, doc)
}

function sameValue(a: PdfFormValue | undefined, b: PdfFormValue | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = Array.isArray(a) ? a : []
    const y = Array.isArray(b) ? b : []
    return x.length === y.length && x.every((v, i) => v === y[i])
  }
  return a === b
}

/** The values that differ from the fields' current ones. */
export function formChanges(fields: readonly PdfFormField[], values: Record<string, PdfFormValue>): Record<string, PdfFormValue> {
  const out: Record<string, PdfFormValue> = {}
  for (const f of fields) {
    if (f.readOnly || !(f.name in values)) continue
    const v = values[f.name]!
    if (!sameValue(v, f.value)) out[f.name] = v
  }
  return out
}

/** Write `values` into the document's form. Returns whether anything was set. */
export function fillPdfForm(lib: PdfLib, doc: PDFDocument, values: Record<string, PdfFormValue>): boolean {
  const names = Object.keys(values)
  if (!names.length || !doc.catalog.getAcroForm()) return false
  const form = doc.getForm()
  let changed = false
  for (const name of names) {
    const field = form.getFieldMaybe(name)
    if (!field || field.isReadOnly()) continue
    const value = values[name]!
    const list = Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : []
    if (field instanceof lib.PDFTextField) {
      const max = field.getMaxLength()
      const text = String(value ?? '')
      field.setText((max !== undefined ? text.slice(0, max) : text) || undefined)
    } else if (field instanceof lib.PDFCheckBox) {
      if (value) field.check()
      else field.uncheck()
    } else if (field instanceof lib.PDFRadioGroup) {
      const pick = list[0]
      if (pick && field.getOptions().includes(pick)) field.select(pick)
      else if (!pick) field.clear()
      else continue
    } else if (field instanceof lib.PDFDropdown || field instanceof lib.PDFOptionList) {
      const options = field.getOptions()
      const editable = field instanceof lib.PDFDropdown && field.isEditable()
      const picks = list.filter((v) => editable || options.includes(v))
      if (picks.length) field.select(field.isMultiselect() ? picks : picks[0]!)
      else field.clear()
    } else {
      continue
    }
    changed = true
  }
  return changed
}
