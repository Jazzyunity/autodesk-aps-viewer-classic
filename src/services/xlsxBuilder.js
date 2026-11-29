import { crc32, deflateRawSync } from 'node:zlib';

const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
const INVALID_SHEET_CHARS = /[:\\/?*\[\]]/g;
const MAX_SHEET_NAME_LENGTH = 31;

function escapeXml(value) {
  return String(value ?? '')
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function columnIndexToLetter(index) {
  let n = index;
  let letters = '';
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

/**
 * Sanitize an Excel/Google Sheets tab name (max 31 chars, no forbidden characters, unique).
 */
export function sanitizeSheetName(rawName, existingNames = new Set()) {
  const cleaned = String(rawName ?? '')
    .replace(INVALID_XML_CHARS, '')
    .replace(INVALID_SHEET_CHARS, '_')
    .replace(/^'+|'+$/g, '')
    .trim();

  const base = (cleaned || 'Sheet').slice(0, MAX_SHEET_NAME_LENGTH);
  let candidate = base;
  let counter = 2;

  while (existingNames.has(candidate.toLowerCase())) {
    const suffix = ` (${counter})`;
    candidate = `${base.slice(0, MAX_SHEET_NAME_LENGTH - suffix.length)}${suffix}`;
    counter += 1;
  }

  existingNames.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Build an uncompressed/deflate-compressed ZIP archive from `{ name, content }` entries.
 */
export function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf8');
    const rawBuffer = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(String(entry.content), 'utf8');
    const compressed = deflateRawSync(rawBuffer);
    const checksum = crc32(rawBuffer) >>> 0;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8); // compression method: deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuffer.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localChunks.push(localHeader, nameBuffer, compressed);

    // Central directory file header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuffer.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attributes
    centralHeader.writeUInt32LE(0, 38); // external attributes
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuffer);
    offset += localHeader.length + nameBuffer.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDirectory, eocd]);
}

function buildWorksheetXml({ columns, rows }) {
  const safeColumns = Array.isArray(columns) && columns.length ? columns : ['Value'];
  const safeRows = Array.isArray(rows) ? rows : [];
  const allRows = [safeColumns, ...safeRows];
  const lastCol = columnIndexToLetter(Math.max(0, safeColumns.length - 1));
  const lastRow = Math.max(1, allRows.length);

  // Estimate column widths for clean display in Excel & Google Sheets
  const colWidths = safeColumns.map((col, colIdx) => {
    let maxLen = String(col ?? '').length;
    const sampleLimit = Math.min(safeRows.length, 250);
    for (let r = 0; r < sampleLimit; r += 1) {
      const cellLen = String(safeRows[r]?.[colIdx] ?? '').length;
      if (cellLen > maxLen) maxLen = cellLen;
    }
    return Math.min(48, Math.max(12, maxLen + 3));
  });

  const colsXml = colWidths
    .map(
      (width, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`
    )
    .join('');

  const rowsXml = allRows
    .map((row, rowIdx) => {
      const rowNum = rowIdx + 1;
      const isHeader = rowIdx === 0;
      const cellsXml = safeColumns
        .map((_, colIdx) => {
          const ref = `${columnIndexToLetter(colIdx)}${rowNum}`;
          const rawVal = row?.[colIdx];

          if (rawVal === null || rawVal === undefined || rawVal === '') {
            return isHeader ? `<c r="${ref}" s="1" t="inlineStr"><is><t></t></is></c>` : '';
          }

          if (!isHeader && typeof rawVal === 'number' && Number.isFinite(rawVal)) {
            return `<c r="${ref}"><v>${rawVal}</v></c>`;
          }

          const strVal = String(rawVal).replace(INVALID_XML_CHARS, '');
          const preserve = /^\s|\s$/.test(strVal) ? ' xml:space="preserve"' : '';
          const styleAttr = isHeader ? ' s="1"' : '';
          return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t${preserve}>${escapeXml(strVal)}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');

      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="A1:${lastCol}${lastRow}"/>`,
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="18"/>',
    `<cols>${colsXml}</cols>`,
    `<sheetData>${rowsXml}</sheetData>`,
    `<autoFilter ref="A1:${lastCol}${lastRow}"/>`,
    '</worksheet>',
  ].join('');
}

function buildStylesXml() {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="2">',
    '<font><sz val="10"/><name val="Calibri"/></font>',
    '<font><b/><sz val="10"/><color rgb="FF0F172A"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="3">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>',
    '</fills>',
    '<borders count="2">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="2">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');
}

/**
 * Build a multi-sheet OOXML `.xlsx` Buffer from `{ name, columns, rows }[]`.
 */
export function buildXlsxBuffer(sheets = []) {
  const inputSheets = Array.isArray(sheets) && sheets.length
    ? sheets
    : [{ name: 'Summary', columns: ['Info'], rows: [['No data extracted']] }];

  const usedNames = new Set();
  const normalizedSheets = inputSheets.map((sheet, index) => ({
    name: sanitizeSheetName(sheet?.name || `Sheet ${index + 1}`, usedNames),
    columns: Array.isArray(sheet?.columns) && sheet.columns.length ? sheet.columns : ['Value'],
    rows: Array.isArray(sheet?.rows) ? sheet.rows : [],
  }));

  const entries = [
    {
      name: '[Content_Types].xml',
      content: [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        ...normalizedSheets.map(
          (_, idx) =>
            `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        ),
        '</Types>',
      ].join(''),
    },
    {
      name: '_rels/.rels',
      content: [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
        '</Relationships>',
      ].join(''),
    },
    {
      name: 'xl/workbook.xml',
      content: [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
        '<sheets>',
        ...normalizedSheets.map(
          (sheet, idx) =>
            `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
        ),
        '</sheets>',
        '</workbook>',
      ].join(''),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
        ...normalizedSheets.map(
          (_, idx) =>
            `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`
        ),
        `<Relationship Id="rId${normalizedSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
        '</Relationships>',
      ].join(''),
    },
    {
      name: 'xl/styles.xml',
      content: buildStylesXml(),
    },
    ...normalizedSheets.map((sheet, idx) => ({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: buildWorksheetXml(sheet),
    })),
  ];

  return buildZip(entries);
}
