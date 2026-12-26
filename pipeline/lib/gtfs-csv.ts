/**
 * Split one CSV record. GTFS quotes any field containing a comma - route long
 * names routinely do, `"Berlin, ZOB - Munich"` - and doubles an embedded quote,
 * so a naive `split(',')` corrupts exactly the fields the map displays.
 */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') {
        field += c;
        continue;
      }
      if (line[i + 1] === '"') {
        field += '"';
        i++;
        continue;
      }
      quoted = false;
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      out.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  out.push(field);
  return out;
}
