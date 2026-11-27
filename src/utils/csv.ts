const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

/**
 * Escape a single CSV value and protect against spreadsheet formula injection.
 */
export function escapeCsvCell(value: unknown, forceText = false): string {
  if (value === null || value === undefined) {
    return '""';
  }

  let str = String(value);
  if (FORMULA_PREFIX_REGEX.test(str)) {
    str = `'${str}`;
  }

  if (forceText && str.length > 0 && !str.startsWith("'")) {
    // Prefix with tab inside quotes or Excel ="..."? Using ="..." triggers formula risk if unescaped;
    // leading space or Excel text format: PRD specifies "nomor telepon ditulis sebagai teks"
    // Writing as `="62812..."` is standard Excel text preservation when sanitized, or `'62812...`.
    // Using `="${digits}"` only when purely digits guarantees safe text rendering in Excel without scientific notation.
    if (/^\+?\d+$/.test(str)) {
      return `"=""${str}"""`;
    }
  }

  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * Build UTF-8 BOM CSV string from headers and rows.
 */
export function buildCsvDocument(
  headers: string[],
  rows: Array<Array<{ value: unknown; forceText?: boolean }>>
): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) =>
    row.map((cell) => escapeCsvCell(cell.value, cell.forceText)).join(',')
  );
  return `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;
}

export function sanitizeCsvFilenamePart(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'data';
}
