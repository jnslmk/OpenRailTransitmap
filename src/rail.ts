/**
 * The edge between the browse rail and the map, as a thing to drag: it sets the
 * rail's width, and dragging it most of the way shut collapses the chrome so
 * the map fills the window. The edge stays on screen when collapsed, so the
 * same gesture brings the rail back.
 */

import { t } from './strings.ts';

/** Mirrored by the `--rail-w` clamps in styles.css. */
const RAIL_MIN = 260;
const RAIL_MAX = 560;
const MAP_MIN = 360;
/** A drag that ends left of here asks for the map, not for a narrower rail. */
const COLLAPSE_BELOW = RAIL_MIN / 2;
const KEY_STEP = 16;
/** Pointer travel below this is a click with a shaky hand, not a resize. */
const DRAG_SLOP = 3;
const STORAGE_KEY = 'ortm.railWidth';

/** The Explore controls occupy the part of the map beside a floating inspector.
 * Use that same area for explicit camera moves. A phone sheet already sits
 * outside the map, and hidden controls reserve no space. */
export function inspectorPadding(map: HTMLElement, gap = 0) {
  const view = map.getBoundingClientRect();
  const tools = document.querySelector('.map-tools')?.getBoundingClientRect();
  const left = tools?.width ? Math.max(0, tools.left - view.left) : 0;
  const right = tools?.width ? Math.max(0, view.right - tools.right) : 0;
  return { left: left + gap, right: right + gap, top: gap, bottom: gap };
}

/** The widest the rail may be beside `inspector` pixels of right-hand column. */
export function railMax(viewport: number, inspector = 0): number {
  return Math.max(RAIL_MIN, Math.min(RAIL_MAX, viewport - inspector - MAP_MIN));
}

/** The width a drag to `x` asks for, or null for collapsed. */
export function railWidthAt(x: number, max: number): number | null {
  if (x < COLLAPSE_BELOW) return null;
  return Math.round(Math.min(max, Math.max(RAIL_MIN, x)));
}

/**
 * The choice to keep after resizing to `width`. Pushing against a narrow
 * window's ceiling is no reason to forget a wider width chosen on a larger one.
 */
export function keptWidth(width: number, max: number, was: number | null): number {
  return was !== null && width === max && was > max ? was : width;
}

function readWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(STORAGE_KEY));
    return width >= RAIL_MIN && width <= RAIL_MAX ? width : null;
  } catch {
    return null;
  }
}

function saveWidth(width: number) {
  try {
    localStorage.setItem(STORAGE_KEY, String(width));
  } catch {
    // Blocked storage only costs the width its memory.
  }
}

export interface RailOptions {
  isHidden: () => boolean;
  setHidden: (hidden: boolean) => void;
  /** The reader chose a size themselves. */
  onResize: () => void;
}

export interface Rail {
  /** Refresh the separator's label and values after the chrome changes. */
  sync(): void;
}

export function mountRail(
  handle: HTMLElement,
  { isHidden, setHidden, onResize }: RailOptions,
): Rail {
  const app = handle.parentElement!;
  const panels = [...app.querySelectorAll<HTMLElement>('#sidebar, #detail')];
  const root = document.documentElement.style;

  // The floating card grows with its contents. Keep the handle on its edge.
  const panelSize = new ResizeObserver(() => {
    const height = Math.max(...panels.map((panel) => panel.offsetHeight));
    handle.style.setProperty('--rail-panel-height', `${height}px`);
  });
  for (const panel of panels) panelSize.observe(panel);

  /** The width the reader chose, which a narrow window may not have room for. */
  let preferred = readWidth();

  function apply(width: number | null) {
    preferred = width;
    if (width === null) root.removeProperty('--sidebar-w');
    else root.setProperty('--sidebar-w', `${width}px`);
  }

  /** The painted width: whichever of the two panels holds the left column. */
  function currentWidth(): number {
    const panel = panels.find((p) => {
      const box = p.getBoundingClientRect();
      return box.width > 0 && getComputedStyle(p).gridColumnStart === '1';
    });
    return panel ? Math.round(panel.getBoundingClientRect().width) : 0;
  }

  function maxWidth(): number {
    const detail = document.getElementById('detail');
    const beside =
      detail && getComputedStyle(detail).gridColumnStart === '2' ? detail.offsetWidth : 0;
    return railMax(app.clientWidth, beside);
  }

  function sync() {
    const hidden = isHidden();
    const width = hidden ? 0 : currentWidth();
    handle.setAttribute('aria-label', t().resizePanel);
    handle.title = hidden ? t().resizeHintHidden : t().resizeHint;
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', String(maxWidth()));
    handle.setAttribute('aria-valuenow', String(width));
  }

  let drag: { pointer: number; startX: number; offset: number; width: number | null } | null = null;
  let moved = false;

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // Stops the drag from selecting the panel's text on its way across.
    e.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(e.pointerId);
    const edge = app.getBoundingClientRect().left + (isHidden() ? 0 : currentWidth());
    drag = { pointer: e.pointerId, startX: e.clientX, offset: e.clientX - edge, width: preferred };
    moved = false;
    document.body.classList.add('rail-dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (!moved && Math.abs(e.clientX - drag.startX) < DRAG_SLOP) return;
    moved = true;
    const x = e.clientX - drag.offset - app.getBoundingClientRect().left;
    const max = maxWidth();
    const width = railWidthAt(x, max);
    // Collapsing passes through the minimum on the way; reopening should give
    // back the width the drag started from, not that floor.
    apply(width === null ? drag.width : keptWidth(width, max, drag.width));
    setHidden(width === null);
    onResize();
    sync();
  });
  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    drag = null;
    document.body.classList.remove('rail-dragging');
    if (moved && preferred !== null) saveWidth(preferred);
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('lostpointercapture', endDrag);

  handle.addEventListener('dblclick', () => setHidden(!isHidden()));
  if (preferred !== null) apply(preferred);

  handle.addEventListener('keydown', (e) => {
    // Alt+Left and friends belong to the browser.
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const hidden = isHidden();
    const width = currentWidth();
    const max = maxWidth();
    if (e.key === 'Enter' || e.key === ' ') setHidden(!hidden);
    else if (e.key === 'Home') setHidden(true);
    else if (e.key === 'ArrowLeft') {
      if (hidden) return;
      if (width <= RAIL_MIN) setHidden(true);
      else apply(Math.max(RAIL_MIN, width - KEY_STEP));
    } else if (e.key === 'ArrowRight') {
      if (hidden) setHidden(false);
      else apply(keptWidth(Math.min(max, width + KEY_STEP), max, preferred));
    } else if (e.key === 'End') {
      apply(keptWidth(max, max, preferred));
      setHidden(false);
    } else return;
    e.preventDefault();
    if (preferred !== null) saveWidth(preferred);
    onResize();
    sync();
  });

  // Selections, layout changes and window resizes all move the edge.
  const observer = new ResizeObserver(sync);
  [app, ...panels].forEach((element) => observer.observe(element));
  sync();
  return { sync };
}
