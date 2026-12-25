/**
 * Pure sizing math for the mobile bottom sheet.
 *
 * Unlike a snap-stop drawer, dragging tracks the pointer continuously to any
 * height between the collapse floor and the top map reserve, collapsing cleanly
 * only when dragged most of the way shut.
 */

/** Minimum map height kept above the sheet handle so search and credits stay usable. */
export const SHEET_TOP_RESERVE = 112;

/** A drag that ends shorter than this collapses to the grabber instead of a sliver. */
export const SHEET_COLLAPSE_BELOW = 56;

/** Pointer travel below this is a tap, not a drag. */
export const SHEET_DRAG_SLOP = 4;

/** Keyboard ArrowUp / ArrowDown resize increment in CSS pixels. */
export const SHEET_KEY_STEP = 48;

/** Default open sheet ratio of the visual viewport height. */
export const SHEET_DEFAULT_RATIO = 0.46;

/** Share of viewport height above which the sheet counts as tall (reading size). */
export const SHEET_TALL_RATIO = 0.6;

/** Maximum height the sheet body may take without crowding top map controls. */
export function sheetMax(viewportHeight: number, controlsHeight = 36): number {
  return Math.max(
    SHEET_COLLAPSE_BELOW,
    Math.round(viewportHeight - controlsHeight - SHEET_TOP_RESERVE),
  );
}

/** Live height during a drag: clamped smoothly between 0 and `max`. */
export function sheetHeightAt(rawHeight: number, max: number): number {
  return Math.round(Math.max(0, Math.min(max, rawHeight)));
}

/**
 * Settled height once the pointer is lifted, or `null` when dragged below the
 * collapse floor. Every height above the floor stays exactly where it landed.
 */
export function sheetSettledHeight(height: number, max: number): number | null {
  if (height < SHEET_COLLAPSE_BELOW) return null;
  return Math.round(Math.min(max, height));
}

/** Default open height for a given viewport, clamped to `max`. */
export function sheetDefaultHeight(viewportHeight: number, max: number): number {
  return Math.min(
    max,
    Math.max(SHEET_COLLAPSE_BELOW, Math.round(viewportHeight * SHEET_DEFAULT_RATIO)),
  );
}

/** Whether a given sheet height leaves too little map room for locating a route. */
export function isSheetTallHeight(height: number, viewportHeight: number): boolean {
  return viewportHeight > 0 && height >= viewportHeight * SHEET_TALL_RATIO;
}
