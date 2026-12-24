import { quoted } from "./map-source.ts";

const sections = 18;
const menuCount = 159;
const countsOffset = 0x100da;
const basesOffset = 0x100ec;
const menuOffset = 0x138f0;
const menuStride = 35;
const functionOffset = 0x5b38;
const functionStride = 6;
const functionCount = 44;

export const PANEL_UI_READER_ADDRESSES: Readonly<Record<string, number>> = {
  COUNTS: countsOffset,
  BASES: basesOffset,
  MENU_ROWS: menuOffset,
  FUNCTION_ROWS: functionOffset,
};

interface Menu {
  number: string;
  group: string;
  label: string;
  offset: number;
  manualPage: number;
}

interface PanelFunction {
  index: number;
  label: string;
  offset: number;
}

function displayText(data: Buffer): string {
  // Buffer's "ascii" decoding would silently mask any high bits.
  if (data.some(byte => byte < 0x20 || byte > 0x7e) || !data.some(byte => byte !== 0x20)) {
    throw new Error("invalid display text");
  }
  return data.toString("ascii").trimEnd();
}

export function readMenus(image: Buffer): Menu[] {
  const counts = image.subarray(countsOffset, countsOffset + sections);
  const bases = image.subarray(basesOffset, basesOffset + sections);
  if (bases.length !== sections || counts.includes(0) || counts.reduce((n, count) => n + count, 0) !== menuCount) {
    throw new Error("invalid menu section counts");
  }
  const rows: Menu[] = [];
  for (const [section, count] of counts.entries()) {
    if (bases[section] !== rows.length) throw new Error(`unexpected base for section ${section + 1}`);
    for (let item = 1; item <= count; item++) {
      const offset = menuOffset + menuStride * rows.length;
      const row = image.subarray(offset, offset + menuStride);
      const number = `${String(section + 1).padStart(2, "0")}-${String(item).padStart(2, "0")}`;
      if (row.length !== menuStride || !row.subarray(0, 5).equals(Buffer.from(number, "ascii"))) {
        throw new Error(`expected menu record ${number}`);
      }
      // These boundaries are printed pages, not PDF page indices.
      const manualPage = 51 + ["04-09", "08-01", "13-01", "16-18"].filter(first => number >= first).length;
      rows.push({ number, group: displayText(row.subarray(5, 15)), label: displayText(row.subarray(15)), offset, manualPage });
    }
  }
  return rows;
}

export function checkManual(rows: Menu[], text: string): void {
  const pages = text.split("\f");
  for (let printed = 51; printed <= 55; printed++) {
    const page = pages[printed + 1]; // The zero-based PDF index includes the cover.
    if (page === undefined) throw new Error("expected the English Operating Manual with PDF page breaks");
    const expected = new Set(rows.filter(row => row.manualPage === printed).map(row => row.number));
    const found = new Set(page.match(/(?<![\p{Nd}-])\p{Nd}{2}-\p{Nd}{2}(?![\p{Nd}-])/gu));
    const difference = (left: Set<string>, right: Set<string>) => [...left].filter(id => !right.has(id));
    const missing = difference(expected, found);
    const unexpected = difference(found, expected);
    if (missing.length || unexpected.length) {
      // UTF-8 byte order matches Python's code point sort, including non-BMP digits.
      const list = (ids: string[]) => `[${ids.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(quoted).join(", ")}]`;
      throw new Error(`OM p. ${printed}: missing ${list(missing)}, unexpected ${list(unexpected)}`);
    }
  }
}

export function readFunctions(image: Buffer): PanelFunction[] {
  const rows: PanelFunction[] = [];
  for (let index = 0; index < functionCount; index++) {
    const offset = functionOffset + index * functionStride;
    const row = image.subarray(offset, offset + functionStride);
    const length = row[0] - 0x30;
    if (row.length !== functionStride || length < 1 || length > 5) {
      throw new Error(`invalid function length at ID ${index}`);
    }
    if (row.subarray(1 + length).some(byte => byte !== 0x20)) {
      throw new Error(`invalid function padding at ID ${index}`);
    }
    const text = row.subarray(1, 1 + length);
    const label = length === 1 && (text[0] === 0x86 || text[0] === 0x87)
      ? `glyph 0x${text[0].toString(16)}` : displayText(text);
    rows.push({ index, label, offset });
  }
  return rows;
}
