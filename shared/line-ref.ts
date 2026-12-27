/**
 * Match registry and feed references despite spacing, case and trailing qualifiers
 * such as the train number in `RB45 (14253)`. Keep digits that are part of the ref.
 */
export function normaliseLineRef(ref: string): string {
  return ref
    .replace(/\s*\([^()]*\)\s*$/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}
