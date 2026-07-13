// Extraction unit test (spec §5.2) — validates the document parsers wired into
// `extractText`: PDF (unpdf), spreadsheets incl. .xlsb/.ods (SheetJS) and
// presentations .pptx (officeparser). Fixtures are generated in-memory so the
// test is self-contained (no checked-in binaries).
// Run: pnpm --filter jarvis-file-knowledge test:extract
//   (or: node --import tsx test/extract.test.mjs)
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'

import * as XLSX from 'xlsx'

import { extractText, mimeFor } from '../src/extract.ts'

/** Build a minimal, single-page PDF containing `text` (valid xref table). */
function buildPdf(text) {
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, // contents stream, filled below
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`
  bodies[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`

  let pdf = '%PDF-1.4\n'
  const offsets = []
  bodies.forEach((body, i) => {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefStart = pdf.length
  pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`
  return Buffer.from(pdf, 'latin1')
}

/** Build a ZIP archive from stored (uncompressed) entries. */
function buildZip(entries) {
  const parts = []
  const central = []
  let offset = 0
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const crc = crc32(data) >>> 0
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    parts.push(local, nameBuf, data)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(data.length, 20)
    cd.writeUInt32LE(data.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(Buffer.concat([cd, nameBuf]))
    offset += local.length + nameBuf.length + data.length
  }
  const centralStart = offset
  const centralBuf = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(centralStart, 16)
  return Buffer.concat([...parts, centralBuf, eocd])
}

/** Build a minimal .pptx containing a single slide with `text`. */
function buildPptx(text) {
  const NS =
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
  const b = (s) => Buffer.from(s, 'utf8')
  return buildZip([
    {
      name: '[Content_Types].xml',
      data: b(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
          '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
          '</Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: b(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'ppt/presentation.xml',
      data: b(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}>` +
          '<p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
      ),
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: b(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>' +
          '</Relationships>',
      ),
    },
    {
      name: 'ppt/slides/slide1.xml',
      data: b(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}>` +
          `<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>` +
          '</p:sld>',
      ),
    },
  ])
}

/** Write a SheetJS workbook to `bookType` bytes. */
function buildWorkbook(bookType) {
  const ws = XLSX.utils.aoa_to_sheet([
    ['City', 'Population'],
    ['Metropolis', 9000001],
  ])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Cities')
  return XLSX.write(wb, { type: 'buffer', bookType })
}

async function main() {
  const dir = await mkdtemp(path.join(tmpdir(), 'fk-extract-'))
  try {
    // 1. PDF — embedded text is extracted.
    const pdfPath = path.join(dir, 'doc.pdf')
    await writeFile(pdfPath, buildPdf('Hello PDF'))
    const pdfText = await extractText(pdfPath)
    assert(pdfText?.includes('Hello PDF'), `pdf text missing, got: ${JSON.stringify(pdfText)}`)
    console.log('✓ .pdf extracted')

    // 2. Excel binary (.xlsb) — sheet content is flattened to CSV.
    const xlsbPath = path.join(dir, 'book.xlsb')
    await writeFile(xlsbPath, buildWorkbook('xlsb'))
    const xlsbText = await extractText(xlsbPath)
    assert(xlsbText?.includes('Metropolis'), `xlsb text missing, got: ${JSON.stringify(xlsbText)}`)
    assert(xlsbText.includes('9000001'), 'xlsb numeric cell missing')
    console.log('✓ .xlsb extracted')

    // 3. OpenDocument spreadsheet (.ods).
    const odsPath = path.join(dir, 'book.ods')
    await writeFile(odsPath, buildWorkbook('ods'))
    const odsText = await extractText(odsPath)
    assert(odsText?.includes('Metropolis'), `ods text missing, got: ${JSON.stringify(odsText)}`)
    console.log('✓ .ods extracted')

    // 4. Presentation (.pptx) — slide text is extracted.
    const pptxPath = path.join(dir, 'deck.pptx')
    await writeFile(pptxPath, buildPptx('Hello PPTX'))
    const pptxText = await extractText(pptxPath)
    assert(pptxText?.includes('Hello PPTX'), `pptx text missing, got: ${JSON.stringify(pptxText)}`)
    console.log('✓ .pptx extracted')

    // 5. Corrupt bytes are skipped (guarded), not thrown.
    const badPath = path.join(dir, 'broken.pdf')
    await writeFile(badPath, Buffer.from('not really a pdf'))
    assert.equal(await extractText(badPath), null, 'corrupt pdf must skip (null), not throw')
    console.log('✓ corrupt document skipped gracefully')

    // 6. MIME map covers the new extensions.
    assert.equal(mimeFor('a.pdf'), 'application/pdf')
    assert.equal(
      mimeFor('a.pptx'),
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    )
    assert.equal(mimeFor('a.xlsb'), 'application/vnd.ms-excel.sheet.binary.macroEnabled.12')
    assert.equal(mimeFor('a.ods'), 'application/vnd.oasis.opendocument.spreadsheet')
    assert.equal(mimeFor('a.odp'), 'application/vnd.oasis.opendocument.presentation')
    console.log('✓ mime types mapped')

    console.log('\nAll extraction tests passed.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
