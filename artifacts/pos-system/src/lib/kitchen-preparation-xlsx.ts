import type {
  KitchenPreparationReportRow,
  KitchenPreparationReportSummary,
} from "./kitchen-preparation-report";

type XlsxCell = string | number | null | { value: string | number | null; style?: number };
type XlsxSheet = { name: string; rows: XlsxCell[][] };

export interface KitchenPreparationWorkbookInput {
  fromDate: string;
  toDate: string;
  generatedAt: string;
  rows: KitchenPreparationReportRow[];
  summary: KitchenPreparationReportSummary;
}

function xmlEscape(value: string): string {
  // XML 1.0 rejects these controls even when escaped.  Firestore notes and
  // item names are user-entered, so strip them before writing the workbook.
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function columnName(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const remainder = (n - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

function cellValue(cell: XlsxCell): { value: string | number | null; style?: number } {
  if (typeof cell === "object" && cell !== null) return cell;
  return { value: cell };
}

function worksheetXml(sheet: XlsxSheet): string {
  const rowXml = sheet.rows.map((row, rowIndex) => {
    const cells = row.map((raw, colIndex) => {
      const cell = cellValue(raw);
      const ref = `${columnName(colIndex)}${rowIndex + 1}`;
      if (cell.value === null || cell.value === undefined || cell.value === "") {
        return `<c r="${ref}"/>`;
      }
      if (typeof cell.value === "number" && Number.isFinite(cell.value)) {
        return `<c r="${ref}" t="n"${cell.style === undefined ? "" : ` s="${cell.style}"`}><v>${cell.value}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"${cell.style === undefined ? "" : ` s="${cell.style}"`}><is><t xml:space="preserve">${xmlEscape(String(cell.value))}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");
  const rowCount = Math.max(1, sheet.rows.length);
  const colCount = Math.max(1, ...sheet.rows.map((row) => row.length));
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<dimension ref="A1:${columnName(colCount - 1)}${rowCount}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/><sheetData>${rowXml}</sheetData></worksheet>`;
}

function summaryRows(input: KitchenPreparationWorkbookInput): XlsxCell[][] {
  const s = input.summary;
  return [
    [{ value: "Kitchen Preparation Report", style: 2 }],
    ["Service date range", `${input.fromDate} to ${input.toDate}`],
    ["Generated", input.generatedAt],
    ["Metric", "Value", "Definition"],
    ["Delayed completed dish quantity (SUM)", s.delayedDishQty, "Dish quantity SUM (for example 3 + 2 = 5); valid completed ready/picked_up only; duration ≥15:00.000"],
    ["Delayed completed line rows", s.delayedRows, "Count of KDS item rows with valid completed duration ≥15:00.000; deliberately not a quantity sum"],
    ["Completed dish quantity (SUM)", s.completedQty, "Dish quantity SUM; valid completed ready/picked_up only"],
    ["Completed line rows", s.completedRows, "Rows with valid firedAt and readyAt/picked_up completion timestamp"],
    ["Delayed 15–20 min dish quantity (SUM)", s.delayed15To20Qty, "Dish quantity SUM; 15:00.000 ≤ duration ≤ 20:00.000"],
    ["Delayed >20 min dish quantity (SUM)", s.delayedOver20Qty, "Dish quantity SUM; duration >20:00.000"],
    ["Pending overdue dish quantity (SUM)", s.pendingOverdueQty, "Pending dish quantity SUM with current age ≥15:00.000 (separate from completed delay)"],
    ["Pending overdue line rows", s.pendingOverdueRows, "Pending rows with current age ≥15:00.000"],
    ["Pending dish quantity (all)", s.pendingQty, "Current pending quantity SUM, including under-15-minute rows"],
    ["Invalid timestamp rows", s.invalidRows, "Missing/negative timestamp or negative duration; excluded from metrics"],
    ["Voided rows", s.voidedRows, "Voids excluded from all completion and delay metrics"],
    ["Bulk clear rows", s.bulkClearRows, "readyBy containing CLEAR ALL; excluded from completion/delay metrics"],
    ["Food KDS rows in export", s.totalFoodRows, "Food rows from posKDSItems after the selected filters; source read walks every server page"],
    [],
    ["Report notes", "This is a preparation report, not a historical audit. Recall cannot recover previous bump times; those rows are shown with their current stored timestamps. Bulk clear rows are visibly marked and excluded."],
  ];
}

function detailRows(rows: KitchenPreparationReportRow[]): XlsxCell[][] {
  const headers: XlsxCell[] = [
    { value: "Service date", style: 2 },
    { value: "Floor", style: 2 },
    { value: "Station", style: 2 },
    { value: "Captain / Staff", style: 2 },
    { value: "Table", style: 2 },
    { value: "KOT ID", style: 2 },
    { value: "Item", style: 2 },
    { value: "Quantity", style: 2 },
    { value: "KOT timestamp (IST)", style: 2 },
    { value: "Bump timestamp (IST)", style: 2 },
    { value: "Duration (Excel time)", style: 2 },
    { value: "Chef", style: 2 },
    { value: "Status", style: 2 },
    { value: "Delay band", style: 2 },
    { value: "Pending current age", style: 2 },
  ];
  return [
    headers,
    ...rows.map((row) => [
      row.serviceDateExcel === null ? row.serviceDate : { value: row.serviceDateExcel, style: 3 },
      row.floor,
      row.station,
      row.captain,
      row.table,
      row.kotId,
      row.item,
      row.quantity,
      row.kotTimestampExcel === null ? row.kotTimestampIST : { value: row.kotTimestampExcel, style: 4 },
      row.bumpTimestampExcel === null ? row.bumpTimestampIST : { value: row.bumpTimestampExcel, style: 4 },
      row.durationExcelTime === null ? null : { value: row.durationExcelTime, style: 1 },
      row.chef,
      row.statusLabel,
      row.delayBand,
      row.pendingCurrentAge,
    ]),
  ];
}

const textEncoder = new TextEncoder();

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

/**
 * Small ZIP STORE writer for the browser.  XLSX is an OPC/ZIP package, and
 * STORE is valid for every part; avoiding a large client dependency keeps the
 * Boss bundle focused while still producing a native .xlsx workbook.
 */
function zipStore(files: Array<{ name: string; data: string }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const flags = 0x0800; // UTF-8 names
  for (const file of files) {
    const name = textEncoder.encode(file.name);
    const data = textEncoder.encode(file.data);
    const crc = crc32(data);
    const local = concatBytes([
      u32(0x04034b50), u16(20), u16(flags), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name, data,
    ]);
    localParts.push(local);
    const central = concatBytes([
      u32(0x02014b50), u16(20), u16(20), u16(flags), u16(0), u16(0), u16(0),
      u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), name,
    ]);
    centralParts.push(central);
    offset += local.length;
  }
  const central = concatBytes(centralParts);
  const local = concatBytes(localParts);
  const end = concatBytes([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(central.length), u32(local.length), u16(0),
  ]);
  return concatBytes([local, central, end]);
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="3"><numFmt numFmtId="164" formatCode="[h]:mm:ss.000"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts>` +
    `<fonts count="2"><font><sz val="11"/><name val="Aptos"/></font><font><b/><sz val="11"/><name val="Aptos"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFF90E8"/><bgColor indexed="64"/></patternFill></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="1" borderId="0"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0"/></cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

export function buildKitchenPreparationXlsx(input: KitchenPreparationWorkbookInput): Uint8Array {
  const sheets: XlsxSheet[] = [
    { name: "Summary", rows: summaryRows(input) },
    { name: "Detail", rows: detailRows(input.rows) },
  ];
  const sheetXml = sheets.map((sheet) => worksheetXml(sheet));
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((sheet, index) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("") +
    `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Kitchen Preparation Report</dc:title><dc:creator>HOD Boss Mode</dc:creator><cp:lastModifiedBy>HOD Boss Mode</cp:lastModifiedBy></cp:coreProperties>`;
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>HOD Boss Mode</Application><HeadingPairs><vt:vector xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes" size="2" baseType="variant"><vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant><vt:variant><vt:i4>2</vt:i4></vt:variant></vt:vector></HeadingPairs></Properties>`;

  return zipStore([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rootRels },
    { name: "docProps/core.xml", data: core },
    { name: "docProps/app.xml", data: app },
    { name: "xl/workbook.xml", data: workbook },
    { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
    { name: "xl/styles.xml", data: stylesXml() },
    ...sheetXml.map((data, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data })),
  ]);
}
