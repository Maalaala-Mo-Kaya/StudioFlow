// A Word document (.docx) written by hand: WordprocessingML, zipped with fflate. Used by the price
// list export and the school balance sheet. No Word library: the app stays small and works offline.
import { strToU8, zipSync, type Zippable } from 'fflate';

export const xml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const run = (text: string, o: { bold?: boolean; size?: number; color?: string; italic?: boolean } = {}) =>
  `<w:r><w:rPr>${o.bold ? '<w:b/>' : ''}${o.italic ? '<w:i/>' : ''}${o.color ? `<w:color w:val="${o.color}"/>` : ''}<w:sz w:val="${o.size ?? 20}"/></w:rPr><w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;

export const para = (runs: string, o: { after?: number; before?: number; indent?: number; keepNext?: boolean; pageBreak?: boolean } = {}) =>
  `<w:p><w:pPr>${o.pageBreak ? '<w:pageBreakBefore/>' : ''}${o.keepNext ? '<w:keepNext/>' : ''}<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 60}"/>${o.indent ? `<w:ind w:left="${o.indent}"/>` : ''}</w:pPr>${runs}</w:p>`;

/** A table cell's text with its own look (otherwise plain). */
export interface Cell { text: string; bold?: boolean; color?: string; fill?: string }

/**
 * A bordered table; the first row is the header (repeated on each page). `widths` in twentieths of a point.
 * `look`: the header's fill ('' none) and text colour, and the border colour.
 */
export function table(header: string[], rows: (string | Cell)[][], widths: number[], right: number[] = [],
  look: { headerFill?: string; headerColor?: string; borderColor?: string } = {}) {
  const headerFill = look.headerFill ?? 'F3E7C4';
  const cell = (value: string | Cell, i: number, head: boolean) => {
    const c = typeof value === 'string' ? { text: value } : value;
    const fill = head ? headerFill : c.fill;
    return `<w:tc><w:tcPr><w:tcW w:w="${widths[i]}" w:type="dxa"/>${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ''}</w:tcPr>`
      + c.text.split('\n').map((line) => `<w:p><w:pPr><w:spacing w:after="0"/>${right.includes(i) ? '<w:jc w:val="right"/>' : ''}</w:pPr>${run(line, { bold: head || c.bold, size: 18, color: head ? look.headerColor : c.color })}</w:p>`).join('')
      + '</w:tc>';
  };
  const border = (side: string) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="${look.borderColor ?? 'B8A06A'}"/>`;
  return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblLayout w:type="fixed"/>`
    + `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(border).join('')}</w:tblBorders>`
    + '<w:tblCellMar><w:left w:w="80" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>'
    + `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`
    + `<w:tr><w:trPr><w:tblHeader/></w:trPr>${header.map((h, i) => cell(h, i, true)).join('')}</w:tr>`
    + rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((c, i) => cell(c, i, false)).join('')}</w:tr>`).join('')
    + '</w:tbl>';
}

/**
 * The .docx file: `body` paragraphs and tables on letter pages (1.875 cm margins, portrait).
 * `extra`: more parts, with the document's relationships XML when they need one.
 */
export function docxBlob(body: string, extra: { files?: Zippable; documentRels?: string } = {}): Blob {
  const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
    + body
    + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>'
    + '</w:body></w:document>';
  const files: Zippable = {
    '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '</Types>'),
    '_rels/.rels': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
      + '</Relationships>'),
    'word/document.xml': strToU8(document),
    ...(extra.documentRels ? { 'word/_rels/document.xml.rels': strToU8(extra.documentRels) } : {}),
    ...extra.files,
  };
  return new Blob([zipSync(files)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
