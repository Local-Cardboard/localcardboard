import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const WOFF2_PATH = "src/app/fonts/commissioner-1.012-latin-ext.woff2";
const OFL_PATH = "src/app/fonts/COMMISSIONER-OFL.txt";
const LAYOUT_PATH = "src/app/layout.tsx";
const MAX_WOFF2_BYTES = 48_000;

const KNOWN_WOFF2_TAGS = [
  "cmap",
  "head",
  "hhea",
  "hmtx",
  "maxp",
  "name",
  "OS/2",
  "post",
  "cvt ",
  "fpgm",
  "glyf",
  "loca",
  "prep",
  "CFF ",
  "VORG",
  "EBDT",
  "EBLC",
  "gasp",
  "hdmx",
  "kern",
  "LTSH",
  "PCLT",
  "VDMX",
  "vhea",
  "vmtx",
  "BASE",
  "GDEF",
  "GPOS",
  "GSUB",
  "EBSC",
  "JSTF",
  "MATH",
  "CBDT",
  "CBLC",
  "COLR",
  "CPAL",
  "SVG ",
  "sbix",
  "acnt",
  "avar",
  "bdat",
  "bloc",
  "bsln",
  "cvar",
  "fdsc",
  "feat",
  "fmtx",
  "fvar",
  "gvar",
  "hsty",
  "just",
  "lcar",
  "mort",
  "morx",
  "opbd",
  "prop",
  "trak",
  "Zapf",
  "Silf",
  "Glat",
  "Gloc",
  "Feat",
  "Sill",
] as const;

interface Woff2Table {
  tag: string;
  transformVersion: number;
  origLength: number;
  data: Buffer;
}

interface VariationAxis {
  tag: string;
  min: number;
  default: number;
  max: number;
}

function readUIntBase128(buf: Buffer, start: number): { value: number; next: number } {
  let acc = 0;
  let offset = start;
  for (let i = 0; i < 5; i++) {
    const byte = buf[offset];
    if (byte === undefined) {
      throw new Error(`Unexpected EOF reading UIntBase128 at ${offset}`);
    }
    offset += 1;
    if (i === 0 && byte === 0x80) {
      throw new Error("Leading zero in UIntBase128");
    }
    if ((acc & 0xfe000000) !== 0) {
      throw new Error("UIntBase128 overflow");
    }
    acc = (acc << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      return { value: acc >>> 0, next: offset };
    }
  }
  throw new Error("UIntBase128 exceeded 5 bytes");
}

function parseWoff2Tables(buf: Buffer): Map<string, Woff2Table> {
  const signature = buf.subarray(0, 4).toString("ascii");
  if (signature !== "wOF2") {
    throw new Error(`Expected wOF2 signature, got ${signature}`);
  }
  const declaredLength = buf.readUInt32BE(8);
  if (declaredLength !== buf.byteLength) {
    throw new Error(`Header length ${declaredLength} !== file size ${buf.byteLength}`);
  }
  const numTables = buf.readUInt16BE(12);
  const totalCompressedSize = buf.readUInt32BE(20);

  const directory: Array<{
    tag: string;
    transformVersion: number;
    origLength: number;
    streamLength: number;
  }> = [];
  let offset = 48;

  for (let i = 0; i < numTables; i++) {
    const flags = buf[offset];
    if (flags === undefined) {
      throw new Error(`Unexpected EOF in WOFF2 table directory at entry ${i}`);
    }
    offset += 1;
    const tagIndex = flags & 0x3f;
    const transformVersion = (flags >>> 6) & 0x03;

    let tag: string;
    if (tagIndex === 63) {
      tag = buf.subarray(offset, offset + 4).toString("ascii");
      offset += 4;
    } else {
      const known = KNOWN_WOFF2_TAGS[tagIndex];
      if (!known) {
        throw new Error(`Unknown WOFF2 table index ${tagIndex}`);
      }
      tag = known;
    }

    const orig = readUIntBase128(buf, offset);
    offset = orig.next;

    const hasTransformLength =
      tag === "glyf" || tag === "loca" ? transformVersion === 0 : transformVersion !== 0;
    let streamLength = orig.value;
    if (hasTransformLength) {
      const xform = readUIntBase128(buf, offset);
      offset = xform.next;
      streamLength = xform.value;
    }

    directory.push({ tag, transformVersion, origLength: orig.value, streamLength });
  }

  const compressed = buf.subarray(offset, offset + totalCompressedSize);
  const stream = brotliDecompressSync(compressed);

  const tables = new Map<string, Woff2Table>();
  let cursor = 0;
  for (const entry of directory) {
    const data = stream.subarray(cursor, cursor + entry.streamLength);
    if (data.byteLength !== entry.streamLength) {
      throw new Error(`Decompressed stream too short for table ${entry.tag}`);
    }
    cursor += entry.streamLength;
    tables.set(entry.tag, {
      tag: entry.tag,
      transformVersion: entry.transformVersion,
      origLength: entry.origLength,
      data,
    });
  }

  return tables;
}

function requireTable(tables: Map<string, Woff2Table>, tag: string): Woff2Table {
  const table = tables.get(tag);
  if (!table) {
    throw new Error(`Missing required font table ${tag}`);
  }
  return table;
}

function decodeUtf16Be(buf: Buffer): string {
  const units: number[] = [];
  for (let i = 0; i + 1 < buf.byteLength; i += 2) {
    units.push(buf.readUInt16BE(i));
  }
  return String.fromCharCode(...units);
}

function readNameStrings(nameTable: Buffer, targetNameId: number): string[] {
  const count = nameTable.readUInt16BE(2);
  const storageOffset = nameTable.readUInt16BE(4);
  const results: string[] = [];
  for (let i = 0; i < count; i++) {
    const base = 6 + i * 12;
    const platformId = nameTable.readUInt16BE(base);
    const nameId = nameTable.readUInt16BE(base + 6);
    if (nameId !== targetNameId) continue;
    const length = nameTable.readUInt16BE(base + 8);
    const stringOffset = nameTable.readUInt16BE(base + 10);
    const slice = nameTable.subarray(
      storageOffset + stringOffset,
      storageOffset + stringOffset + length,
    );
    if (platformId === 0 || platformId === 3) {
      results.push(decodeUtf16Be(slice));
    } else if (platformId === 1) {
      results.push(slice.toString("latin1"));
    }
  }
  return results;
}

function readFvarAxes(fvarTable: Buffer): VariationAxis[] {
  const axesArrayOffset = fvarTable.readUInt16BE(4);
  const axisCount = fvarTable.readUInt16BE(8);
  const axisSize = fvarTable.readUInt16BE(10);
  const axes: VariationAxis[] = [];
  for (let i = 0; i < axisCount; i++) {
    const base = axesArrayOffset + i * axisSize;
    axes.push({
      tag: fvarTable.subarray(base, base + 4).toString("ascii"),
      min: fvarTable.readInt32BE(base + 4) / 65536,
      default: fvarTable.readInt32BE(base + 8) / 65536,
      max: fvarTable.readInt32BE(base + 12) / 65536,
    });
  }
  return axes;
}

function readCmap(cmapTable: Buffer): Map<number, number> {
  const numTables = cmapTable.readUInt16BE(2);
  let format4Offset: number | null = null;
  let format12Offset: number | null = null;

  for (let i = 0; i < numTables; i++) {
    const base = 4 + i * 8;
    const platformId = cmapTable.readUInt16BE(base);
    const encodingId = cmapTable.readUInt16BE(base + 2);
    const subtableOffset = cmapTable.readUInt32BE(base + 4);
    const isUnicode =
      platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;

    const format = cmapTable.readUInt16BE(subtableOffset);
    if (format === 12 && format12Offset === null) {
      format12Offset = subtableOffset;
    } else if (format === 4 && format4Offset === null) {
      format4Offset = subtableOffset;
    }
  }

  const map = new Map<number, number>();
  if (format12Offset !== null) {
    const numGroups = cmapTable.readUInt32BE(format12Offset + 12);
    for (let i = 0; i < numGroups; i++) {
      const base = format12Offset + 16 + i * 12;
      const startCode = cmapTable.readUInt32BE(base);
      const endCode = cmapTable.readUInt32BE(base + 4);
      const startGlyphId = cmapTable.readUInt32BE(base + 8);
      for (let cp = startCode; cp <= endCode; cp++) {
        map.set(cp, startGlyphId + (cp - startCode));
      }
    }
    return map;
  }

  if (format4Offset === null) {
    throw new Error("No Unicode format 4 or format 12 cmap subtable found");
  }

  const segCount = cmapTable.readUInt16BE(format4Offset + 6) / 2;
  const endCodesStart = format4Offset + 14;
  const startCodesStart = endCodesStart + segCount * 2 + 2;
  const idDeltasStart = startCodesStart + segCount * 2;
  const idRangeOffsetsStart = idDeltasStart + segCount * 2;

  for (let seg = 0; seg < segCount; seg++) {
    const endCode = cmapTable.readUInt16BE(endCodesStart + seg * 2);
    const startCode = cmapTable.readUInt16BE(startCodesStart + seg * 2);
    if (startCode === 0xffff && endCode === 0xffff) continue;
    const idDelta = cmapTable.readInt16BE(idDeltasStart + seg * 2);
    const idRangeOffsetPos = idRangeOffsetsStart + seg * 2;
    const idRangeOffset = cmapTable.readUInt16BE(idRangeOffsetPos);

    for (let cp = startCode; cp <= endCode; cp++) {
      let glyphId: number;
      if (idRangeOffset === 0) {
        glyphId = (cp + idDelta) & 0xffff;
      } else {
        const glyphPos = idRangeOffsetPos + idRangeOffset + (cp - startCode) * 2;
        const rawGlyph = cmapTable.readUInt16BE(glyphPos);
        glyphId = rawGlyph === 0 ? 0 : (rawGlyph + idDelta) & 0xffff;
      }
      if (glyphId !== 0) {
        map.set(cp, glyphId);
      }
    }
  }

  return map;
}

function readCoverage(buf: Buffer, offset: number): number[] {
  const format = buf.readUInt16BE(offset);
  if (format === 1) {
    const count = buf.readUInt16BE(offset + 2);
    const glyphs: number[] = [];
    for (let i = 0; i < count; i++) {
      glyphs.push(buf.readUInt16BE(offset + 4 + i * 2));
    }
    return glyphs;
  }
  if (format === 2) {
    const count = buf.readUInt16BE(offset + 2);
    const glyphs: number[] = [];
    for (let i = 0; i < count; i++) {
      const base = offset + 4 + i * 6;
      const startGlyph = buf.readUInt16BE(base);
      const endGlyph = buf.readUInt16BE(base + 2);
      const startCoverageIndex = buf.readUInt16BE(base + 4);
      for (let g = startGlyph; g <= endGlyph; g++) {
        glyphs[startCoverageIndex + (g - startGlyph)] = g;
      }
    }
    return glyphs;
  }
  throw new Error(`Unsupported Coverage format ${format}`);
}

function applySingleSubst(buf: Buffer, subtableOffset: number, mapping: Map<number, number>): void {
  const substFormat = buf.readUInt16BE(subtableOffset);
  const coverageOffset = subtableOffset + buf.readUInt16BE(subtableOffset + 2);
  const covered = readCoverage(buf, coverageOffset);

  if (substFormat === 1) {
    const delta = buf.readInt16BE(subtableOffset + 4);
    for (const glyphId of covered) {
      mapping.set(glyphId, (glyphId + delta) & 0xffff);
    }
    return;
  }
  if (substFormat === 2) {
    const glyphCount = buf.readUInt16BE(subtableOffset + 4);
    for (let i = 0; i < glyphCount; i++) {
      const coveredGlyph = covered[i];
      if (coveredGlyph !== undefined) {
        mapping.set(coveredGlyph, buf.readUInt16BE(subtableOffset + 6 + i * 2));
      }
    }
    return;
  }
  throw new Error(`Unsupported SingleSubst format ${substFormat}`);
}

function readGsubFeatureSingleSubst(gsubTable: Buffer, featureTag: string): Map<number, number> {
  const featureListOffset = gsubTable.readUInt16BE(6);
  const lookupListOffset = gsubTable.readUInt16BE(8);

  const featureCount = gsubTable.readUInt16BE(featureListOffset);
  const lookupIndices = new Set<number>();
  for (let i = 0; i < featureCount; i++) {
    const recordBase = featureListOffset + 2 + i * 6;
    const tag = gsubTable.subarray(recordBase, recordBase + 4).toString("ascii");
    if (tag !== featureTag) continue;
    const featureOffset = featureListOffset + gsubTable.readUInt16BE(recordBase + 4);
    const lookupIndexCount = gsubTable.readUInt16BE(featureOffset + 2);
    for (let j = 0; j < lookupIndexCount; j++) {
      lookupIndices.add(gsubTable.readUInt16BE(featureOffset + 4 + j * 2));
    }
  }

  const mapping = new Map<number, number>();
  for (const lookupIndex of lookupIndices) {
    const lookupOffset =
      lookupListOffset + gsubTable.readUInt16BE(lookupListOffset + 2 + lookupIndex * 2);
    const lookupType = gsubTable.readUInt16BE(lookupOffset);
    const subtableCount = gsubTable.readUInt16BE(lookupOffset + 4);
    for (let s = 0; s < subtableCount; s++) {
      const subtableOffset = lookupOffset + gsubTable.readUInt16BE(lookupOffset + 6 + s * 2);
      if (lookupType === 1) {
        applySingleSubst(gsubTable, subtableOffset, mapping);
      } else if (lookupType === 7) {
        const extType = gsubTable.readUInt16BE(subtableOffset + 2);
        const extOffset = subtableOffset + gsubTable.readUInt32BE(subtableOffset + 4);
        if (extType === 1) {
          applySingleSubst(gsubTable, extOffset, mapping);
        }
      }
    }
  }

  return mapping;
}

function readAdvanceWidths(
  hmtxTable: Woff2Table,
  numberOfHMetrics: number,
  numGlyphs: number,
): number[] {
  const widths: number[] = [];
  if (hmtxTable.transformVersion === 0) {
    for (let i = 0; i < numberOfHMetrics; i++) {
      widths.push(hmtxTable.data.readUInt16BE(i * 4));
    }
  } else if (hmtxTable.transformVersion === 1) {
    const flagsByteOffset = 1;
    for (let i = 0; i < numberOfHMetrics; i++) {
      widths.push(hmtxTable.data.readUInt16BE(flagsByteOffset + i * 2));
    }
  } else {
    throw new Error(`Unsupported hmtx transformVersion ${hmtxTable.transformVersion}`);
  }

  const lastWidth = widths.at(-1);
  if (lastWidth === undefined) {
    throw new Error("Empty hmtx table");
  }
  while (widths.length < numGlyphs) {
    widths.push(lastWidth);
  }
  return widths;
}

function getObjectStringProperty(
  obj: ts.ObjectLiteralExpression,
  propertyName: string,
): string | undefined {
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = ts.isIdentifier(prop.name)
      ? prop.name.text
      : ts.isStringLiteral(prop.name)
        ? prop.name.text
        : undefined;
    if (key === propertyName && ts.isStringLiteral(prop.initializer)) {
      return prop.initializer.text;
    }
  }
  return undefined;
}

describe("self-hosted Commissioner 1.012 font", () => {
  const woff2Bytes = readFileSync(WOFF2_PATH);
  const tables = parseWoff2Tables(woff2Bytes);

  it("commits the woff2 under 48,000 bytes alongside its OFL license", () => {
    expect(existsSync(WOFF2_PATH)).toBe(true);
    expect(woff2Bytes.byteLength).toBeGreaterThan(0);
    expect(woff2Bytes.byteLength).toBeLessThanOrEqual(MAX_WOFF2_BYTES);

    expect(existsSync(OFL_PATH)).toBe(true);
    const oflText = readFileSync(OFL_PATH, "utf8");
    expect(oflText.trim().length).toBeGreaterThan(0);
    expect(oflText).toContain("SIL OPEN FONT LICENSE Version 1.1");
  });

  it("carries Commissioner Version 1.012, Regular weight class 400, and wght 400..700 only", () => {
    const nameTable = requireTable(tables, "name");
    expect(nameTable.transformVersion).toBe(0);
    const versions = readNameStrings(nameTable.data, 5);
    expect(versions.some((entry) => entry.includes("Version 1.012"))).toBe(true);

    const os2Table = requireTable(tables, "OS/2");
    expect(os2Table.transformVersion).toBe(0);
    expect(os2Table.data.readUInt16BE(4)).toBe(400);

    const fvarTable = requireTable(tables, "fvar");
    expect(fvarTable.transformVersion).toBe(0);
    expect(readFvarAxes(fvarTable.data)).toEqual([
      { tag: "wght", min: 400, default: 400, max: 700 },
    ]);
  });

  it("maps ASCII digits 0..9 via GSUB tnum to identical advance widths", () => {
    const cmap = readCmap(requireTable(tables, "cmap").data);
    const gsub = requireTable(tables, "GSUB");
    expect(gsub.transformVersion).toBe(0);
    const tnumMap = readGsubFeatureSingleSubst(gsub.data, "tnum");

    const hhea = requireTable(tables, "hhea");
    const maxp = requireTable(tables, "maxp");
    const hmtx = requireTable(tables, "hmtx");
    const numberOfHMetrics = hhea.data.readUInt16BE(34);
    const numGlyphs = maxp.data.readUInt16BE(4);
    const advanceWidths = readAdvanceWidths(hmtx, numberOfHMetrics, numGlyphs);

    const proportionalWidths: number[] = [];
    const tabularWidths: number[] = [];

    for (const digit of "0123456789") {
      const proportionalGlyph = cmap.get(digit.charCodeAt(0));
      expect(proportionalGlyph).toBeDefined();
      const tabularGlyph = tnumMap.get(proportionalGlyph!);
      expect(tabularGlyph).toBeDefined();
      expect(tabularGlyph).not.toBe(proportionalGlyph);

      const proportionalWidth = advanceWidths[proportionalGlyph!];
      const tabularWidth = advanceWidths[tabularGlyph!];
      expect(proportionalWidth).toBeDefined();
      expect(tabularWidth).toBeDefined();

      proportionalWidths.push(proportionalWidth!);
      tabularWidths.push(tabularWidth!);
    }

    expect(new Set(tabularWidths)).toEqual(new Set([1356]));
    expect(new Set(proportionalWidths).size).toBeGreaterThan(1);
  });

  it("covers printable ASCII and the Latin and Latin-Ext characters used in card, set and shop text", () => {
    const cmap = readCmap(requireTable(tables, "cmap").data);

    for (let cp = 0x20; cp <= 0x7e; cp++) {
      expect(cmap.get(cp), `Missing ASCII U+${cp.toString(16)}`).toBeGreaterThan(0);
    }

    const requiredNonAscii = [
      "©",
      "®",
      "É",
      "Ó",
      "×",
      "à",
      "á",
      "â",
      "ã",
      "ä",
      "é",
      "í",
      "î",
      "ï",
      "ñ",
      "ó",
      "õ",
      "ö",
      "ú",
      "û",
      "ü",
      "ō",
      "Š",
      "š",
      "Ć",
      "ć",
      "č",
      "ē",
      "ė",
      "Ł",
      "ł",
      "ń",
      "ż",
      "–",
      "—",
      "‘",
      "’",
      "“",
      "”",
      "•",
      "…",
      "\u2007",
      "\u2009",
      "€",
      "™",
      "←",
      "↑",
      "→",
      "↓",
      "−",
      "∕",
      "∞",
    ];
    for (const ch of requiredNonAscii) {
      const cp = ch.codePointAt(0)!;
      expect(cmap.get(cp), `Missing ${ch} (U+${cp.toString(16)})`).toBeGreaterThan(0);
    }
  });

  it("loads Commissioner via next/font/local in src/app/layout.tsx with weight 400 700 and Arial fallback", () => {
    const source = readFileSync(LAYOUT_PATH, "utf8");
    const sourceFile = ts.createSourceFile(LAYOUT_PATH, source, ts.ScriptTarget.Latest, true);

    let localFontIdentifier: string | undefined;
    const googleImports: string[] = [];
    let localFontConfig: ts.ObjectLiteralExpression | undefined;

    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const spec = statement.moduleSpecifier.text;
        const clause = statement.importClause;
        if (spec === "next/font/local" && clause?.name) {
          localFontIdentifier = clause.name.text;
        }
        if (spec === "next/font/google" && clause?.namedBindings) {
          if (ts.isNamedImports(clause.namedBindings)) {
            for (const element of clause.namedBindings.elements) {
              googleImports.push(element.name.text);
            }
          }
        }
      }
      if (ts.isVariableStatement(statement)) {
        for (const decl of statement.declarationList.declarations) {
          if (
            decl.initializer &&
            ts.isCallExpression(decl.initializer) &&
            ts.isIdentifier(decl.initializer.expression) &&
            decl.initializer.expression.text === localFontIdentifier
          ) {
            const firstArg = decl.initializer.arguments[0];
            if (firstArg && ts.isObjectLiteralExpression(firstArg)) {
              localFontConfig = firstArg;
            }
          }
        }
      }
    }

    expect(localFontIdentifier).toBeDefined();
    expect(googleImports).toContain("Texturina");
    expect(googleImports).not.toContain("Commissioner");
    expect(localFontConfig).toBeDefined();

    expect(getObjectStringProperty(localFontConfig!, "src")).toBe(
      "./fonts/commissioner-1.012-latin-ext.woff2",
    );
    expect(getObjectStringProperty(localFontConfig!, "weight")).toBe("400 700");
    expect(getObjectStringProperty(localFontConfig!, "style")).toBe("normal");
    expect(getObjectStringProperty(localFontConfig!, "display")).toBe("swap");
    expect(getObjectStringProperty(localFontConfig!, "adjustFontFallback")).toBe("Arial");
    expect(getObjectStringProperty(localFontConfig!, "variable")).toBe("--font-sans");
  });
});

function nextFontImports(path: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  return sourceFile.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return [];
    }
    const spec = statement.moduleSpecifier.text;
    if (!spec.startsWith("next/font")) return [];
    const clause = statement.importClause;
    const named =
      clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
        ? clause.namedBindings.elements.map(
            (element) => (element.propertyName ?? element.name).text,
          )
        : [];
    const names = [...(clause?.name ? [`default as ${clause.name.text}`] : []), ...named];
    return [`${path}: ${spec} ${names.join(", ") || "(no binding)"}`];
  });
}

const OPTICAL_SIZING_OFF = /font-optical-sizing\s*:\s*none|fontOpticalSizing\s*:\s*["'`]none["'`]/;

// A shipped page is what a route file under src/app reaches by imports. Prototypes are
// drafts, even where globals.css imports their CSS.
const ROUTE_FILE =
  /^(?:page|layout|template|default|not-found|error|global-error|loading|route)\.(?:tsx|ts|jsx|js)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|@import\s+(?:url\()?)["']([^"']+)["']/g;
const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".css"];
const PROTOTYPES = "src/app/prototypes/";

function resolveImport(from: string, specifier: string): string | undefined {
  let base: string;
  if (specifier.startsWith("@/")) base = join("src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = join(dirname(from), specifier);
  else return undefined;
  return [
    ...["", ...EXTENSIONS].map((extension) => base + extension),
    ...EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ].find((path) => existsSync(path) && statSync(path).isFile());
}

function shippedFiles(): string[] {
  const routes = globSync("src/app/**/*").filter(
    (path) => ROUTE_FILE.test(basename(path)) && !path.startsWith(PROTOTYPES),
  );
  const seen = new Set(routes);
  const queue = [...routes];
  for (let file = queue.pop(); file; file = queue.pop()) {
    for (const [, specifier] of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const found = resolveImport(file, specifier!);
      if (found && !found.startsWith(PROTOTYPES) && !seen.has(found)) {
        seen.add(found);
        queue.push(found);
      }
    }
  }
  return [...seen];
}

// A custom property set in CSS, and its value.
const DEFINITION = /(--[\w-]+)\s*:([^;}]*)/g;

// The custom properties that hold a font: its own, and each one CSS sets from one that
// does, as --title-font: var(--font-heading).
function fontProperties(css: string[], name: string): Set<string> {
  const held = new Set([`--font-${name}`]);
  const definitions = css.flatMap((text) => [...text.matchAll(DEFINITION)]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [, property, value] of definitions) {
      if (held.has(property!) || ![...held].some((one) => value!.includes(`var(${one})`))) continue;
      held.add(property!);
      grew = true;
    }
  }
  return held;
}

// A font-<name> class for a --font-<name> property, or var() of one. In CSS, setting a
// property, as @theme's --font-heading: var(--font-heading), doesn't use it.
function usesFont(text: string, isCss: boolean, held: Set<string>): boolean {
  const body = isCss ? text.replaceAll(DEFINITION, "") : text;
  return [...held].some(
    (property) =>
      body.includes(`var(${property})`) ||
      (property.startsWith("--font-") &&
        new RegExp(`(?<![\\w-])${property.slice(2)}(?![\\w-])`).test(body)),
  );
}

describe("the site's fonts", () => {
  it("loads Texturina from next/font/google and Commissioner from next/font/local, and no third family", () => {
    const imports = globSync("src/**/*.{ts,tsx}").flatMap((path) =>
      nextFontImports(path, readFileSync(path, "utf8")),
    );
    expect(imports.toSorted()).toEqual([
      `${LAYOUT_PATH}: next/font/google Texturina`,
      `${LAYOUT_PATH}: next/font/local default as localFont`,
    ]);
    const layout = readFileSync(LAYOUT_PATH, "utf8");
    expect(layout.match(/\blocalFont\(/g)).toHaveLength(1);
    expect(layout.match(/\bTexturina\(/g)).toHaveLength(1);
    expect(
      nextFontImports("x.tsx", 'import { Inter as Body, Texturina } from "next/font/google";'),
    ).toEqual(["x.tsx: next/font/google Inter, Texturina"]);
  });

  // Next preloads each font the root layout loads on every page, so one no page uses costs
  // every visit (#840: the home title stayed in Commissioner while Texturina loaded).
  it("uses each font the root layout loads on a shipped page", () => {
    const layout = readFileSync(LAYOUT_PATH, "utf8");
    const fonts = [...layout.matchAll(/variable:\s*["']--font-([\w-]+)["']/g)].map(
      ([, name]) => name!,
    );
    expect(fonts).not.toEqual([]);
    // A loader with no variable would drop out of this check unseen.
    expect(fonts, "each font loader in the layout sets a variable").toHaveLength(
      layout.match(/\b(?:localFont|Texturina)\(/g)?.length ?? 0,
    );
    const shipped = shippedFiles().map((path) => ({
      text: readFileSync(path, "utf8"),
      isCss: path.endsWith(".css"),
    }));
    const css = shipped.filter((file) => file.isCss).map((file) => file.text);
    expect(
      fonts
        .filter((name) => {
          const held = fontProperties(css, name);
          return !shipped.some((file) => usesFont(file.text, file.isCss, held));
        })
        .map((name) => `--font-${name}`),
      `${LAYOUT_PATH} loads these, but no shipped page uses them`,
    ).toEqual([]);
  });

  it("counts a font used through a custom property that holds it", () => {
    const css = [
      "@theme inline { --font-heading: var(--font-heading); --font-title: var(--font-heading); }",
      ":root { --card-font: var(--font-title); }",
    ];
    const held = fontProperties(css, "heading");
    expect([...held].toSorted()).toEqual(["--card-font", "--font-heading", "--font-title"]);
    expect(usesFont(css.join("\n"), true, held)).toBe(false);
    expect(usesFont("h2 { font-family: var(--card-font); }", true, held)).toBe(true);
    expect(usesFont('<h1 className="font-title">', false, held)).toBe(true);
    expect(usesFont('<h1 className="font-heading-sm">', false, held)).toBe(false);
  });

  it("never switches optical sizing off", () => {
    const off = globSync("src/**/*")
      .filter((path) => /\.(?:css|ts|tsx|js|mjs)$/.test(path))
      .filter((path) => OPTICAL_SIZING_OFF.test(readFileSync(path, "utf8")));
    expect(off).toEqual([]);
    expect(OPTICAL_SIZING_OFF.test("h1 { font-optical-sizing: none; }")).toBe(true);
    expect(OPTICAL_SIZING_OFF.test('style={{ fontOpticalSizing: "none" }}')).toBe(true);
    expect(OPTICAL_SIZING_OFF.test("h1 { font-optical-sizing: auto; }")).toBe(false);
  });
});
