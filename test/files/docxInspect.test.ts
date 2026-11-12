// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  CommentRangeEnd,
  CommentRangeStart,
  CommentReference,
  Document,
  FootnoteReferenceRun,
  Header,
  InsertedTextRun,
  Packer,
  Paragraph,
  TextRun
} from 'docx'
import { documentLosses, hasUnsupportedImages, inspectDocx, readPage, readTypography } from '~/files/docxInspect'
import { tiptapToDocx } from '~/files/docxConvert'

async function bytesOf(doc: Document): Promise<Uint8Array> {
  return new Uint8Array(await (await Packer.toBlob(doc)).arrayBuffer())
}

describe('inspectDocx', () => {
  it('finds what the editor would drop', async () => {
    const doc = new Document({
      comments: {
        children: [{ id: 0, author: 'Ann', date: new Date(0), children: [new Paragraph('A remark')] }]
      },
      footnotes: { 1: { children: [new Paragraph('A footnote')] } },
      sections: [{
        properties: { column: { count: 2, space: 708 } },
        headers: { default: new Header({ children: [new Paragraph('Company letterhead')] }) },
        children: [
          new Paragraph({
            children: [
              new CommentRangeStart(0),
              new TextRun({ text: 'Red text', color: 'FF0000' }),
              new CommentRangeEnd(0),
              new TextRun({ children: [new CommentReference(0)] }),
              new FootnoteReferenceRun(1),
              new InsertedTextRun({ text: ' added', id: 1, author: 'Ann', date: '2026-01-01T00:00:00Z' })
            ]
          })
        ]
      }]
    })
    const { losses } = await inspectDocx(await bytesOf(doc))
    expect(losses).toEqual(['headersFooters', 'comments', 'trackedChanges', 'columns', 'footnotes', 'formatting'])
  })

  it('finds nothing to lose in a file the editor saved', async () => {
    const saved = await tiptapToDocx({
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Title' }] },
        { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Quote' }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'x()', marks: [{ type: 'code' }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'let a' }] }
      ]
    })
    const { losses } = await inspectDocx(new Uint8Array(await saved.arrayBuffer()))
    expect(losses).toEqual([])
  })

  it('ignores empty header parts and still reads a file with no extras', async () => {
    const doc = new Document({
      sections: [{ headers: { default: new Header({ children: [new Paragraph('')] }) }, children: [new Paragraph('Plain')] }]
    })
    const { losses, baseline } = await inspectDocx(await bytesOf(doc))
    expect(losses).toEqual([])
    expect(baseline.page).toMatchObject({ width: 11906, height: 16838 })
  })

  it('returns an empty inspection for bytes that are not a zip', async () => {
    const { losses, baseline } = await inspectDocx(new Uint8Array([1, 2, 3]))
    expect(losses).toEqual([])
    expect(baseline.page).toBeUndefined()
  })
})

describe('docx XML readers', () => {
  it('spots text boxes, columns and direct formatting', () => {
    expect(documentLosses('<w:body><w:txbxContent></w:txbxContent></w:body>')).toEqual(['textBoxes'])
    expect(documentLosses('<w:cols w:num="1"/>')).toEqual([])
    expect(documentLosses('<w:cols w:space="720" w:num="3"/>')).toEqual(['columns'])
    expect(documentLosses('<w:jc w:val="center"/>')).toEqual(['formatting'])
    expect(documentLosses('<w:jc w:val="left"/><w:color w:val="auto"/>')).toEqual([])
    expect(documentLosses('<w:rFonts w:hint="eastAsia"/>')).toEqual([])
    expect(documentLosses('<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>')).toEqual(['formatting'])
  })

  it('spots images a browser cannot show', () => {
    expect(hasUnsupportedImages('<p><img src="data:image/x-emf;base64,AAA" /></p>')).toBe(true)
    expect(hasUnsupportedImages('<p><img src="data:image/png;base64,AAA" /></p>')).toBe(false)
  })

  it('reads the body section page setup', () => {
    const xml = '<w:sectPr><w:pgSz w:w="1" w:h="2"/></w:sectPr><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
    expect(readPage(xml)).toEqual({
      width: 12240,
      height: 15840,
      landscape: undefined,
      margin: { top: 1440, right: 1800, bottom: 1440, left: 1800, header: 708, footer: 708 }
    })
  })

  it('reads the body font from the theme when the styles point at it', () => {
    const styles = '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="278" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
      + '<w:style w:type="paragraph" w:styleId="Heading1"><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/></w:rPr></w:style>'
    const theme = '<a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont>'
    expect(readTypography(styles, theme)).toEqual({
      font: 'Aptos',
      headingFont: 'Aptos Display',
      size: 24,
      spacing: { before: undefined, after: 160, line: 278 }
    })
  })
})
