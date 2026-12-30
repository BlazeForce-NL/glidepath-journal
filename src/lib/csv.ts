/**
 * Minimal RFC 4180 style CSV parser: quoted fields, escaped quotes (""),
 * commas and newlines inside quotes, CRLF or LF line endings.
 * Returns rows with their 1-based starting line number for error reports.
 */
export interface CsvRow {
  line: number;
  fields: string[];
}

export function parseCsv(text: string, separator: "," | "|" | ";" = ","): CsvRow[] {
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowStart = 1;
  let i = 0;

  if (text.charCodeAt(0) === 0xfeff) i = 1; // strip BOM

  const endRow = (): void => {
    fields.push(field);
    if (!(fields.length === 1 && fields[0] === "")) rows.push({ line: rowStart, fields });
    fields = [];
    field = "";
  };

  for (; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === "\n") line++;
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
    } else if (c === separator) {
      fields.push(field);
      field = "";
    } else if (c === "\r") {
      // handled by the following \n; a lone \r is treated as a line break
      if (text[i + 1] !== "\n") {
        endRow();
        line++;
        rowStart = line;
      }
    } else if (c === "\n") {
      endRow();
      line++;
      rowStart = line;
    } else {
      field += c;
    }
  }
  if (field !== "" || fields.length > 0) endRow();
  return rows;
}
