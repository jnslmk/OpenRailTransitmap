/** Match the common timetable abbreviation and its full station name alike. */
export function stationSearchKey(name: string): string {
  return name
    .normalize('NFC')
    .toLowerCase()
    .replace(/\bhbf\b\.?/g, 'hauptbahnhof')
    .replace(/\s+/g, ' ')
    .trim();
}
