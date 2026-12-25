/** Sidebar, legend, filters, search and the line detail panel. */

import { isBusMode, MODES, MODE_SPECS, textOn, type Mode } from '../shared/lnvg.ts';
import { matchingLines, refKey } from './search.ts';
import { withOperatorAliases } from './logos.ts';
import { t } from './strings.ts';
import { icon } from './icons.ts';
import type { LineRecord, Registry } from './main.ts';
import {
  stationScoreName,
  worstFirst,
  routeOrder,
  bands,
  formatMinutes,
  formatOnTimePercent,
  punctualityColour,
  lineDepartureSample,
  isScoreMissing,
  lineScore,
  type DepartureSample,
  type LineScore,
  type PunctualityFile,
  type StationScore,
} from './punctuality.ts';
import type { ChromeMode, Evidence, Tab, ViewState } from './state.ts';
import {
  SHEET_COLLAPSE_BELOW,
  SHEET_DRAG_SLOP,
  SHEET_KEY_STEP,
  isSheetTallHeight,
  sheetDefaultHeight,
  sheetHeightAt,
  sheetMax,
  sheetSettledHeight,
} from './sheet.ts';
import { stopTimetable } from './timetable-view.ts';
import { renderPlanner, type PlannerHost } from './planner.ts';
import { geocode, type Place } from './routing.ts';
import {
  workIntervals,
  endMoved,
  formatDate,
  planStatus,
  progressOn,
  projectSearchUrl,
  type ClosureRecord,
} from './closures.ts';
import { addDays, berlinDate, isDay } from './timetable.ts';
import { servicePlan, type ServicePlan } from './service-plans.ts';
import { impactText, impactDetail, type Departure } from './construction.ts';
import { MAX_MOVES, spanDays } from '../shared/closures.ts';
import type { BypassStation, Disruption } from '../shared/disruptions.ts';
import type { StationFacilities } from '../shared/station-facilities.ts';
import {
  disruptionCause,
  formatWallClock,
  readingAge,
  type AffectedLine,
  type DisruptionReading,
} from './disruptions.ts';
import {
  allOperators,
  drawsEveryOperator,
  drawsNoOperator,
  noOperators,
  operatorShown,
  withOperator,
  type OperatorFilter,
} from './operators.ts';

export { compareLines };

export interface ChromeOptions {
  registry: Registry;
  byId: ReadonlyMap<string, LineRecord>;
  state: ViewState;
  onToggleMode: (mode: Mode, on: boolean) => void;
  onOperators: (filter: OperatorFilter) => void;
  onToggleClosures: (on: boolean) => void;
  /** One zoom step in or out, for the buttons a phone keeps under the legend. */
  onZoom: (step: 1 | -1) => void;
  /** Ask for a different sheet size: peek, working, reading or map-only. */
  onSheetMode: (mode: ChromeMode) => void;
  /** The reader dragged the phone sheet to a custom height without changing mode. */
  onSheetResize?: () => void;
  /** Back from map-only to the size the sheet had before. */
  onRestore: () => void;
  onSelect: (lineId: string, stationName?: string) => void;
  onLocateLine: (line: LineRecord) => Promise<boolean>;
  onFocusStation: (line: LineRecord, stationName: string) => Promise<boolean>;
  loadLineStations: (line: LineRecord) => Promise<{ name: string; at: [number, number] }[]>;
  onRetryScores: () => void;
  onOpenClosure: (record: ClosureRecord) => void;
  onToggleDisruptions: (on: boolean) => void;
  onOpenDisruption: (id: string) => void;
  /** Fly to a station and open its inspector. */
  onOpenStation: (station: StationRecord) => void;
  /** Fly to a geocoded place and offer From here / To here. */
  onOpenPlace: (place: Place) => void;
  /** Open Plan with this place as the destination. */
  onDirectionsTo: (place: Place) => void;
  loadSearchStations: () => Promise<void>;
  searchStations: (q: string) => StationRecord[] | null;
  nationwideStations: () => boolean;
  onTab: (tab: Tab) => void;
  plannerHost: PlannerHost;
}

/**
 * A station as both the map's hit test and the search can describe it: what it
 * is called, how to write a link to it, where it is, and the lines that call.
 * Built in main.ts from the tiles, rendered here, so the inspector never has to
 * look a line up in the registry itself.
 */
export interface StationRecord {
  id: string;
  name: string;
  uicRef: string;
  stopId: string;
  at: [number, number];
  lines: LineRecord[];
  /** A search result made before the station ids arrived; it cannot be opened as it is. */
  partial?: boolean;
}

/**
 * Ordering for the line index.
 *
 * A plain localeCompare on `ref` puts oddities like `661A` and `8358` above
 * `ICE 1`, because digits sort before letters. Riders look for the service
 * prefix first, so known prefixes lead in service order and everything else
 * falls to the end, with the number compared numerically within each group.
 */
const REF_PREFIXES = [
  'ICE',
  'IC',
  'EC',
  'ECE',
  'FLX',
  'NJ',
  'EN',
  'RJ',
  'TGV',
  'RE',
  'RB',
  'S',
  'U',
  'STR',
];

function refSortKey(ref: string): [number, string, number, string] {
  const m = /^([A-Za-zÄÖÜäöü]*)\s*(\d*)(.*)$/.exec(ref.trim()) ?? [];
  const prefix = (m[1] ?? '').toUpperCase();
  const num = m[2] ? parseInt(m[2], 10) : Number.MAX_SAFE_INTEGER;
  const known = REF_PREFIXES.indexOf(prefix);
  // Unknown prefixes (and bare numbers) sort after every known service.
  return [known >= 0 ? known : REF_PREFIXES.length, prefix, num, m[3] ?? ''];
}

function compareLines(a: LineRecord, b: LineRecord): number {
  const byMode = MODE_SPECS[b.mode].order - MODE_SPECS[a.mode].order;
  if (byMode !== 0) return byMode;

  const ka = refSortKey(a.ref),
    kb = refSortKey(b.ref);
  return (
    ka[0] - kb[0] ||
    ka[1].localeCompare(kb[1], 'de') ||
    ka[2] - kb[2] ||
    ka[3].localeCompare(kb[3], 'de')
  );
}

/**
 * Build an element.
 *
 * The third argument is text, never markup. Almost every label in this file
 * comes from a tile or a feed - a station name, an operator name, a line ref,
 * a UIC - and a shared boundary that escapes by default is the only kind that
 * stays escaped as callers change. The two places that genuinely need markup
 * (the legend keys and the footer credits) set `innerHTML` themselves, on
 * strings this file owns.
 */
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

let opts: ChromeOptions;

/**
 * What the inspector is currently showing, so the sheet's handle can name it
 * rather than calling every selection "search, filters and lines".
 */
let inspectorTitle: string | null = null;
/** Where focus goes when the inspector closes: whatever opened it. */
let returnFocus: HTMLElement | null = null;
/** Scroll in workspace regions survives a hidden drawer or sheet. */
let workspaceScroll = 0;
let workspaceVisible = false;
let lastFocus: HTMLElement | null = null;
/**
 * What the inspector is showing, as `kind:id`, so a repaint of the same thing
 * is a no-op. `applySelection` runs on every tab switch, filter change and
 * drawn itinerary; rebuilding the panel each time would put the reader's scroll
 * and their place in a long evidence list back to the top for no reason.
 */
let shownKey: string | null = null;
/**
 * The one close owner. Every panel's Back and × call through this, so a caller
 * that repaints the same selection only has to re-point the handler rather than
 * rebuild the buttons.
 */
let inspectorClose: (() => void) | null = null;

export function renderChrome(o: ChromeOptions) {
  opts = o;
  mountSheetControls();
  buildSidebar();
  renderChrome.rerender();
  document.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement) lastFocus = event.target;
  });
  window.matchMedia('(max-width: 820px)').addEventListener('change', syncWorkspaceLayout);
  window
    .matchMedia('(max-height: 500px) and (max-width: 960px)')
    .addEventListener('change', syncWorkspaceLayout);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (
      !document.querySelector('#detail.open') ||
      [
        ...document.querySelectorAll(
          '#search-results:not([hidden]), .bundle-picker:not([hidden]), .map-pin-card, .map-pick-banner, dialog[open], [role="dialog"]:not([hidden]), .map-credits-more[open]',
        ),
      ].some((element) => element.getClientRects().length > 0)
    )
      return;
    inspectorClose?.();
    event.preventDefault();
  });
  window.matchMedia('(max-width: 1199px)').addEventListener('change', syncWorkspaceLayout);
  syncWorkspaceLayout();
}

/**
 * Refresh only what a context switch changes: which half of the workspace is
 * showing, the filter summary and the sheet's own label.
 *
 * The bodies themselves are mounted once and never rebuilt. That is what lets
 * an open filter disclosure, a search query, a half-typed journey and a scroll
 * position all survive selecting a line, and what makes closing a selection
 * unable to move the reader's place in the workspace.
 */
renderChrome.rerender = () => syncChrome();

function syncChrome() {
  syncTab();
  syncFilterSummary();
  syncSheetSummary();
}

// ---------------------------------------------------------------------------
// Sheet controls
//
// On a phone the workspace and the inspector share one content slot under the
// map, and this handle is the only part of it that stays put: dragging tracks
// the pointer continuously to any height without snapping to fixed stops, and
// dragging below the floor collapses the sheet away. Mounted once, outside the
// sidebar, so resizing never redraws what it holds.
// ---------------------------------------------------------------------------

let handleEl: HTMLButtonElement | null = null;
/** The sheet height the reader dragged to, remembered while open/reopened. */
let preferredSheetHeight: number | null = null;

function sheetViewportHeight(): number {
  return window.visualViewport?.height ?? window.innerHeight;
}

function sheetMaxHeight(): number {
  const controls = document.querySelector<HTMLElement>('.sheet-controls');
  return sheetMax(sheetViewportHeight(), controls?.getBoundingClientRect().height || 44);
}

function currentSheetHeight(): number {
  const detail = document.getElementById('detail');
  const sidebar = document.getElementById('sidebar');
  const panel = detail?.classList.contains('open') ? detail : sidebar;
  if (!panel) return 0;
  return Math.round(panel.getBoundingClientRect().height);
}

function applySheetHeight(height: number | null) {
  const style = document.body.style;
  if (height === null) {
    style.removeProperty('--sheet-h');
  } else {
    style.setProperty('--sheet-h', `${height}px`);
  }
}

/** Whether a mobile bottom sheet surface (Plan or selection) is currently active. */
function hasActiveSheet(): boolean {
  return opts?.state.tab === 'plan' || Boolean(document.querySelector('#detail.open'));
}

/** Whether the phone sheet currently covers enough of the map to crowd route framing. */
export function isPhoneSheetTall(): boolean {
  if (!window.matchMedia('(max-width: 820px) and (min-height: 501px)').matches) return false;
  if (!hasActiveSheet()) return false;
  if (opts.state.chrome === 'expanded') return true;
  if (opts.state.chrome === 'peek' || opts.state.chrome === 'hidden') return false;
  return isSheetTallHeight(currentSheetHeight(), sheetViewportHeight());
}

/** Drop a custom dragged height so the sheet returns to its working default. */
export function resetSheetHeight() {
  preferredSheetHeight = null;
  applySheetHeight(null);
}

function mountSheetControls() {
  const host = document.querySelector<HTMLElement>('.sheet-controls');
  if (!host || host.dataset.mounted) return;
  host.dataset.mounted = '1';
  host.append(sheetHandle());
  syncSheetHandle(opts.state.chrome);
}

function sheetHandle(): HTMLElement {
  const btn = el('button', 'sheet-handle');
  btn.type = 'button';

  let drag: {
    pointer: number;
    startY: number;
    startHeight: number;
    startChrome: ChromeMode;
    lastHeight: number;
    moved: boolean;
  } | null = null;
  let suppressClick = false;

  const commitHeight = (height: number) => {
    const max = sheetMaxHeight();
    const settled = sheetSettledHeight(height, max);
    if (settled === null) {
      applySheetHeight(null);
      opts.onSheetMode('peek');
      return;
    }
    preferredSheetHeight = settled;
    applySheetHeight(settled);
    if (opts.state.chrome !== 'full') opts.onSheetMode('full');
    else {
      opts.onSheetResize?.();
      syncSheetSummary();
    }
  };

  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    e.preventDefault();
    btn.setPointerCapture(e.pointerId);
    const startHeight =
      opts.state.chrome === 'peek' || opts.state.chrome === 'hidden' ? 0 : currentSheetHeight();
    drag = {
      pointer: e.pointerId,
      startY: e.clientY,
      startHeight,
      startChrome: opts.state.chrome,
      lastHeight: startHeight,
      moved: false,
    };
    suppressClick = false;
  });

  btn.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dy) < SHEET_DRAG_SLOP) return;
    if (!drag.moved) {
      drag.moved = true;
      document.body.classList.add('sheet-dragging');
    }
    const max = sheetMaxHeight();
    const next = sheetHeightAt(drag.startHeight - dy, max);
    drag.lastHeight = next;
    if (next > 0) {
      document.body.classList.remove('sheet-collapsed', 'chrome-hidden', 'sheet-expanded');
    }
    applySheetHeight(next);
  });

  const endDrag = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    const finished = drag;
    drag = null;
    document.body.classList.remove('sheet-dragging');
    if (!finished.moved) return;
    suppressClick = true;

    const dy = e.clientY - finished.startY;
    if (finished.startChrome === 'peek' && dy >= 24) {
      applySheetHeight(null);
      opts.onSheetMode('hidden');
      return;
    }
    if (finished.startChrome === 'hidden' && finished.lastHeight < SHEET_COLLAPSE_BELOW) {
      applySheetHeight(null);
      document.body.classList.add('chrome-hidden');
      opts.onSheetResize?.();
      syncSheetSummary();
      return;
    }
    const settled = sheetSettledHeight(finished.lastHeight, sheetMaxHeight());
    if (settled === null) {
      // Preserve the open height from before the collapse so reopening restores it.
      if (finished.startHeight >= SHEET_COLLAPSE_BELOW) {
        preferredSheetHeight = finished.startHeight;
      }
      applySheetHeight(null);
      if (opts.state.chrome === 'peek') {
        document.body.classList.add('sheet-collapsed');
        opts.onSheetResize?.();
        syncSheetSummary();
      } else {
        opts.onSheetMode('peek');
      }
    } else {
      preferredSheetHeight = settled;
      applySheetHeight(settled);
      if (opts.state.chrome !== 'full') opts.onSheetMode('full');
      else {
        opts.onSheetResize?.();
        syncSheetSummary();
      }
    }
  };
  btn.addEventListener('pointerup', endDrag);
  btn.addEventListener('pointercancel', endDrag);
  btn.addEventListener('lostpointercapture', endDrag);

  btn.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const max = sheetMaxHeight();
    if (e.key === 'ArrowUp') {
      if (opts.state.chrome === 'hidden') opts.onSheetMode('peek');
      else if (opts.state.chrome === 'peek') {
        commitHeight(preferredSheetHeight ?? sheetDefaultHeight(sheetViewportHeight(), max));
      } else {
        commitHeight(Math.min(max, currentSheetHeight() + SHEET_KEY_STEP));
      }
    } else if (e.key === 'ArrowDown') {
      if (opts.state.chrome === 'hidden') return;
      if (opts.state.chrome === 'peek') opts.onSheetMode('hidden');
      else commitHeight(currentSheetHeight() - SHEET_KEY_STEP);
    } else if (e.key === 'Home') {
      if (opts.state.chrome === 'hidden') return;
      opts.onSheetMode(opts.state.chrome === 'peek' ? 'hidden' : 'peek');
    } else if (e.key === 'End') {
      commitHeight(max);
    } else return;
    e.preventDefault();
  });

  btn.onclick = (e) => {
    // A keyboard click has no pointer travel to discount.
    if (suppressClick && e.detail !== 0) {
      suppressClick = false;
      return;
    }
    suppressClick = false;
    if (opts.state.chrome === 'hidden') opts.onRestore();
    else opts.onSheetMode(opts.state.chrome === 'peek' ? 'full' : 'peek');
  };

  const grabber = el('span', 'grabber');
  grabber.setAttribute('aria-hidden', 'true');
  btn.append(grabber, el('span', 'sheet-label'));
  handleEl = btn;
  return btn;
}

/**
 * Update the sheet controls in place; redrawing the sheet for a resize is
 * wasteful, and on the narrow layout it is the one thing that must never
 * flicker.
 */
export function syncSheetHandle(mode: ChromeMode) {
  if (!opts) return;
  if (mode === 'full' && preferredSheetHeight !== null) {
    const clamped = Math.min(
      sheetMaxHeight(),
      Math.max(SHEET_COLLAPSE_BELOW, preferredSheetHeight),
    );
    applySheetHeight(clamped);
  } else {
    applySheetHeight(null);
  }
  syncSheetSummary();
  syncWorkspaceLayout();
}

/**
 * Accessible name for the handle, plus the compact selection title shown only
 * when a selected line or station is peeked down to the grabber.
 */
function syncSheetSummary() {
  if (!handleEl) return;
  const s = t();
  const { from, to } = opts.plannerHost.state;
  const trip = from && to ? `${from.name} → ${to.name}` : s.sheetPlan;
  const summary = inspectorTitle ?? (opts.state.tab === 'plan' ? trip : s.panelPeek);
  const folded = opts.state.chrome === 'peek' || opts.state.chrome === 'hidden';
  const action = folded ? s.expandPanel : s.minimizePanel;
  const text = handleEl.querySelector('.sheet-label');
  if (text) {
    text.replaceChildren();
    const line = opts.state.selected ? opts.byId.get(opts.state.selected) : undefined;
    if (opts.state.chrome === 'peek' && inspectorTitle) {
      if (line) {
        const badge = el('span', 'badge sheet-badge', line.ref);
        badge.style.background = line.colour;
        badge.style.color = textOn(line.colour);
        text.append(badge, document.createTextNode(` ${summary}`));
      } else {
        text.textContent = summary;
      }
    }
  }
  handleEl.title = action;
  handleEl.setAttribute('aria-label', `${summary} \u2014 ${action}`);
  handleEl.setAttribute('aria-expanded', String(!folded));
}

// ---------------------------------------------------------------------------
// Legend
//
// The legend describes what is on the screen, not what exists in the country:
// only modes with lines in the current view get a row, and the count is how
// many of them are in view. A mode that is switched off keeps its row whatever
// the view holds - it is the only way back.
//
// Every mode has a row in the DOM from the start and the view only toggles
// `hidden` on it. Rebuilding the rows on each recount threw away the row that
// was clicked, which lost keyboard focus mid-toggle and made a row that was
// about to be hidden disappear from under the pointer.
// ---------------------------------------------------------------------------

interface ModeRow {
  row: HTMLElement;
  box: HTMLInputElement;
  count: HTMLElement;
}

let modeBox: HTMLElement | null = null;
let modeRows = new Map<Mode, ModeRow>();
let emptyNote: HTMLElement | null = null;
/** Lines in view per mode, or null until the map has first settled. */
let inView: Map<Mode, number> | null = null;
/**
 * Modes whose row stays open no matter what the view holds, because the reader
 * has just toggled them. Switching a mode *on* used to move it from "always
 * shown" to "shown only if in view", so enabling a mode that runs nowhere near
 * the current view took its own row away and with it the way to undo the
 * click. A pinned row shows the honest count - `0` - and survives until the
 * view itself changes, which is when a view-scoped legend is meant to change.
 */
const pinnedModes = new Set<Mode>();

export function setVisibleModes(counts: Map<Mode, number>) {
  inView = counts;
  syncModes();
}

/**
 * Line ids drawn in the current view, or null until the map has first settled.
 * The index is scoped to the view for the same reason the mode rows are: it
 * answers "what am I looking at", and a national list of every line the country
 * runs cannot.
 */
let inViewLines: Set<string> | null = null;

export function setVisibleLines(ids: Set<string>) {
  inViewLines = ids;
  fillLines();
  updateLocator();
  if (!opts.nationwideStations()) refreshSearch();
}

/** Called when the map has moved: the pins only outlive the view they were set in. */
export function unpinModes() {
  pinnedModes.clear();
}

/**
 * A key, folded away until it is asked for. Native `<details>` so it is
 * labelled, keyboard-operable and remembered by the browser without a line of
 * script - and so opening filters never turns the sidebar into a wall of
 * symbols before the reader has seen a single line.
 */
function legendDisclosure(body: HTMLElement, label: string): HTMLElement {
  const details = el('details', 'legend-disclosure');
  details.appendChild(el('summary', '', label));
  details.appendChild(body);
  return details;
}

function buildModes(): HTMLElement {
  const s = t();
  const box = el('div', 'panel');
  box.appendChild(el('h2', '', s.modes));

  modeRows = new Map();
  for (const mode of MODES) {
    const row = el('label', 'toggle');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.onchange = () => {
      pinnedModes.add(mode);
      opts.onToggleMode(mode, cb.checked);
      // The map recounts on its next idle; sync now so the count clears with
      // the click rather than a frame later.
      syncModes();
      fillLines();
    };

    const swatch = el('span', 'swatch');
    swatch.style.background = MODE_SPECS[mode].defaultColour;
    swatch.style.height = `${MODE_SPECS[mode].weightPt * 1.4}px`;

    const count = el('span', 'count');
    row.append(cb, swatch, el('span', 'label', s[mode]), count);
    modeRows.set(mode, { row, box: cb, count });
    box.appendChild(row);
  }

  emptyNote = el('p', 'muted', s.noLinesInView);
  box.appendChild(emptyNote);

  // Stop symbology, matching the map: a bar laid across the lines that call,
  // so its length is the answer and not decoration. The third row is the one
  // worth spelling out - a gap in a bar is a line that does not stop.
  // Its own disclosure, because a key is only wanted by the reader who is
  // already puzzled by a mark.
  const legend = el('div', 'legend');
  legend.innerHTML = `
    <div class="legend-row"><span class="stopmark"><i></i></span>${s.stopOne}</div>
    <div class="legend-row"><span class="stopmark"><i class="wide"></i></span>${s.stopShared}</div>
    <div class="legend-row"><span class="stopmark"><i class="upper"></i><i class="lower"></i>
      </span>${s.stopSkipped}</div>`;
  box.appendChild(legendDisclosure(legend, s.stopSymbols));

  modeBox = box;
  syncModes();
  return box;
}

function syncModes() {
  if (!modeBox) return;
  syncFilterSummary();

  let shown = 0;
  for (const mode of MODES) {
    const { row, box, count } = modeRows.get(mode)!;
    const on = opts.state.modes.has(mode);
    // Until the map has settled once there is nothing in view to count, so the
    // national total stands in.
    const n = inView ? (inView.get(mode) ?? 0) : (opts.registry.counts.byMode[mode] ?? 0);
    const visible = drawsNoOperator(opts.state.operators) || !on || pinnedModes.has(mode) || n > 0;

    row.hidden = !visible;
    box.checked = on;
    // A hidden mode has no count: nothing of it is drawn to count.
    count.textContent = on ? String(n) : '';
    if (visible) shown++;
  }
  emptyNote!.hidden = shown > 0;
}

// ---------------------------------------------------------------------------
// Construction
//
// Its own panel rather than a sixth row in the mode legend: closures are not a
// mode of transport, they are an annotation over all of them, and a rider
// reading "Regional 14" next to "Construction 9" would reasonably take the
// second number to mean nine more lines.
//
// The count follows the same rule as the mode counts - what is on the screen,
// not what the country has - because that is the only number a reader can check
// against what they are looking at.
// ---------------------------------------------------------------------------

let closureDayEl: HTMLElement | null = null;
let closureList: HTMLDetailsElement;
let closureEmpty: HTMLElement;
let closureSummary: HTMLElement;
let closureRows: HTMLElement;
let closuresInView: ClosureRecord[] = [];

export function setVisibleClosures(records: ClosureRecord[]) {
  closuresInView = records;
  syncClosures();
  if (closureList.open) fillClosures();
}

function syncClosures() {
  const count = closuresInView.length;
  closureList.hidden = !opts.state.closures || !count;
  closureEmpty.hidden = !opts.state.closures || !!count;
  closureSummary.textContent = t().closureCount(count);
  if (!count) {
    closureList.open = false;
    closureRows.replaceChildren();
  }
  syncFilterSummary();
}

function fillClosures() {
  const focused = document.activeElement;
  const previous = focused instanceof HTMLElement ? focused.dataset.closure : undefined;
  const rows = closuresInView.map((record) => {
    const row = el('button', 'closure-row');
    row.dataset.closure = record.id;
    row.append(
      el('span', '', record.section),
      el('span', 'muted', t().closureEffect[record.effect]),
    );
    const plan = servicePlan(record);
    if (plan)
      row.append(
        el(
          'strong',
          'service-plan-link',
          plan.diversion ? 'Diversion · ' + plan.title : 'Replacement service',
        ),
      );
    if (!plan && record.notices.some((n) => n.inferred))
      row.append(el('strong', 'service-plan-link', 'Possible diversion'));
    row.onclick = () => opts.onOpenClosure(record);
    if (returnFocus?.dataset.closure === record.id) returnFocus = row;
    return row;
  });
  closureRows.replaceChildren(...rows);
  if (previous)
    (rows.find((row) => row.dataset.closure === previous) ?? closureSummary).focus({
      preventScroll: true,
    });
}

// Live disruptions share the construction panel: both are trouble on the line,
// one planned and one not.

let disruptionStatus: HTMLElement;
let disruptionList: HTMLDetailsElement;
let disruptionSummary: HTMLElement;
let disruptionRows: HTMLElement;
let disruptionNote: HTMLElement;

export interface DisruptionView extends DisruptionReading {
  inView: Disruption[];
}
let disruptionView: DisruptionView = { feed: null, failed: false, inView: [] };

export function setDisruptions(view: DisruptionView) {
  disruptionView = view;
  syncDisruptions();
}

function syncDisruptions() {
  const s = t().disruptions;
  const { feed, failed, inView } = disruptionView;
  const on = opts.state.disruptions;
  disruptionList.hidden = !on || !inView.length;
  disruptionStatus.hidden = !on || !!inView.length;
  disruptionStatus.textContent = feed ? s.none : failed ? s.unavailable : s.loading;
  disruptionSummary.textContent = s.count(inView.length);
  const unmapped = feed?.disruptions.filter((d) => !d.geometry.length).length ?? 0;
  disruptionNote.hidden = !on || !feed;
  disruptionNote.textContent = feed
    ? [readingAge(feed, failed), ...(unmapped ? [s.unmapped(unmapped)] : [])].join('. ')
    : '';
  if (!inView.length) disruptionList.open = false;
  if (disruptionList.open) fillDisruptions();
}

function fillDisruptions() {
  const focused = document.activeElement;
  const previous = focused instanceof HTMLElement ? focused.dataset.disruption : undefined;
  const rows = disruptionView.inView.map((d) => {
    const row = el('button', 'closure-row');
    row.dataset.disruption = d.id;
    row.append(el('span', '', d.section), el('span', 'muted', disruptionCause(d)));
    row.onclick = () => opts.onOpenDisruption(d.id);
    if (returnFocus?.dataset.disruption === d.id) returnFocus = row;
    return row;
  });
  disruptionRows.replaceChildren(...rows);
  if (previous)
    (rows.find((row) => row.dataset.disruption === previous) ?? disruptionSummary).focus({
      preventScroll: true,
    });
}

function buildDisruptions(): HTMLElement[] {
  const row = el('label', 'toggle');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.checked = opts.state.disruptions;
  cb.onchange = () => {
    opts.onToggleDisruptions(cb.checked);
    syncDisruptions();
  };
  const swatch = el('span', 'disruption-swatch');
  swatch.setAttribute('aria-hidden', 'true');
  row.append(cb, el('span', 'label', t().disruptions.show), swatch);
  disruptionStatus = el('p', 'muted');
  disruptionList = el('details', 'closure-list');
  disruptionSummary = el('summary');
  disruptionRows = el('div', 'closure-rows');
  disruptionList.append(disruptionSummary, disruptionRows);
  disruptionList.ontoggle = () => {
    if (disruptionList.open) fillDisruptions();
  };
  disruptionNote = el('p', 'muted small');
  syncDisruptions();
  return [row, disruptionStatus, disruptionList, disruptionNote];
}

export interface DisruptionPanelExtras {
  affectedLines?: AffectedLine[];
  onSelectLine?: (lineId: string) => void;
  onBypassVia?: (station: BypassStation) => void;
}

export function renderDisruptionPanel(
  d: Disruption,
  reading: DisruptionReading,
  onClose: () => void,
  extras: DisruptionPanelExtras = {},
) {
  inspectorClose = onClose;
  const affectedKey = (extras.affectedLines ?? []).map((l) => l.id).join(',');
  const key = `disruption:${d.id}:${reading.feed?.fetchedAt}:${reading.failed}:${affectedKey}`;
  if (key === shownKey) return;

  const s = t().disruptions;
  const badge = el('span', 'badge big disruption-badge');
  badge.appendChild(icon('alert-triangle'));
  const cause = disruptionCause(d);
  const body = openInspector(d.section || cause, [badge, el('h2', 'detail-title', cause)]);
  shownKey = key;
  body.appendChild(el('p', 'closure-section', d.section));
  if (d.subcause) {
    const sub = el('p', '', d.subcause);
    sub.lang = 'de';
    body.appendChild(sub);
  }
  const effects = el('ul', 'disruption-effects');
  for (const { effect, modes } of d.effects) {
    const item = el('li', '', s.effect[effect]);
    item.appendChild(el('span', 'muted', modes.map((m) => s.mode[m]).join(', ')));
    effects.appendChild(item);
  }
  body.appendChild(effects);

  if (extras.affectedLines?.length) {
    body.appendChild(el('h3', '', s.affectedLines));
    const list = el('div', 'disruption-lines');
    for (const line of extras.affectedLines) {
      const btn = el('button', 'badge disruption-line-btn', line.ref);
      btn.type = 'button';
      btn.style.background = line.colour;
      btn.style.color = textOn(line.colour);
      btn.onclick = () => extras.onSelectLine?.(line.id);
      list.appendChild(btn);
    }
    body.appendChild(list);
  }

  if (d.bypasses?.length) {
    body.appendChild(el('h3', '', s.bypassHeading));
    const wrap = el('div', 'disruption-bypasses');
    const multi = d.bypasses.length > 1;
    for (const bypass of d.bypasses) {
      const card = el('div', 'disruption-bypass');
      const distText = s.bypassDistance(bypass.detourKm, bypass.directKm);
      card.appendChild(
        el(
          'p',
          'disruption-bypass-meta muted small',
          multi ? `${bypass.from} – ${bypass.to} · ${distText}` : distText,
        ),
      );
      const vias = el('div', 'disruption-bypass-vias');
      for (const via of bypass.via) {
        const btn = el('button', 'pop-action bypass-via-btn', s.bypassVia(via.name));
        btn.type = 'button';
        btn.onclick = () => extras.onBypassVia?.(via);
        vias.appendChild(btn);
      }
      card.appendChild(vias);
      wrap.appendChild(card);
    }
    body.appendChild(wrap);
  }

  const meta = el('dl', 'detail-meta');
  const add = (term: string, value: string) => meta.append(el('dt', '', term), el('dd', '', value));
  add(s.since, formatWallClock(d.begin));
  add(s.until, formatWallClock(d.end));
  if (d.lines.length) add(s.line, d.lines.join(', '));
  body.appendChild(meta);

  if (d.text) {
    const message = el('p', 'disruption-text', d.text);
    message.lang = 'de';
    body.append(el('h3', '', s.message), message);
  }
  if (reading.feed) body.appendChild(el('p', 'snapshot', readingAge(reading.feed, reading.failed)));
}

function buildClosures(): HTMLElement {
  const s = t();
  const box = el('div', 'panel');
  box.appendChild(el('h2', '', s.closures));
  box.append(...buildDisruptions());

  const row = el('label', 'toggle');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.checked = opts.state.closures;
  cb.onchange = () => {
    opts.onToggleClosures(cb.checked);
    syncClosures();
  };
  row.append(cb, el('span', 'label', s.showClosures));
  closureEmpty = el('p', 'muted', s.noClosuresInView);
  closureList = el('details', 'closure-list');
  closureSummary = el('summary');
  closureRows = el('div', 'closure-rows');
  closureList.append(closureSummary, closureRows);
  closureList.ontoggle = () => {
    if (closureList.open) fillClosures();
  };
  box.append(row, closureEmpty, closureList);

  // Four rows rather than two: the effect and the length are separate axes on
  // the map now, and a key that only explained one of them would leave the
  // other looking like a rendering accident.
  const legend = el('div', 'legend');
  legend.innerHTML = `
    <div class="legend-row"><span class="hazard closed"></span>${s.closureLegendMajor}</div>
    <div class="legend-row"><span class="hazard single"></span>${s.closureLegendSingle}</div>
    <div class="legend-row"><span class="hazard minor"></span>${s.closureLegendMinor}</div>
    <div class="legend-row"><span class="hazard-bands"><i></i><i></i><i></i></span>${s.closureLegendBands}</div>`;
  box.appendChild(legendDisclosure(legend, s.restrictionSymbols));

  closureDayEl = el('p', 'muted small');
  box.appendChild(closureDayEl);
  syncClosureDay();

  syncClosures();
  return box;
}

/**
 * The day the drawn closures describe, read off the tiles rather than passed in
 * through `ChromeOptions`: it is not known when the sidebar is first drawn,
 * because no tile has loaded yet.
 *
 * Written into the note in place rather than by redrawing the sidebar. The
 * redraw arrives a second or so after load, which is exactly when someone may
 * already be typing in the search box, and rebuilding the sidebar under them
 * would take what they had typed with it.
 */
let closureDay = '';

function syncClosureDay() {
  if (!closureDayEl) return;
  closureDayEl.textContent = closureDay ? t().closureAsOf(formatDate(closureDay)) : '';
  closureDayEl.hidden = !closureDay;
}

export function setClosureDay(day: string) {
  if (day === closureDay) return;
  closureDay = day;
  syncClosureDay();
}

// ---------------------------------------------------------------------------
// Operators
//
// The same shape as the mode legend, and for the same reason: a drop-down that
// can hold one value can only ever answer "show me this operator", where the
// question riders actually have - which of these companies am I looking at,
// and what does the map look like without that one - needs a set. So the
// section is a master switch over a list of checkboxes: all on by default, all
// off in one click, and any mixture in between.
//
// The list is scoped to the view like everything else in this sidebar. Nearly
// three hundred operators run something in the data and a dozen or so are ever
// on screen, so a national list would be a scroll through companies that run
// nothing the reader can see. Which also means the rows come and go as the map
// moves, so the list is reconciled rather than rebuilt, and a row already in
// its place is left alone rather than re-inserted: both would keep the reader's
// pointer over the same box, only the second keeps their keyboard focus on it.
// ---------------------------------------------------------------------------

interface OperatorRow {
  row: HTMLElement;
  box: HTMLInputElement;
  count: HTMLElement;
  mark: HTMLElement;
}

let operatorList: HTMLElement | null = null;
let operatorMaster: HTMLInputElement | null = null;
let operatorCount: HTMLElement | null = null;
let operatorEmpty: HTMLElement | null = null;
const operatorRows = new Map<string, OperatorRow>();

/** Lines in view per operator, or null until the map has first settled. */
let operatorsInView: Map<string, number> | null = null;

/**
 * Operator name to logo URL. Empty until the manifest has loaded, and empty
 * for good in a checkout that has never run the pipeline - a row without a
 * mark is a row with a name in it, which is what the panel had before.
 */
let operatorLogos = new Map<string, string>();

export function setVisibleOperators(counts: Map<string, number>) {
  operatorsInView = counts;
  syncOperators();
}

/** Called once, when the logo manifest arrives. */
export function setOperatorLogos(logos: Map<string, string>) {
  operatorLogos = withOperatorAliases(logos);
  // Rows built before the manifest landed have an empty mark waiting for it.
  for (const [name, row] of operatorRows) fillOperatorMark(row, name);
  syncLogoAttribution();
}

function buildOperators(): HTMLElement {
  const s = t();
  const box = el('div', 'panel');
  box.appendChild(el('h2', 'sr-only', s.operators));

  const master = el('label', 'toggle master');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.onchange = () => {
    // Read from the filter rather than from the box: a tri-state checkbox
    // clicked out of its indeterminate state reports whatever the browser
    // decided, and the switch means one thing in each direction - if anything
    // at all is filtered, show everything; otherwise show nothing.
    opts.onOperators(drawsEveryOperator(opts.state.operators) ? noOperators() : allOperators());
    syncOperators();
    fillLines();
  };
  operatorMaster = cb;
  operatorCount = el('span', 'count');
  master.append(cb, el('span', 'label', s.allOperators), operatorCount);
  box.appendChild(master);

  operatorRows.clear();
  operatorList = el('div', 'operator-list');
  box.appendChild(operatorList);

  operatorEmpty = el('p', 'muted', s.noOperatorsInView);
  box.appendChild(operatorEmpty);

  syncOperators();
  return box;
}

function operatorRow(name: string): OperatorRow {
  const row = el('label', 'toggle');
  const box = el('input');
  box.type = 'checkbox';
  box.onchange = () => {
    opts.onOperators(withOperator(opts.state.operators, name, box.checked));
    // The map recounts on its next idle; sync now so the row answers the click
    // rather than a frame later.
    syncOperators();
    fillLines();
  };
  // The mark, in a box of its own whether or not there is one to put in it:
  // two thirds of operators have a logo, and a column that collapsed on the
  // other third would step the names in and out down the list.
  const mark = el('span', 'op-mark');
  const count = el('span', 'count');
  // Text, not markup: the name is whatever an OSM `operator` tag says, and
  // this is the one label in the sidebar that does not come from strings.ts.
  const label = el('span', 'label');
  label.textContent = name;
  // They run long - "Verkehrsverbund Mittelsachsen GmbH" - and the row is not
  // that wide, so the full name goes on the title for the ones the ellipsis
  // eats.
  label.title = name;
  row.append(box, mark, label, count);
  const built = { row, box, count, mark };
  fillOperatorMark(built, name);
  return built;
}

/**
 * Put this operator's mark in its box, if there is one.
 *
 * `alt` is empty on purpose: the name is right beside it in the same row, and
 * a screen reader that read both would say every operator twice. A logo that
 * fails to load - a manifest naming a file the build did not fetch - takes
 * itself out of the row rather than leaving a broken-image glyph in it, and
 * the empty box holds the column open either way.
 */
function fillOperatorMark(row: OperatorRow, name: string) {
  const src = operatorLogos.get(name);
  row.mark.innerHTML = '';
  if (!src) return; // An empty box, holding the column open.
  const img = el('img');
  img.src = src;
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.onerror = () => img.remove();
  img.onload = () => markLogosUsed();
  row.mark.appendChild(img);
}

function syncOperators() {
  syncFilterSummary();
  if (!operatorList || !operatorMaster || !operatorCount || !operatorEmpty) return;
  const filter = opts.state.operators;
  const counts = operatorsInView;

  const names = counts ? [...counts.keys()].sort((a, b) => a.localeCompare(b, 'de')) : [];

  for (const [name, row] of operatorRows) {
    if (counts?.has(name)) continue;
    row.row.remove();
    operatorRows.delete(name);
  }
  names.forEach((name, i) => {
    let row = operatorRows.get(name);
    if (!row) {
      row = operatorRow(name);
      operatorRows.set(name, row);
    }
    row.box.checked = operatorShown(filter, name);
    // Unlike a switched-off mode, a switched-off operator keeps its count. The
    // number is read off the unfiltered layers, so it stays true either way,
    // and on an off row it answers the only question that row raises: how much
    // of what I am looking at would come back.
    row.count.textContent = String(counts?.get(name) ?? 0);
    // Only moved when it is not already where it belongs. Re-inserting a node
    // that is already in place is not free: it blurs whatever inside it had
    // the focus, which on a settled view is the checkbox the reader has just
    // reached with the keyboard.
    const at = operatorList!.children[i];
    if (at !== row.row) operatorList!.insertBefore(row.row, at ?? null);
  });

  // Everything, nothing, or some mixture - which is the one state a plain
  // checkbox cannot show, so it gets the indeterminate dash.
  const every = drawsEveryOperator(filter);
  const none = drawsNoOperator(filter);
  operatorMaster.checked = !none;
  operatorMaster.indeterminate = !every && !none;

  operatorCount.textContent = counts ? String(names.length) : '';
  // Before the map has settled there is no view to have operators in, and
  // "none in view" would be a claim about a count nobody has taken yet.
  operatorEmpty.hidden = !counts || names.length > 0;
}

let searchBoxEl: HTMLElement | null = null;
let searchInputEl: HTMLInputElement | null = null;
let searchResultsEl: HTMLElement | null = null;
let suppressSearchReopen = false;
let planRoot: HTMLElement | null = null;
let planButton: HTMLButtonElement;
let planBackButton: HTMLButtonElement;
let filterSummaryEl: HTMLElement | null = null;
let linesDisclosure: HTMLDetailsElement | null = null;
let linesCountEl: HTMLElement | null = null;

function closeSearchResults() {
  if (!searchResultsEl) return;
  searchResultsEl.hidden = true;
  searchInputEl?.setAttribute('aria-expanded', 'false');
}

function openSearchResults() {
  if (!searchResultsEl || !searchInputEl) return;
  const open = searchInputEl.value.trim().length >= 2 && searchResultsEl.childElementCount > 0;
  searchResultsEl.hidden = !open;
  searchInputEl.setAttribute('aria-expanded', String(open));
}

// Keep Plan mounted so switching preserves searches and unfinished trips.
function buildSidebar() {
  const s = t();
  const root = document.getElementById('sidebar')!;
  root.innerHTML = '';

  const brand = el('div', 'brand');
  const logo = el('img');
  logo.src = 'logo.svg';
  logo.alt = 'Everyline Maps';
  logo.width = 202;
  logo.height = 70;
  brand.appendChild(logo);
  root.appendChild(brand);

  // --- search ---------------------------------------------------------------
  const searchBox = document.querySelector<HTMLElement>('.map-search')!;
  searchBoxEl = searchBox;
  searchBox.replaceChildren();
  const input = el('input', 'search');
  searchInputEl = input;
  input.type = 'search';
  input.placeholder = s.search;
  input.setAttribute('aria-label', s.search);
  const results = el('div', 'results');
  searchResultsEl = results;
  results.setAttribute('role', 'group');
  results.setAttribute('aria-label', s.search);
  results.id = 'search-results';
  results.hidden = true;
  input.setAttribute('aria-controls', results.id);
  input.setAttribute('aria-expanded', 'false');
  planButton = el('button', 'open-plan', s.tabPlan);
  planButton.type = 'button';
  planButton.title = s.sheetPlan;
  planButton.setAttribute('aria-controls', 'panel-plan');
  planButton.prepend(icon('navigation', 17));
  searchBox.append(input, planButton, results);

  function enterPlan() {
    closeSearchResults();
    if (window.matchMedia('(max-width: 1199px)').matches && inspectorClose) inspectorClose();
    if (opts.state.chrome === 'peek' || opts.state.chrome === 'hidden') opts.onSheetMode('full');
    if (opts.state.tab !== 'plan') opts.onTab('plan');
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const fields = planRoot?.querySelectorAll<HTMLInputElement>('.plan-field input');
    const bothSet = Boolean(opts.state.plan.from && opts.state.plan.to);
    if (fields?.length && !(coarse && bothSet)) {
      const next = !fields[0].value.trim()
        ? fields[0]
        : fields[1] && !fields[1].value.trim()
          ? fields[1]
          : fields[0];
      if (next.getClientRects().length) {
        next.focus({ preventScroll: true });
        return;
      }
    }
    if (planBackButton.getClientRects().length) {
      planBackButton.focus({ preventScroll: true });
    } else {
      focusWorkspace();
    }
  }
  function leavePlan(event: MouseEvent) {
    if (opts.state.tab !== 'explore') opts.onTab('explore');
    const touchTap = event.detail !== 0 && window.matchMedia('(pointer: coarse)').matches;
    const target = touchTap ? planButton : (searchInputEl ?? planButton);
    if (target && focusableInViewport(target)) {
      suppressSearchReopen = true;
      target.focus({ preventScroll: true });
      suppressSearchReopen = false;
    } else {
      focusWorkspace();
    }
  }
  planButton.onclick = () => enterPlan();

  let timer: number | undefined;
  const searchNow = () => {
    window.clearTimeout(timer);
    timer = undefined;
    runSearch(input.value, results);
    openSearchResults();
  };
  const maybeReopenSearch = () => {
    if (input.value.trim().length < 2) return;
    if (results.childElementCount > 0) openSearchResults();
    else searchNow();
  };
  input.onfocus = () => {
    if (suppressSearchReopen) return;
    maybeReopenSearch();
  };
  input.onclick = () => maybeReopenSearch();
  input.oninput = () => {
    window.clearTimeout(timer);
    cancelPlaceSearch();
    refreshSearch = () => {};
    results.replaceChildren();
    closeSearchResults();
    if (input.value.trim().length < 2) return;
    timer = window.setTimeout(searchNow, 120);
  };
  document.addEventListener('pointerdown', (event) => {
    if (!results.hidden && event.target instanceof Node && !searchBox.contains(event.target)) {
      closeSearchResults();
    }
  });
  searchBox.addEventListener('focusout', (event) => {
    if (
      !results.hidden &&
      event.relatedTarget instanceof Node &&
      !searchBox.contains(event.relatedTarget)
    ) {
      closeSearchResults();
    }
  });
  results.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('.line-row, .search-go')) {
      if (event.target.closest('.line-row')) returnFocus = searchInputEl;
      closeSearchResults();
    }
  });
  const navigateResults = (event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape' && !results.hidden) {
      event.preventDefault();
      closeSearchResults();
      suppressSearchReopen = true;
      input.focus({ preventScroll: true });
      suppressSearchReopen = false;
      return;
    }
    const enter = event.key === 'Enter' && event.target === input;
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!enter && !direction) return;
    if (timer !== undefined) searchNow();
    else if (results.hidden && input.value.trim().length >= 2) {
      if (results.childElementCount > 0) openSearchResults();
      else searchNow();
    }
    if (
      event.target === input &&
      results.firstElementChild?.matches('.station-matches[data-loading]')
    ) {
      event.preventDefault();
      return;
    }
    if (enter) {
      const first = results.querySelector<HTMLElement>('.line-row');
      if (first) {
        event.preventDefault();
        first.focus();
        first.click();
      }
      return;
    }
    const rows = [...results.querySelectorAll<HTMLElement>('.line-row, summary')].filter(
      (row) => row.getClientRects().length > 0,
    );
    const controls = [input, ...rows];
    const index = controls.indexOf(document.activeElement as HTMLElement);
    const next = controls[index + direction];
    if (index >= 0 && next) {
      event.preventDefault();
      next.focus();
    }
  };

  input.onkeydown = navigateResults;
  results.onkeydown = navigateResults;
  searchBox.after(buildLegend(searchBox));

  // --- body -----------------------------------------------------------------
  const body = el('div', 'workspace-body');

  planRoot = el('div', 'plan-root');
  planRoot.id = 'panel-plan';

  const planHead = el('div', 'plan-head');
  planBackButton = el('button', 'plan-back');
  planBackButton.type = 'button';
  const backChevron = el('span', 'back-chevron');
  backChevron.appendChild(icon('chevron-left', 18));
  planBackButton.append(backChevron, el('span', '', s.back));
  planBackButton.setAttribute('aria-label', s.planBack);
  planBackButton.title = s.planBack;
  planBackButton.onclick = (event) => leavePlan(event);
  planHead.append(planBackButton, el('h2', 'plan-head-title', s.sheetPlan));

  const planContent = el('div', 'plan-content');
  planRoot.append(planHead, planContent);

  renderPlanner(planContent, opts.plannerHost);

  body.append(planRoot, buildFooter());
  root.appendChild(body);
  body.addEventListener('scroll', () => {
    if (root.getClientRects().length) rememberWorkspaceScroll();
  });
  syncTab();
}

/** Show the active surface; the planner stays mounted across switches. */
function syncTab() {
  const plan = opts.state.tab === 'plan';
  document.body.classList.toggle('tab-plan', plan);
  if (searchBoxEl) searchBoxEl.hidden = plan;
  if (plan) closeSearchResults();
  if (planRoot) planRoot.hidden = !plan;
}

/** Map layers stay available while exploring, planning, or inspecting a selection. */
function buildLegend(searchBox: HTMLElement): HTMLDetailsElement {
  const s = t();
  const details = el('details', 'filter-disclosure');
  const summary = el('summary');
  summary.title = s.filters;
  summary.append(
    el('span', 'legend-key'),
    el('span', 'legend-title', s.filters),
    el('span', 'filter-summary'),
    icon('chevron-down', 16),
  );
  filterSummaryEl = summary.querySelector<HTMLElement>('.filter-summary');

  const content = el('div', 'filter-content');
  const operators = el('details', 'legend-operators');
  const opSummary = el('summary');
  opSummary.append(el('span', '', s.operators), icon('chevron-down', 15));
  operators.append(opSummary, buildOperators());

  linesDisclosure = el('details', 'legend-lines');
  const linesSummary = el('summary');
  linesCountEl = el('span', 'count');
  linesSummary.append(el('span', '', s.linesInView), linesCountEl, icon('chevron-down', 15));
  const linesBox = el('div', 'panel');
  linesBox.appendChild(lineHeading(s.linesInView));
  lineList = el('div', 'line-list');
  linesBox.appendChild(lineList);
  linesDisclosure.append(linesSummary, linesBox);
  linesDisclosure.ontoggle = () => {
    if (linesDisclosure?.open) {
      fillLines();
      linesDisclosure.scrollIntoView({ block: 'nearest' });
    }
  };

  content.append(buildMapActions(), buildModes(), buildClosures(), operators, linesDisclosure);
  details.append(summary, content);

  content.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('.closure-row, .line-row')) {
      details.open = false;
    }
  });

  // Close the overlay before Escape reaches a selection underneath it.
  document.addEventListener('keydown', (event) => {
    if (!details.open || event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    details.open = false;
    summary.focus({ preventScroll: true });
  });
  searchBox.addEventListener('focusin', () => {
    // So that the stations are here by the time a name has been typed.
    void opts.loadSearchStations();
    details.open = false;
  });
  syncFilterSummary();
  return details;
}

/** Full screen, and zoom for a finger that cannot pinch (CSS shows zoom on phones). */
function buildMapActions(): HTMLElement {
  const s = t();
  const row = el('div', 'map-actions');
  const button = (label: string, run: () => void) => {
    const b = el('button', 'chip', label);
    b.type = 'button';
    b.onclick = run;
    row.appendChild(b);
    return b;
  };
  button(s.zoomIn, () => opts.onZoom(1)).classList.add('map-zoom');
  button(s.zoomOut, () => opts.onZoom(-1)).classList.add('map-zoom');
  if (document.fullscreenEnabled) {
    const full = button(s.fullscreen, () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.body.requestFullscreen();
    });
    document.addEventListener('fullscreenchange', () => {
      full.textContent = document.fullscreenElement ? s.exitFullscreen : s.fullscreen;
    });
  }
  return row;
}

/**
 * What the current filters are actually holding back.
 *
 * Not a count of what is left - a count is the one thing a reader cannot check
 * against what they are looking at. Modes are named, because there are six and
 * half of them fit; operators are counted, because the list can run to three
 * hundred and the disclosure is one tap away; closures are named because the
 * switch hides a whole layer of the map. When nothing is filtered the line
 * says so, so its presence never reads as a restriction.
 */
function syncFilterSummary() {
  if (!filterSummaryEl) return;
  const s = t();
  const parts: string[] = [];

  const off = MODES.filter((m) => !opts.state.modes.has(m)).map((m) => s[m]);
  if (off.length) parts.push(s.modesOff(off.join(', ')));

  // The set names every operator the reader has deliberately moved, whichever
  // way round the filter is stated - so its size is the honest count of what
  // they have restricted, view or no view.
  const filter = opts.state.operators;
  if (drawsNoOperator(filter)) parts.push(s.operatorsAllOff);
  else if (!drawsEveryOperator(filter))
    parts.push(filter.only ? s.operatorOnly(filter.names.size) : s.operatorsOff(filter.names.size));

  if (!opts.state.closures) parts.push(s.closuresOff);

  filterSummaryEl.textContent = parts.join(', ') || s.allFilters;
  filterSummaryEl.classList.toggle('sr-only', !parts.length);
  filterSummaryEl.title = filterSummaryEl.textContent;
}

const REPO = 'https://github.com/jnslmk/openrailtransitmap';

/**
 * Which build this is: the commit the bundle was made from, linked to that
 * commit, and the moment it was made. The site redeploys nightly off whatever
 * `main` holds, so "the current version" is otherwise unanswerable from the
 * page itself - and a bug report that names a build is worth several that do
 * not.
 *
 * The date is shown in the reader's own time zone, with the exact stamp kept on
 * the `title` for anyone comparing against a workflow run. A bundle built
 * outside a git checkout carries no commit, and then the line is omitted
 * rather than filled with a placeholder that would read as a real build.
 */
function buildStamp(): string {
  if (!__BUILD_COMMIT__) return '';
  const when = new Date(__BUILD_TIME__);
  const time = Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
  const link = `<a href="${REPO}/commit/${__BUILD_COMMIT__}"><code>${__BUILD_COMMIT__}</code></a>`;
  return `<p class="build" title="${__BUILD_TIME__}">${t().buildStamp(link, time)}</p>`;
}

/** Build metadata and source links for the map Credits disclosure. */
export function creditsMetaHtml(registry: Registry): string {
  const s = t();
  return `<div class="map-credits-meta">
    <p class="meta">Everyline Maps: ${s.lineCount(registry.counts.lines)}, ${s.stationCount(registry.counts.stations)}</p>
    ${buildStamp()}
    <p><a href="${import.meta.env.BASE_URL}TABLER-ICONS-LICENSE.txt">Tabler Icons (MIT)</a></p>
    <p><a href="${REPO}">Source on GitHub</a></p>
  </div>`;
}

/**
 * The credits, which belong under either tab: a route drawn in the Plan tab is
 * as much Transitous' work as a departure board is, and the coach lines under
 * both are FlixMobility's.
 */
function buildFooter(): HTMLElement {
  const s = t();
  const { registry } = opts;
  const footer = el('footer', 'attrib');
  // Required live-data attributions sit outside the disclosure so they stay
  // visible whenever live data is on screen; secondary metadata stays folded
  // behind one compact toggle rather than occupying a tall white card.
  footer.innerHTML = `
    <div class="attrib-live">
      <span class="live-attrib" hidden>${s.liveAttribution}</span>
      <span class="db-live-attrib" hidden>${s.dbLiveAttribution}</span>
      <span class="routing-attrib" hidden>${s.planAttribution}</span>
    </div>
    <details class="attrib-more">
      <summary></summary>
      <div class="attrib-body">
        <div class="attrib-group">
          <strong class="attrib-heading">${s.dataSources}</strong>
          <span class="punct-attrib" hidden>${s.punctualityAttribution}</span>
          <span class="closure-attrib" hidden>${s.closureAttribution}</span>
          <span class="coach-attrib" hidden>${s.coachAttribution}</span>
          <span class="bus-attrib" hidden>${s.busAttribution}</span>
          <span class="facilities-attrib" hidden>${s.stationFacilitiesAttribution}</span>
          <span class="logo-attrib" hidden>${s.logoAttribution}</span>
          <a href="${import.meta.env.BASE_URL}TABLER-ICONS-LICENSE.txt">Tabler Icons (MIT)</a>
        </div>
        <div class="attrib-group">
          <strong class="attrib-heading">${s.buildDetails}</strong>
          <p class="meta">${s.lineCount(registry.counts.lines)}, ${s.stationCount(registry.counts.stations)}</p>
          ${buildStamp()}
        </div>
        <a class="attrib-repo" href="${REPO}">Source on GitHub</a>
      </div>
    </details>`;
  const summary = footer.querySelector<HTMLElement>('.attrib-more > summary')!;
  summary.append(document.createTextNode(s.sourcesAndInfo), icon('chevron-down', 14));
  liveAttribEl = footer.querySelector('.live-attrib');
  dbLiveAttribEl = footer.querySelector('.db-live-attrib');
  if (dbLiveAttribEl) dbLiveAttribEl.hidden = !dbLiveUsed;
  liveAttribEl!.hidden = !liveDataUsed;
  punctAttribEl = footer.querySelector('.punct-attrib');
  punctAttribEl!.hidden = !punctualityUsed;
  closureAttribEl = footer.querySelector('.closure-attrib');
  closureAttribEl!.hidden = !closuresUsed;
  coachAttribEl = footer.querySelector('.coach-attrib');
  coachAttribEl!.hidden = !coachUsed;
  facilitiesAttribEl = footer.querySelector('.facilities-attrib');
  facilitiesAttribEl!.hidden = !facilitiesUsed;
  busAttribEl = footer.querySelector('.bus-attrib');
  busAttribEl!.hidden = !busUsed;
  logoAttribEl = footer.querySelector('.logo-attrib');
  logoAttribEl!.hidden = !logosUsed;
  routingAttribEl = footer.querySelector('.routing-attrib');
  routingAttribEl!.hidden = !routingUsed;
  return footer;
}

/**
 * Transitous requires visible attribution, but only while its data is
 * actually on screen - a static build that never resolves a `stopId` has
 * nothing to attribute. Set once, on the first successful departure fetch;
 * the flag survives a sidebar redraw so the line does not flicker in and out
 * on every toggle.
 */
let liveAttribEl: HTMLElement | null = null;
let liveDataUsed = false;

export function setLiveAttributionUsed() {
  if (liveDataUsed) return;
  liveDataUsed = true;
  if (liveAttribEl) liveAttribEl.hidden = false;
}

/** Likewise for Deutsche Bahn's live data, on a board or in a journey. */
let dbLiveAttribEl: HTMLElement | null = null;
let dbLiveUsed = false;

export function setDbLiveAttributionUsed() {
  dbLiveUsed = true;
  if (dbLiveAttribEl) dbLiveAttribEl.hidden = false;
}

/**
 * The delay data is CC BY 4.0, which requires crediting Deutsche Bahn wherever
 * it is shown - so the credit appears with the first score displayed and, like
 * the Transitous one, stays for the rest of the session.
 */
let punctAttribEl: HTMLElement | null = null;
let punctualityUsed = false;

export function setPunctualityAttributionUsed() {
  if (punctualityUsed) return;
  punctualityUsed = true;
  if (punctAttribEl) punctAttribEl.hidden = false;
}

/**
 * DB InfraGO publishes the construction plan as information rather than as open
 * data, so it is credited wherever it is shown - the same once-only latch the
 * other two sources use, set the first time a closure is actually drawn.
 */
let closureAttribEl: HTMLElement | null = null;
let closuresUsed = false;

export function setClosureAttributionUsed() {
  if (closuresUsed) return;
  closuresUsed = true;
  if (closureAttribEl) closureAttribEl.hidden = false;
}

/**
 * The coach network comes out of the operator's own GTFS, which - like the
 * construction plan, and unlike everything else on this map - is published
 * without a licence attached. Same latch, earned the first time a coach line is
 * counted in view rather than by a click, since it is drawn before anyone
 * touches it. See pipeline/coach.ts.
 */
let coachAttribEl: HTMLElement | null = null;
let coachUsed = false;

export function setCoachAttributionUsed() {
  if (coachUsed) return;
  coachUsed = true;
  if (coachAttribEl) coachAttribEl.hidden = false;
}

let busAttribEl: HTMLElement | null = null;
let busUsed = false;

export function setBusAttributionUsed() {
  if (busUsed) return;
  busUsed = true;
  if (busAttribEl) busAttribEl.hidden = false;
}

/**
 * Station metadata (DB StaDa) and live lift/escalator status (DB FaSta) are
 * CC BY 4.0; credit them in Data sources once a station actually shows them.
 */
let facilitiesAttribEl: HTMLElement | null = null;
let facilitiesUsed = false;

function markStationFacilitiesUsed() {
  if (facilitiesUsed) return;
  facilitiesUsed = true;
  if (facilitiesAttribEl) facilitiesAttribEl.hidden = false;
}

/**
 * The marks in the operator panel are public-domain files from Wikimedia
 * Commons, which asks for no attribution and gets it anyway: a reader is owed
 * the provenance of every mark on the page, and a logo carries more of an
 * implied claim than a line colour does. Same latch as the rest - set when a
 * mark actually paints, not when the manifest loads.
 */
let logoAttribEl: HTMLElement | null = null;
let logosUsed = false;

function markLogosUsed() {
  if (logosUsed) return;
  logosUsed = true;
  syncLogoAttribution();
}

function syncLogoAttribution() {
  if (logoAttribEl) logoAttribEl.hidden = !logosUsed;
}

/**
 * Transitous asks for visible attribution while its data is on screen, which
 * for the planner means from the first itinerary it returns.
 */
let routingAttribEl: HTMLElement | null = null;
let routingUsed = false;

export function setRoutingAttributionUsed() {
  if (routingUsed) return;
  routingUsed = true;
  if (routingAttribEl) routingAttribEl.hidden = false;
}

/**
 * The line index lists what the current filters let through *and* what the
 * current view holds, so it is refilled whenever either changes - in place,
 * because redrawing the whole sidebar for a checkbox would take the checkbox's
 * focus with it.
 */
let lineList: HTMLElement | null = null;

/** The list as last built: what was listed, and what the rows were built from. */
let filledKey = '';

function fillLines() {
  if (!lineList) return;
  if (!inViewLines) {
    if (linesCountEl) linesCountEl.textContent = '';
    if (linesDisclosure?.open) {
      lineList.replaceChildren(el('p', 'muted', t().loadingLinesInView));
    }
    return;
  }
  const { registry, state } = opts;
  const visible = registry.lines
    .filter((l) => state.modes.has(l.mode))
    .filter((l) => operatorShown(state.operators, l.operator))
    // A selected line keeps its row after being panned off screen: that row
    // carries the selection, and dropping it drops the way to clear it.
    .filter((l) => !inViewLines || inViewLines.has(l.id) || state.selected === l.id)
    .sort(compareLines);
  if (linesCountEl) linesCountEl.textContent = String(visible.length);
  if (linesDisclosure && !linesDisclosure.open) return;
  // A settled view usually lists what the last one did, and rebuilding a few
  // hundred rows to arrive at the same list costs a layout pass for nothing.
  // Rows that depend on anything else (coverage, filters, selection) are
  // updated in place by their own sync functions.
  const key = `${t().lines}|${visible.map((l) => l.id).join(',')}`;
  if (key === filledKey && lineList.childElementCount) return;
  filledKey = key;
  // The refill replaces every row button, which would drop the row holding
  // keyboard focus and the row Back returns to once the inspector closes.
  // Carry both across by line id: the list is rebuilt, the reader's place in
  // it is not.
  const active = document.activeElement;
  const activeId =
    active instanceof HTMLElement && lineList.contains(active)
      ? (active.dataset.line ?? null)
      : null;
  const returnId =
    returnFocus && lineList.contains(returnFocus) ? (returnFocus.dataset.line ?? null) : null;
  lineList.innerHTML = '';
  for (const l of visible) lineList.appendChild(lineRow(l));
  if (!visible.length) lineList.appendChild(el('p', 'muted', t().noLinesInView));
  const freshRow = (id: string | null): HTMLElement | null => {
    if (!id || !lineList) return null;
    for (const child of lineList.children)
      if (child instanceof HTMLElement && child.dataset.line === id) return child;
    return null;
  };
  const activeRow = freshRow(activeId);
  if (activeRow) activeRow.focus({ preventScroll: true });
  const returnRow = freshRow(returnId);
  if (returnRow) returnFocus = returnRow;
}

let coverage: PunctualityFile | null | undefined;
let coverageLoading = false;
let refreshSearch = () => {};

function lineHeading(label: string) {
  const head = el('div', 'line-heading');
  const key = el('span', 'coverage-key');
  head.append(el('h2', '', label), key);
  updateKey(key);
  return head;
}

function updateKey(key: HTMLElement) {
  key.textContent =
    coverage === undefined
      ? coverageLoading
        ? t().loadingPunctuality
        : t().punctualityInDetails
      : coverage
        ? t().coverage
        : t().coverageUnknown;
  key.classList.toggle('measured', !!coverage);
}

function updateCoverage(row: HTMLElement) {
  const score = lineScore(coverage, row.dataset.line!);
  const missing = isScoreMissing(coverage, row.dataset.line!);
  const mark = row.querySelector<HTMLElement>('.coverage')!;
  const station = row.dataset.station;
  const s = t();
  const unavailable =
    coverage === undefined
      ? coverageLoading
        ? s.loadingPunctuality
        : s.punctualityInDetails
      : s.coverageUnknown;
  if (station) {
    const name = score && stationScoreName(score, station);
    mark.textContent = !coverage
      ? ''
      : missing
        ? scoresPending
          ? ''
          : s.coverageUnknown
        : name && score
          ? s.stationShare(formatOnTimePercent(score.stations[name].onTime))
          : s.noStationScore;
  } else {
    const scored = !!score || missing;
    const sample = !scored && lineDepartureSample(row.dataset.line!);
    mark.classList.toggle('measured', !!(scored || sample));
    mark.title = scored
      ? s.coverage
      : sample
        ? s.sampleCoverage
        : coverage
          ? s.noPunctuality
          : unavailable;
    mark.setAttribute('aria-label', mark.title);
  }
}

function updateStationNote() {
  const note = document.querySelector<HTMLElement>('.station-note');
  if (!note) return;
  const s = t();
  note.textContent = coverage
    ? s.stationScore(
        coverage.onTimeThresholdMin,
        s.punctualityWindow(coverage.window.months, formatMonth(coverage.window.to)),
      )
    : coverage === undefined
      ? coverageLoading
        ? s.loadingPunctuality
        : s.punctualityInDetails
      : s.coverageUnknown;
}

/**
 * A line's on-time share beside each of its departures, where the line is one
 * the data scores. The station's own figure is preferred; a share for the whole
 * line says so rather than passing for this stop's.
 */
export function updateDepartureScores() {
  const s = t();
  let recorded = false;
  let estimated = false;
  for (const slot of document.querySelectorAll<HTMLElement>('.dep-score[data-score-line]')) {
    const score = lineScore(coverage, slot.dataset.scoreLine!);
    const station = score && stationScoreName(score, slot.dataset.station!);
    const share = score && (station ? score.stations[station] : score.aggregate).onTime;
    slot.hidden = share === null || share === undefined;
    if (share === null || share === undefined) {
      slot.replaceChildren();
      continue;
    }
    if (score!.sampled) estimated = true;
    else recorded = true;
    const swatch = el('span', 'dep-score-mark');
    swatch.style.background = punctualityColour(share);
    const pct = formatOnTimePercent(share);
    const text = station ? s.departureShareHere(pct) : s.departureShareLine(pct);
    slot.replaceChildren(swatch, score!.sampled ? `${text} (${s.estimatedShort})` : text);
  }
  const note = document.querySelector<HTMLElement>('.departure-note');
  if (!note) return;
  note.hidden = !coverage || !(recorded || estimated);
  if (!coverage) return;
  // The recorded period describes recorded figures only.
  const measured = s.stationScore(
    coverage.onTimeThresholdMin,
    s.punctualityWindow(coverage.window.months, formatMonth(coverage.window.to)),
  );
  note.textContent = [
    recorded ? measured : '',
    estimated ? s.departureEstimateNote(coverage.onTimeThresholdMin) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function setCoverageLoading() {
  coverageLoading = true;
  setCoverage(undefined);
}

/** Whether scores of the lines being shown are still on their way. */
let scoresPending = false;

/**
 * Say that scores are about to be asked for, before a panel that wants one is
 * drawn: a score nobody is fetching reads as one that failed.
 */
export function setScoresPending() {
  scoresPending = true;
}

/** `pending` says that scores missing from `file` have been asked for. */
export function setCoverage(file: PunctualityFile | null | undefined, pending = false) {
  coverage = file;
  scoresPending = pending;
  updateStationNote();
  updateDepartureScores();
  document.querySelectorAll<HTMLElement>('.coverage-key').forEach(updateKey);
  document.querySelectorAll<HTMLElement>('.line-row[data-line]').forEach(updateCoverage);
  if (opts.state.selected) fillLinePunctuality(opts.state.selected);
}

function fillLinePunctuality(lineId: string) {
  if (coverage === undefined) return;
  const missing = isScoreMissing(coverage, lineId);
  if (missing && scoresPending) return;
  // A score that exists but did not arrive is a failure to retry, not "no data".
  setLinePunctuality(lineId, lineScore(coverage, lineId), missing ? null : coverage);
}

function syncLineControl(row: HTMLElement) {
  const line = opts.byId.get(row.dataset.line!);
  if (!line) return;
  const { modes, operators, selected } = opts.state;
  if (selected === line.id) row.setAttribute('aria-current', 'true');
  else row.removeAttribute('aria-current');
  const enable = row.querySelector('.enable-line');
  if (modes.has(line.mode) && operatorShown(operators, line.operator)) enable?.remove();
  else if (!enable) row.appendChild(el('span', 'enable-line', t().showFiltered));
}

/** The list, search and an open station must agree when a filter changes. */
export function syncLineControls() {
  document.querySelectorAll<HTMLElement>('.line-row[data-line]').forEach(syncLineControl);
}

function lineRow(l: LineRecord, station?: string): HTMLElement {
  const row = el('button', 'line-row');
  row.dataset.line = l.id;
  if (station) row.dataset.station = station;
  row.onclick = () => opts.onSelect(l.id, station);
  const badge = el('span', 'badge', l.ref);
  badge.style.background = l.colour;
  badge.style.color = textOn(l.colour);
  const mark = el('span', 'coverage');
  if (!station) mark.setAttribute('role', 'img');
  const name = l.ref && l.name?.startsWith(l.ref + ' ') ? l.name.slice(l.ref.length + 1) : l.name;
  const label = el('span', 'line-name', name || l.ref);
  label.title = label.textContent!;
  row.append(badge, label, mark);
  syncLineControl(row);
  updateCoverage(row);
  return row;
}

let placeSearchTimer: number | undefined;
let placeSearchAbort: AbortController | null = null;

function cancelPlaceSearch() {
  window.clearTimeout(placeSearchTimer);
  placeSearchTimer = undefined;
  placeSearchAbort?.abort();
  placeSearchAbort = null;
}

function stationToPlace(st: StationRecord): Place {
  return {
    name: st.name,
    lat: st.at[1],
    lon: st.at[0],
    stopId: st.stopId || null,
    area: '',
    kind: st.stopId ? 'STOP' : 'PLACE',
  };
}

function sameSearchSpot(
  a: { name: string; lat: number; lon: number; stopId: string | null },
  b: { name: string; lat: number; lon: number; stopId: string | null },
): boolean {
  if (a.stopId && b.stopId && a.stopId === b.stopId) return true;
  const distM =
    111_000 * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));
  if (distM > 500) return false;
  const norm = (v: string) =>
    v
      .toLowerCase()
      .replace(/\bhauptbahnhof\b/g, 'hbf')
      .replace(/[^a-z0-9äöüß]+/g, '');
  return norm(a.name) === norm(b.name);
}

function searchResultRow(main: HTMLButtonElement, place: Place, stopKey?: string): HTMLElement {
  const s = t();
  const wrap = el('div', 'search-result-row');
  const go = el('button', 'search-go', s.searchGo);
  go.type = 'button';
  if (stopKey) go.dataset.stopGo = stopKey;
  go.setAttribute('aria-label', s.searchGoTo(place.name));
  go.onclick = () => opts.onDirectionsTo(place);
  wrap.append(main, go);
  return wrap;
}

function runSearch(query: string, container: HTMLElement) {
  cancelPlaceSearch();
  const q = query.trim();
  if (q.length < 2) return;
  const s = t();
  const lines = matchingLines(opts.registry.lines, q);
  const limit = 6;
  const lineBox = el('div', 'line-matches');
  lineBox.appendChild(lineHeading(`${s.lines} (${lines.length})`));
  if (!lines.length) lineBox.appendChild(el('p', 'muted', s.noResults));
  for (const line of lines.slice(0, limit)) lineBox.appendChild(lineRow(line));
  if (lines.length > limit) {
    const more = el('details', 'more-services');
    more.appendChild(el('summary', '', s.moreMatches(lines.length - limit)));
    more.ontoggle = () => {
      if (more.open && more.childElementCount === 1) {
        for (const line of lines.slice(limit)) more.appendChild(lineRow(line));
      }
    };
    lineBox.appendChild(more);
  }

  // Keep the line nodes and disclosure intact while station and place results arrive.
  const stops = el('div', 'station-matches');
  const placesBox = el('div', 'place-matches');
  const lineFirst = !!lines.length && refKey(lines[0].ref).startsWith(refKey(q));

  let geocoded: Place[] | null = null;
  let geocodeFailed = false;

  const renderPlaceRow = (p: Place): HTMLElement => {
    const row = el('button', 'line-row');
    row.type = 'button';
    row.onclick = () => opts.onOpenPlace(p);
    const name = el('span', 'line-name', p.name);
    name.title = p.area ? `${p.name}, ${p.area}` : p.name;
    row.append(name);
    if (p.area) row.append(el('span', 'station-match-context muted', p.area));
    return searchResultRow(row, p);
  };

  const renderPlaces = (localStations: StationRecord[]) => {
    const localSpots = localStations.map(stationToPlace);
    const extraStops = (geocoded ?? []).filter(
      (p) => p.kind === 'STOP' && !localSpots.some((st) => sameSearchSpot(st, p)),
    );
    const nonStops = (geocoded ?? []).filter(
      (p) => p.kind !== 'STOP' && !localSpots.some((st) => sameSearchSpot(st, p)),
    );
    const heading = el(
      'h2',
      'station-heading',
      geocoded ? `${s.placesHeading} (${nonStops.length})` : s.placesHeading,
    );
    placesBox.replaceChildren(heading);
    if (geocodeFailed) {
      placesBox.appendChild(el('p', 'muted', s.placesUnavailable));
    } else if (geocoded === null) {
      placesBox.appendChild(el('p', 'muted', s.searchingPlaces));
    } else if (!nonStops.length) {
      placesBox.appendChild(el('p', 'muted', s.noPlaces));
    } else {
      for (const p of nonStops.slice(0, 6)) placesBox.appendChild(renderPlaceRow(p));
    }
    return extraStops;
  };

  const refresh = () => {
    const stations = opts.searchStations(q);
    const nationwide = opts.nationwideStations();
    stops.toggleAttribute('data-loading', stations === null);
    const extraStops = renderPlaces(stations ?? []);
    const totalStops = (stations?.length ?? 0) + extraStops.length;
    const heading = el(
      'h2',
      'station-heading',
      nationwide
        ? `${s.stationsNationwide}${stations ? ` (${totalStops})` : ''}`
        : extraStops.length
          ? `${s.stations} (${totalStops})`
          : s.stationsNearby,
    );
    const previous = document.activeElement;
    const stopButtons: HTMLButtonElement[] = [];
    const goButtons: HTMLButtonElement[] = [];
    const rows = (stations ?? []).map((st) => {
      const row = el('button', 'line-row');
      row.type = 'button';
      // Not the id: rows drawn before the ids arrive must be found again after.
      const stopKey = `${st.name}@${st.at.join()}`;
      row.dataset.stop = stopKey;
      row.onclick = () => opts.onOpenStation(st);
      const name = el('span', 'line-name', st.name);
      const refs = [...new Set(st.lines.map((line) => line.ref).filter(Boolean))].slice(0, 4);
      const services = refs.join(', ');
      name.title = services ? `${st.name}, ${services}` : st.name;
      row.append(name);
      if (stations?.some((other) => other !== st && other.name === st.name)) {
        const location = `${st.at[1].toFixed(4)}°, ${st.at[0].toFixed(4)}°`;
        const sameRefs = stations.some(
          (other) =>
            other !== st &&
            other.name === st.name &&
            [...new Set(other.lines.map((line) => line.ref).filter(Boolean))]
              .slice(0, 4)
              .join(', ') === services,
        );
        const context = services && !sameRefs ? services : location;
        row.append(el('span', 'station-match-context muted', context));
        row.setAttribute('aria-label', `${st.name}, ${context}`);
        if (services && sameRefs) row.title = `${services}, ${location}`;
      } else if (services) row.append(el('span', 'station-match-context muted', services));
      stopButtons.push(row);
      const wrapped = searchResultRow(row, stationToPlace(st), stopKey);
      const goBtn = wrapped.querySelector<HTMLButtonElement>('.search-go');
      if (goBtn) goButtons.push(goBtn);
      return wrapped;
    });
    for (const extra of extraStops.slice(0, 4)) {
      rows.push(renderPlaceRow(extra));
    }
    const restore = (old: HTMLElement) =>
      (old.dataset.stopGo
        ? goButtons.find((btn) => btn.dataset.stopGo === old.dataset.stopGo)
        : stopButtons.find((row) => row.dataset.stop === old.dataset.stop)) ?? searchInputEl;
    if (returnFocus && stops.contains(returnFocus)) {
      const nextReturn = restore(returnFocus);
      if (nextReturn) returnFocus = nextReturn;
    }
    const focused =
      previous instanceof HTMLElement && stops.contains(previous) ? restore(previous) : null;
    stops.replaceChildren(heading, ...rows);
    if (!rows.length) {
      const hint =
        stations === null ? s.loadingStations : nationwide ? s.noStations : s.stationSearchHint;
      stops.appendChild(el('p', 'muted', hint));
    }
    const desired = lineFirst ? [lineBox, stops, placesBox] : [stops, placesBox, lineBox];
    const alreadyOrdered =
      container.childElementCount === desired.length &&
      desired.every((node, i) => container.children[i] === node);
    if (!alreadyOrdered) container.replaceChildren(...desired);
    focused?.focus({ preventScroll: true });
  };
  refreshSearch = refresh;
  refresh();
  if (stops.hasAttribute('data-loading')) {
    void opts.loadSearchStations().then(() => {
      if (refreshSearch === refresh) refresh();
    });
  }
  placeSearchTimer = window.setTimeout(() => {
    placeSearchTimer = undefined;
    const ac = new AbortController();
    placeSearchAbort = ac;
    geocode(q, ac.signal, 6)
      .then((places) => {
        if (ac.signal.aborted || refreshSearch !== refresh) return;
        placeSearchAbort = null;
        geocoded = places;
        refresh();
      })
      .catch(() => {
        if (ac.signal.aborted || refreshSearch !== refresh) return;
        placeSearchAbort = null;
        geocodeFailed = true;
        refresh();
      });
  }, 350);
}

// ---------------------------------------------------------------------------
// Inspector
//
// The right-hand column on a desktop and the content slot on a phone, holding
// whatever is selected: a line, a station or a closure. Identity sits in the
// sticky head, the evidence scrolls under it, and metadata folds away at the
// bottom. All three open through the same shell, so Back always means the same
// thing and only ever one of them owns the column.
// ---------------------------------------------------------------------------

/**
 * Open the inspector on a selection. `identity` is the head's title row - a
 * badge and a name - and `title` the same thing as one line of plain text, for
 * the sheet's handle on a phone.
 *
 * The element holding focus before this opens is remembered as the place Back
 * should return to, but only when it lives outside the panel about to be
 * replaced: a close must never land on something the reader cannot see.
 */
function openInspector(
  title: string,
  identity: HTMLElement[],
  extraHead?: HTMLElement[],
): HTMLElement {
  const host = document.getElementById('detail')!;
  stopTimetable();
  const active = document.activeElement;
  const workspace = document.getElementById('sidebar')!;
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    !host.contains(active) &&
    (!host.classList.contains('open') || workspace.getClientRects().length)
  ) {
    const legend = active.closest<HTMLDetailsElement>('details.filter-disclosure');
    returnFocus = searchResultsEl?.contains(active)
      ? searchInputEl
      : legend
        ? legend.querySelector<HTMLElement>(':scope > summary')
        : active;
  }
  if (workspace.getClientRects().length) rememberWorkspaceScroll();

  host.innerHTML = '';
  host.classList.add('open');
  inspectorTitle = title;
  host.setAttribute('aria-label', title);
  announce(title);
  syncSheetSummary();

  const s = t();
  const head = el('div', 'inspector-head');
  const back = el('button', 'inspector-back');
  back.type = 'button';
  const chevron = el('span', 'back-chevron');
  chevron.appendChild(icon('chevron-left'));
  back.append(chevron, el('span', '', s.back));
  back.onclick = () => inspectorClose?.();

  const row = el('div', 'detail-head');
  row.append(...identity);
  const close = el('button', 'close');
  close.appendChild(icon('x'));
  close.type = 'button';
  close.title = s.close;
  close.setAttribute('aria-label', s.close);
  close.onclick = () => inspectorClose?.();
  row.appendChild(close);

  head.append(back, row, ...(extraHead ?? []));
  const body = el('div', 'inspector-body');
  host.append(head, body);
  syncWorkspaceLayout();
  if (
    active instanceof HTMLElement &&
    active.matches('button:focus-visible') &&
    close.getClientRects().length
  )
    close.focus({ preventScroll: true });
  return body;
}

/**
 * Close the inspector and hand focus back to whatever opened it - when that is
 * still on screen. A row the refill rebuilt or clipped out of the viewport
 * gives way to the sheet handle or the map rather than being focused blind.
 *
 * Called on every empty re-render, so it no-ops unless the panel is actually
 * open - otherwise merely repainting the map would move the reader's focus.
 */
function closeInspector() {
  const host = document.getElementById('detail')!;
  stopTimetable();
  inspectorTitle = null;
  host.setAttribute('aria-label', 'Selection details');
  announce('');
  shownKey = null;
  inspectorClose = null;
  syncSheetSummary();
  if (!host.classList.contains('open')) return;
  host.classList.remove('open');
  host.innerHTML = '';
  const target = returnFocus;
  returnFocus = null;
  // Class removal reveals the original mounted workspace, including its inputs
  // and disclosures; put its scroll back before returning focus.
  syncWorkspaceLayout();
  if (target && target.isConnected && focusableInViewport(target)) {
    suppressSearchReopen = target === searchInputEl;
    target.focus({ preventScroll: true });
    suppressSearchReopen = false;
  } else focusWorkspace();
}

function rememberWorkspaceScroll() {
  workspaceScroll = document.querySelector<HTMLElement>('.workspace-body')?.scrollTop ?? 0;
}

/** CSS owns layout; only restore context and move focus out of hidden content. */
function syncWorkspaceLayout() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  const app = document.getElementById('app')!;
  const map = document.getElementById('map')!;
  const sheet = app.querySelector<HTMLElement>('.sheet-controls')!;
  const phone = window.matchMedia('(max-width: 820px) and (min-height: 501px)').matches;
  const tools = app.querySelector<HTMLElement>('.map-tools')!;
  if (phone && tools.nextElementSibling !== map) tools.after(map, sheet);
  else if (!phone && tools.nextElementSibling !== sidebar)
    tools.after(sidebar, app.querySelector('.rail-resizer')!, map, sheet);
  const visible = sidebar.getClientRects().length > 0;
  if (visible && !workspaceVisible) {
    const body = sidebar.querySelector<HTMLElement>('.workspace-body');
    if (body) body.scrollTop = workspaceScroll;
  }
  workspaceVisible = visible;

  // A display:none transition can already have blurred the active element.
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && active !== document.body ? active : lastFocus;
  if (!focused || focused.getClientRects().length) return;
  if (sidebar.contains(focused)) returnFocus = focused;
  const detail = document.getElementById('detail');
  if (detail?.getClientRects().length) {
    const back = detail.querySelector<HTMLElement>('.inspector-back');
    const close = detail.querySelector<HTMLElement>('.close');
    (back?.getClientRects().length ? back : close)?.focus({ preventScroll: true });
  } else {
    focusWorkspace();
  }
}

/**
 * Whether Back may land on an element: rendered, with its whole rectangle
 * inside the viewport. A row half clipped by the rail's edge still has client
 * rects, but focus the reader cannot see is as good as none.
 */
function focusableInViewport(target: HTMLElement): boolean {
  if (!target.getClientRects().length) return false;
  const r = target.getBoundingClientRect();
  return (
    r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth
  );
}

/**
 * Where focus goes when the thing that opened the inspector is gone - a line's
 * row can be filtered off the map while its panel is open. Never a source the
 * reader cannot see: the sheet handle when the sheet is showing, the map
 * otherwise.
 */
function focusWorkspace() {
  if (handleEl && handleEl.getClientRects().length) {
    handleEl.focus({ preventScroll: true });
    return;
  }
  document.querySelector<HTMLElement>('#map canvas')?.focus({ preventScroll: true });
}

/**
 * Metadata, folded into a native disclosure after the evidence: factual, and
 * only wanted by the reader who is checking a claim rather than reading the
 * answer.
 */
function metaDisclosure(rows: [string, string][], summaryLabel?: string): HTMLElement {
  const details = el('details', 'meta-disclosure');
  details.appendChild(el('summary', '', summaryLabel ?? t().details));
  const table = el('dl', 'detail-meta');
  for (const [k, v] of rows) table.append(el('dt', '', k), el('dd', '', v));
  details.appendChild(table);
  return details;
}

function announce(text: string) {
  document.getElementById('announcement')!.textContent = text;
}

function updateLocator() {
  const box = document.querySelector<HTMLElement>('.line-location');
  if (!box) return;
  box.hidden = false;
  const note = box.querySelector<HTMLElement>('.line-location-status');
  const inView = Boolean(inViewLines && inViewLines.has(box.dataset.line!));
  box.dataset.inView = String(inView);
  if (note && !note.dataset.flash) {
    note.textContent = inView ? t().lineInView : t().lineOutsideShort;
  }
}

function lineLocator(line: LineRecord) {
  const box = el('div', 'line-location');
  box.dataset.line = line.id;
  const note = el('span', 'line-location-status', t().lineOutsideShort);
  const locate = el('button', 'line-locate-btn');
  locate.type = 'button';
  const setLocateLabel = (label: string) => {
    locate.replaceChildren(icon('current-location', 14), document.createTextNode(label));
  };
  setLocateLabel(t().showLine);
  locate.onclick = async () => {
    locate.disabled = true;
    try {
      if (await opts.onLocateLine(line)) {
        setLocateLabel(t().showLine);
        note.dataset.flash = 'true';
        note.textContent = t().centeredOnMap;
        window.setTimeout(() => {
          delete note.dataset.flash;
          updateLocator();
        }, 2000);
      } else {
        // A valid index can lack geometry for a particular service.
        note.dataset.flash = 'true';
        note.textContent = t().locateFailed;
        locate.remove();
      }
    } catch {
      note.dataset.flash = 'true';
      note.textContent = t().locateFailed;
      setLocateLabel(t().retry);
    } finally {
      locate.disabled = false;
    }
  };
  box.append(note, locate);
  return box;
}

let openTimetableForStation: ((stationName: string) => void) | null = null;

export function renderLinePanel(
  line: LineRecord | null,
  handlers: {
    onClose: () => void;
    stationName?: string;
    onEvidence: (evidence: Evidence) => void;
    /** Fill the timetable panel. main.ts knows the stations; this only frames it. */
    loadTimetable: (container: HTMLElement, line: LineRecord, stationName?: string) => void;
  },
) {
  inspectorClose = handlers.onClose;
  if (!line) {
    openTimetableForStation = null;
    closeInspector();
    return;
  }
  // Already showing this line: keep the panel, its scroll and its focus.
  const key = `line:${line.id}`;
  if (key === shownKey) return;

  const s = t();
  const badge = el('span', 'badge big', line.ref);
  badge.style.background = line.colour;
  badge.style.color = textOn(line.colour);
  const titleGroup = el('div', 'detail-title-group');
  const title = el('h2', 'detail-title', line.name || line.ref);
  const subtitleParts = [s[line.mode]];
  if (line.operator) subtitleParts.push(line.operator);
  const subtitle = el('p', 'detail-subtitle', subtitleParts.join(', '));
  titleGroup.append(title, subtitle);
  const body = openInspector(
    `${line.ref} \u2014 ${line.name || line.ref}`,
    [badge, titleGroup],
    [lineLocator(line)],
  );
  shownKey = key;

  // Evidence before metadata: the reader came for how the line runs, not for
  // which network filed it. The section states the wait rather than sitting
  // empty, so "still loading" and "nothing to show" cannot read the same.
  const punct = el('div', 'detail-punctuality');
  punct.dataset.line = line.id;
  punct.appendChild(el('p', 'muted', s.loadingPunctuality));
  if (handlers.stationName) punct.dataset.station = handlers.stationName;
  const timetable = el('div');
  const tabs = evidenceTabs(
    { punctuality: punct, timetable },
    handlers.onEvidence,
    (stationOverride) => handlers.loadTimetable(timetable, line, stationOverride),
  );
  openTimetableForStation = tabs.showTimetableAt;
  body.append(tabs.bar, punct, timetable);
  updateLocator();
  fillLinePunctuality(line.id);

  body.appendChild(
    metaDisclosure(
      [
        [s.modes, s[line.mode]],
        [s.operator, line.operator || '\u2014'],
        [s.network, line.network || '\u2014'],
        [s.stations, String(line.stops)],
      ],
      s.lineDetails,
    ),
  );
}

/**
 * How well a line runs, and when: two answers of a screen or more each, so
 * they take turns rather than one burying the other. The timetable is asked
 * for only once it is looked at, since it costs a public API a real query.
 */
function evidenceTabs(
  panels: Record<Evidence, HTMLElement>,
  onEvidence: (evidence: Evidence) => void,
  onTimetable: (stationOverride?: string) => void,
): { bar: HTMLElement; showTimetableAt: (stationName: string) => void } {
  const s = t();
  let asked = false;
  let override: string | undefined;
  function flushPendingStationFocus() {
    const pending = panels.punctuality.querySelector<HTMLElement>('[data-pending-focus="true"]');
    if (!pending) return;
    delete pending.dataset.pendingFocus;
    requestAnimationFrame(() => {
      if (!pending.isConnected || panels.punctuality.hidden) return;
      pending.scrollIntoView({ block: 'center' });
      pending.focus({ preventScroll: true });
    });
  }
  const tabs = segmentedTabs<Evidence>({
    idPrefix: 'evidence',
    label: s.evidence,
    keys: ['punctuality', 'timetable'],
    names: { punctuality: s.punctuality, timetable: s.timetable },
    panels,
    onPick: onEvidence,
    onShow: (active) => {
      if (active === 'punctuality') flushPendingStationFocus();
      if (active === 'timetable' && (!asked || override !== undefined)) {
        asked = true;
        onTimetable(override);
      }
    },
  });
  tabs.show(opts.state.evidence);
  return {
    bar: tabs.bar,
    showTimetableAt: (stationName: string) => {
      override = stationName;
      tabs.show('timetable');
      override = undefined;
      onEvidence('timetable');
      tabs.buttons.timetable.focus({ preventScroll: true });
    },
  };
}

/** Two panels taking turns behind the segmented control Explore and Plan use. */
function segmentedTabs<K extends string>(spec: {
  idPrefix: string;
  label: string;
  keys: [K, K];
  names: Record<K, string>;
  panels: Record<K, HTMLElement>;
  onPick: (key: K) => void;
  onShow?: (key: K) => void;
}): { bar: HTMLElement; buttons: Record<K, HTMLButtonElement>; show: (key: K) => void } {
  const { keys, panels, idPrefix } = spec;
  const bar = el('div', `tabs ${idPrefix}-tabs`);
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', spec.label);
  const buttons = {} as Record<K, HTMLButtonElement>;
  const show = (active: K) => {
    for (const key of keys) {
      const on = key === active;
      buttons[key].classList.toggle('on', on);
      buttons[key].setAttribute('aria-selected', String(on));
      buttons[key].tabIndex = on ? 0 : -1;
      panels[key].hidden = !on;
    }
    spec.onShow?.(active);
  };
  for (const key of keys) {
    const b = el('button', 'tab', spec.names[key]);
    b.type = 'button';
    b.id = `${idPrefix}-${key}`;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', `${idPrefix}-panel-${key}`);
    b.onclick = () => {
      show(key);
      spec.onPick(key);
    };
    b.onkeydown = (event) => {
      const other = keys[1 - keys.indexOf(key)];
      const to = { ArrowLeft: other, ArrowRight: other, Home: keys[0], End: keys[1] }[event.key];
      if (!to) return;
      event.preventDefault();
      buttons[to].click();
      buttons[to].focus();
    };
    const panel = panels[key];
    panel.id = `${idPrefix}-panel-${key}`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', b.id);
    buttons[key] = b;
    bar.appendChild(b);
  }
  return { bar, buttons, show };
}

function formatDelayPhrase(value: number, edges: number[], atLeast = false): string {
  const s = t();
  if (value === 0) return s.onTimeZero;
  const formatted = s.minutesLate(formatMinutes(value, edges));
  return atLeast ? s.atLeast(formatted) : formatted;
}

/**
 * Add the punctuality section to the open line panel, or state plainly that
 * there is none.
 *
 * A line is unscored for ordinary reasons - it is a tram, it runs too rarely
 * to measure, DB publishes no realtime at the stations it calls at - so the
 * absence is stated once, plainly, and not explained away. `lineId` is checked
 * against the panel's own record so a score arriving after the rider has
 * selected something else can be discarded rather than painted onto the wrong
 * line.
 */
function setLinePunctuality(lineId: string, score: LineScore | null, meta: PunctualityFile | null) {
  const host = document.getElementById('detail')?.querySelector<HTMLElement>('.detail-punctuality');
  if (!host || host.dataset.line !== lineId || host.dataset.filled === lineId) return;
  const failed = !meta && !lineDepartureSample(lineId);
  // Already says so, and its Retry button may have the focus.
  if (failed && host.dataset.failed) return;
  if (failed) host.dataset.failed = 'true';
  else {
    delete host.dataset.failed;
    host.dataset.filled = lineId;
  }
  host.innerHTML = '';

  const s = t();
  const sample = !score && lineDepartureSample(lineId);
  if (sample) {
    showDepartureSample(host, sample);
    return;
  }
  if (!meta) {
    // A missing or unreadable score file is a fact about the panel, not
    // silence: an empty section reads as "nothing to report".
    const retry = el('button', 'text-action', s.retry);
    retry.type = 'button';
    retry.onclick = () => {
      delete host.dataset.failed;
      host.replaceChildren(el('p', 'muted', s.loadingPunctuality));
      opts.onRetryScores();
    };
    host.append(el('p', 'muted', s.punctualityUnavailable), retry);
    announce(`${inspectorTitle}. ${s.punctualityUnavailable}`);
    return;
  }
  const win = score?.sampled ?? meta.window;
  const rangeText = s.punctualityRange(formatMonth(win.from), formatMonth(win.to));
  const head = el('div', 'punct-head');

  if (!score) {
    head.append(el('span', 'punct-window', rangeText));
    host.append(head, el('p', 'muted', s.noPunctuality));
    announce(`${inspectorTitle}. ${s.noPunctuality}`);
    return;
  }

  const { aggregate } = score;
  head.append(
    el(
      'span',
      'punct-window',
      s.punctualityMetaLine(rangeText, aggregate.n, Boolean(score.sampled)),
    ),
  );
  const pct = formatOnTimePercent(aggregate.onTime);
  const explanation = s.onTimeExplainer(meta.onTimeThresholdMin);

  // Chunk 1: Primary verdict, inline 100% delay distribution bar, and typical/tail delays.
  const summary = el('section', 'punct-summary');
  const headline = el('div', 'punct-headline');
  const primary = el('div', 'punct-headline-primary');
  primary.append(
    el('span', 'punct-pct', s.stationShare(pct)),
    el('span', 'punct-denom', s.onTimeOfRan),
  );
  const cancelCls =
    aggregate.cancelRate >= 0.02
      ? 'punct-unit punct-cancel punct-cancel-elevated'
      : 'punct-unit punct-cancel';
  const cancelText = `${(aggregate.cancelRate * 100).toFixed(1)}% ${s.cancelled.toLowerCase()}`;
  headline.append(primary, el('span', cancelCls, cancelText));
  announce(
    `${inspectorTitle}. ${s.stationShare(pct)} ${s.onTimeOfRan}. ${cancelText}. ${explanation}`,
  );

  const barWrap = el('div', 'punct-bar-wrap');
  const bar = el('div', 'punct-bands');
  bar.setAttribute('aria-hidden', 'true');
  const legend = el('div', 'punct-legend');
  for (const band of bands(score, meta.bucketEdges, meta.onTimeThresholdMin)) {
    const seg = el('span', `punct-band punct-band-${band.key}`);
    seg.style.width = `${band.share * 100}%`;
    bar.appendChild(seg);
    const item = el('div', 'punct-legend-item');
    const share = band.share < 0.0005 ? '<0.1%' : `${(band.share * 100).toFixed(1)}%`;
    const swatch = el('span', `punct-swatch punct-band-${band.key}`);
    swatch.setAttribute('aria-hidden', 'true');
    item.append(swatch, el('span', '', s.band[band.key]), el('span', 'punct-value', share));
    legend.appendChild(item);
  }
  const breakdown = el('details', 'punct-breakdown');
  breakdown.append(el('summary', '', s.delayBreakdown), legend);
  barWrap.append(bar, breakdown);

  const facts = el('dl', 'detail-meta punct-facts');
  facts.append(
    el('dt', '', s.typicalDelay),
    el('dd', '', formatDelayPhrase(aggregate.median, meta.bucketEdges)),
    el('dt', '', s.oneInTen),
    el('dd', '', formatDelayPhrase(aggregate.p90, meta.bucketEdges, true)),
  );

  // Chunk 2: Compact 1-line disclosure for methodology, sampling caveat, and attribution.
  const about = el('details', 'punct-about');
  about.appendChild(
    el('summary', '', s.aboutPunctuality(meta.onTimeThresholdMin, Boolean(score.sampled))),
  );
  const provenance = el('div', 'punct-provenance');
  const count = score.sampled ? s.sampledDepartures : s.scheduled;
  provenance.append(
    el('p', 'punct-definition', explanation),
    el('p', 'punct-provenance-count', count(aggregate.n)),
  );
  if (score.sampled) provenance.appendChild(el('p', 'muted punct-sampled', s.sampledNote));
  provenance.appendChild(el('p', '', `${s.stationSwatchKey}.`));
  const source = el('p', 'punct-source');
  source.innerHTML = s.punctualityAttribution;
  provenance.appendChild(source);
  about.appendChild(provenance);

  summary.append(head, headline, barWrap, facts, about);
  host.append(summary);

  const worstStations = worstFirst(score);
  if (!worstStations.length) return;

  const line = opts.byId.get(lineId);
  const target = host.dataset.station && stationScoreName(score, host.dataset.station);
  const section = el('section', 'punct-stations-section');
  const secHead = el('div', 'punct-stations-head');
  secHead.appendChild(el('h3', '', s.stationsHeading));

  type SortMode = 'worst' | 'route';
  let sortMode: SortMode = 'worst';
  let routeStopsCache: { name: string; at: [number, number] }[] | null = null;

  const sortGroup = el('div', 'punct-sort');
  sortGroup.setAttribute('role', 'group');
  sortGroup.setAttribute('aria-label', s.sortStationsLabel);
  const worstBtn = el('button', 'punct-sort-btn on', s.sortWorstFirst);
  worstBtn.type = 'button';
  worstBtn.setAttribute('aria-pressed', 'true');
  const routeBtn = el('button', 'punct-sort-btn', s.sortRouteOrder);
  routeBtn.type = 'button';
  routeBtn.setAttribute('aria-pressed', 'false');
  sortGroup.append(worstBtn, routeBtn);
  secHead.appendChild(sortGroup);

  const table = el('table', 'punct-stations');
  const header = table.createTHead().insertRow();
  const cols: [string, string?][] = [
    [s.station],
    [s.onTimeShare],
    [s.typicalShort, s.typicalColLabel],
    [s.p90Short, s.p90ColLabel],
  ];
  for (const [label, aria] of cols) {
    const th = el('th', '', label);
    th.scope = 'col';
    if (aria) th.setAttribute('aria-label', aria);
    header.appendChild(th);
  }
  const tbody = table.createTBody();

  function renderRows(rows: [string, StationScore][], focusTarget: boolean) {
    tbody.innerHTML = '';
    for (const [name, st] of rows) {
      const row = tbody.insertRow();
      const title = el('th', 'punct-station');
      title.scope = 'row';
      const titleRow = el('div', 'punct-station-cell');
      const focusBtn = el('button', 'punct-station-btn');
      focusBtn.type = 'button';
      focusBtn.setAttribute('aria-label', s.focusStationOnMap(name));
      focusBtn.title = s.focusStationOnMap(name);
      focusBtn.append(
        el('span', 'punct-station-name', name),
        el('span', 'sample-size', st.n.toLocaleString('en')),
      );
      focusBtn.onclick = () => {
        if (!line) return;
        void opts.onFocusStation(line, name);
      };
      const ttBtn = el('button', 'punct-tt-btn');
      ttBtn.type = 'button';
      ttBtn.setAttribute('aria-label', s.stationTimetable(name));
      ttBtn.title = s.stationTimetable(name);
      ttBtn.appendChild(icon('chevron-right', 14));
      ttBtn.onclick = () => openTimetableForStation?.(name);
      titleRow.append(focusBtn, ttBtn);
      title.appendChild(titleRow);

      const share = el('td', 'punct-value');
      const shareInner = el('span', 'punct-share-cell');
      const mark = el('span', 'punct-swatch');
      mark.setAttribute('aria-hidden', 'true');
      mark.style.backgroundColor = punctualityColour(st.onTime);
      const pctSpan = el('span', 'punct-pct-val', `${formatOnTimePercent(st.onTime)}%`);
      shareInner.append(mark, pctSpan);
      share.appendChild(shareInner);

      row.append(
        title,
        share,
        el('td', 'punct-min-cell', `${formatMinutes(st.median, meta!.bucketEdges)} min`),
        el('td', 'punct-min-cell', `${formatMinutes(st.p90, meta!.bucketEdges)} min`),
      );
      if (name === target) {
        row.setAttribute('aria-current', 'true');
        row.tabIndex = -1;
        if (focusTarget) {
          if (host!.hidden) {
            row.dataset.pendingFocus = 'true';
          } else {
            requestAnimationFrame(() => {
              if (!row.isConnected || host!.hidden) return;
              row.scrollIntoView({ block: 'center' });
              row.focus({ preventScroll: true });
            });
          }
        }
      }
    }
  }

  function applySort(next: SortMode) {
    sortMode = next;
    worstBtn.classList.toggle('on', sortMode === 'worst');
    worstBtn.setAttribute('aria-pressed', String(sortMode === 'worst'));
    routeBtn.classList.toggle('on', sortMode === 'route');
    routeBtn.setAttribute('aria-pressed', String(sortMode === 'route'));
    if (sortMode === 'worst') {
      renderRows(worstStations, false);
      return;
    }
    if (routeStopsCache) {
      renderRows(routeOrder(score!, routeStopsCache, line?.name), false);
      return;
    }
    renderRows(routeOrder(score!, [], line?.name), false);
    if (line) {
      void opts.loadLineStations(line).then((stops) => {
        routeStopsCache = stops;
        if (sortMode === 'route' && tbody.isConnected) {
          renderRows(routeOrder(score!, stops, line.name), false);
        }
      });
    }
  }

  worstBtn.onclick = () => applySort('worst');
  routeBtn.onclick = () => applySort('route');

  renderRows(worstStations, true);
  section.append(secHead, table);
  host.appendChild(section);
}

function showDepartureSample(host: HTMLElement, sample: DepartureSample) {
  const s = t();
  const dates =
    sample.from === sample.to
      ? formatDate(sample.from)
      : `${formatDate(sample.from)} – ${formatDate(sample.to)}`;
  const pct = (sample.onTime / sample.predicted).toLocaleString('en', {
    style: 'percent',
    maximumFractionDigits: 1,
  });
  const explanation = s.sampleOnTime(sample.thresholdMin);
  const count =
    sample.scheduled === undefined
      ? s.samplePredictionCount(sample.predicted)
      : s.samplePredictionCoverage(sample.predicted, sample.scheduled);
  const head = el('div', 'punct-head');
  head.append(el('h3', '', s.samplePunctuality), el('span', 'punct-window', dates));
  const headline = el('div', 'punct-headline');
  headline.append(el('span', 'punct-pct', pct), el('span', 'punct-unit', explanation));
  const mins = (value: number) =>
    s.minutesLate(value.toLocaleString('en', { maximumFractionDigits: 1 }));
  const facts = el('dl', 'detail-meta punct-facts');
  facts.append(
    el('dt', '', s.sampleMedianDelay),
    el('dd', '', mins(sample.median)),
    el('dt', '', s.sampleP90Delay),
    el('dd', '', mins(sample.p90)),
  );
  const source = el('p', 'muted punct-sampled');
  source.innerHTML = s.sampleAttribution[sample.source];
  host.append(head, headline, el('p', 'punct-sub', count), facts, source);
  announce(`${inspectorTitle}. ${pct} ${explanation}. ${count}.`);
}

// ---------------------------------------------------------------------------
// Closure detail panel
// ---------------------------------------------------------------------------

function workClock(record: ClosureRecord, day: string, departure?: string) {
  const box = el('div', 'work-clock');
  const label = el('strong');
  const track = el('div', 'work-track');
  const input = el('input');
  input.type = 'range';
  input.min = '0';
  input.max = '1439';
  input.setAttribute('aria-label', 'Check planned work at a time');
  const output = el('output');
  const controls = el('details', 'work-check');
  controls.append(el('summary', '', 'Check another date or time'));
  const date = el('input', 'select');
  date.type = 'date';
  date.value = day;
  date.setAttribute('aria-label', 'Work date');
  const today = berlinDate(Date.now());
  const choices = el('div', 'work-days');
  const weekend = addDays(today, 5 - ((new Date(today).getUTCDay() + 6) % 7));
  for (const [name, value] of [
    ['Today', today],
    ['Tomorrow', addDays(today, 1)],
    ['Sat', weekend],
    ['Sun', addDays(weekend, 1)],
  ]) {
    const b = el('button', '', name);
    b.title = formatDate(value);
    b.onclick = () => {
      date.value = value;
      render();
    };
    choices.append(b);
  }
  const [h, m] = (departure || record.hours.slice(0, 5) || '12:00').split(':').map(Number);
  input.value = String(h * 60 + m);
  const render = () => {
    if (!date.value) date.value = day;
    const hours = date.value === day ? record.hours : record.futureHours?.get(date.value);
    const intervals = hours === undefined ? [] : workIntervals(hours);
    label.textContent =
      formatDate(date.value) +
      ' · ' +
      (intervals.length ? hours || 'All day' : 'Hours unavailable');
    track.replaceChildren();
    for (const [start, end] of intervals) {
      const bar = el('span');
      bar.style.left = start / 14.4 + '%';
      bar.style.width = (end - start) / 14.4 + '%';
      track.append(bar);
    }
    const min = Number(input.value);
    const cursor = el('i');
    cursor.style.left = min / 14.4 + '%';
    track.append(cursor);
    const time =
      String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
    input.setAttribute('aria-valuetext', time);
    output.textContent =
      time +
      ' · ' +
      (!intervals.length
        ? 'No schedule for this date'
        : intervals.some(([a, b]) => min >= a && min < b)
          ? 'Inside work window'
          : 'Outside work window');
  };
  date.onchange = render;
  input.oninput = render;
  render();
  controls.append(
    choices,
    date,
    input,
    output,
    el(
      'p',
      'snapshot',
      'Berlin time · Only this restriction. Train notices stay on ' + formatDate(day) + '.',
    ),
  );
  box.append(label, track, controls);
  return box;
}

export function renderClosurePanel(
  closure: ClosureRecord,
  handlers: {
    onClose: () => void;
    departures: Departure[];
    onTrace: (d: Departure | null) => void;
    chosen: Departure | null;
    alternatives: (d: Departure) => void;
    plan?: ServicePlan;
  },
) {
  inspectorClose = handlers.onClose;
  const key = `closure:${closure.id}:${handlers.departures.length}:${handlers.chosen ? handlers.departures.indexOf(handlers.chosen) : -1}`;
  if (key === shownKey) return;

  const s = t();
  const badge = el('span', `badge big hazard-badge effect-${closure.effect}`);
  badge.appendChild(icon('alert-triangle'));
  const day = closure.day || closureDay;
  const status = planStatus(day, closure.end);
  const expired = status === 'past';
  const effect = s.closureEffect[closure.effect];
  const heading = expired ? s.pastPlan(effect) : effect;
  const title = el('h2', 'detail-title', heading);
  const body = openInspector(closure.section || heading, [badge, title]);
  shownKey = key;
  body.appendChild(el('p', 'closure-section', closure.section));
  if (isDay(day)) body.append(workClock(closure, day, handlers.chosen?.train.departure));
  if (expired) body.appendChild(el('p', 'plan-expired', s.planExpired));
  const { departures, chosen, onTrace, plan } = handlers;
  if (plan && !chosen) {
    const card = el('section', 'service-plan');
    const heading = el('div', 'impact-head');
    heading.append(el('strong', '', plan.title));
    const route = plan.diversion;
    if (route) {
      card.style.setProperty('--route', route.colour);
      heading.append(el('strong', 'service-extra', '≈ +' + route.minutes + ' min'));
    }
    card.append(heading);
    if (route) {
      const key = el('div', 'impact-key');
      key.append(el('span', 'usual', 'Usual route'), el('span', 'rerouted', 'Diversion'));
      card.append(
        key,
        el(
          'p',
          '',
          'Long-distance trains run via ' +
            route.stops
              .slice(1, -1)
              .map((s) => s.name)
              .join(' and ') +
            '.',
        ),
        el(
          'p',
          'snapshot',
          'Approximate rail paths and planned extra time. Individual trains may differ.',
        ),
      );
    }
    card.append(el('p', '', plan.replacement));
    const link = el('a', '', plan.source + ' ↗');
    link.href = plan.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    card.append(link);
    body.append(card);
  }
  if (departures.length) {
    const list = el('div', 'train-impacts');
    const inferred = departures.some((d) => d.train.inferred);
    const overview = el('button', 'impact-overview', inferred ? 'Overview' : 'All departures');
    overview.onclick = () => onTrace(null);
    const head = el('div', 'impact-head');
    head.append(el('strong', '', (inferred ? 'Timetable · ' : 'Departures · ') + formatDate(day)));
    if (chosen) head.append(overview);
    list.append(head);
    if (inferred)
      list.append(
        el(
          'p',
          'snapshot',
          'Possible diversions inferred from scheduled stops and paths. Sample departures only.',
        ),
      );
    for (const d of departures) {
      const row = el('button', 'impact-row');
      row.classList.toggle('bus-impact', d.train.change.kind === 'bus');
      const badge = el('span', 'badge', d.line.ref);
      badge.style.background = d.line.colour;
      badge.style.color = textOn(d.line.colour);
      row.setAttribute('aria-pressed', String(chosen === d));
      row.append(badge, el('span', '', d.train.departure), el('strong', '', impactText(d.train)));
      if (d.train.inferred)
        row.append(el('span', 'train-endpoints', d.train.endpoints?.join(' → ')));
      row.onclick = () => onTrace(d);
      list.append(row);
    }
    if (chosen) {
      const { train, line } = chosen;
      const detail = el('div', 'impact-info');
      detail.setAttribute('aria-live', 'polite');
      detail.style.setProperty('--route', line.colour);
      if (train.change.kind === 'rerouted' || train.change.kind === 'bus') {
        const key = el('div', 'impact-key');
        key.append(el('span', 'usual', 'Usual route'));
        if (train.change.path)
          key.append(el('span', train.change.kind, train.change.kind === 'bus' ? 'Bus' : 'Detour'));
        detail.append(key);
      }
      detail.append(el('p', 'impact-detail', impactDetail(train)));
      if (train.calls?.length && train.change.kind !== 'cancelled') {
        const table = el('table', 'impact-calls');
        const header = table.createTHead().insertRow();
        for (const name of ['Time', 'Stop', 'Planned extra', 'Live delay'])
          header.append(el('th', '', name));
        const rows = table.createTBody();
        for (const c of train.calls) {
          const row = rows.insertRow();
          for (const value of [
            c.time,
            c.name,
            '+' + c.extra + ' min',
            c.live === undefined ? '—' : (c.live > 0 ? '+' : '') + c.live + ' min',
          ])
            row.insertCell().textContent = value;
        }
        detail.append(
          table,
          el('p', 'snapshot', 'Live delay is relative to the revised schedule. — unavailable.'),
        );
      }
      if (train.inferred) {
        const source = el('a', 'snapshot', train.source + ' ↗');
        source.href = 'https://gtfs.de/en/feeds/';
        source.target = '_blank';
        source.rel = 'noopener noreferrer';
        const licence = el('a', 'snapshot', 'CC BY 4.0 · adapted');
        licence.href = 'https://creativecommons.org/licenses/by/4.0/';
        licence.target = '_blank';
        licence.rel = 'noopener noreferrer';
        detail.append(source, el('br'), licence, el('br'));
      } else detail.append(el('p', 'snapshot', train.source));
      if (train.endpoints && isDay(closure.day)) {
        const button = el('button', 'impact-overview', 'Find alternatives →');
        button.onclick = () => handlers.alternatives(chosen);
        detail.append(button);
      }
      list.append(detail);
    }
    body.append(list);
  }
  body.appendChild(closureSpan(closure, day, status === 'current'));
  body.appendChild(el('p', 'snapshot', day ? s.closureAsOf(formatDate(day)) : s.undatedPlan));
  const matched = opts.registry.lines.filter(
    (l) => closure.serviceIds.includes(l.id) && !departures.some((d) => d.line.id === l.id),
  );
  if (matched.length) {
    body.append(
      el('h3', '', 'Lines sharing track'),
      el(
        'p',
        'snapshot',
        plan || departures.length
          ? 'Check individual departures in the timetable.'
          : 'Train changes unknown. Select a line to check its timetable.',
      ),
    );
    for (const l of matched) body.append(lineRow(l));
  } else if (!departures.length && !plan) {
    body.append(el('p', 'impact-detail', s.noTrainChanges));
  }
  const rows: [string, string][] = [
    [s.closureWorks, closure.works || '\u2014'],
    [s.closureLine, closure.routes || '\u2014'],
  ];
  // Which track only where there is a choice. A full closure takes both by
  // definition, and a restriction inside one station is not about a running
  // direction at all - stating it there is noise dressed as detail.
  if (!closure.point && closure.effect !== 'closed') {
    rows.push([s.closureTrack, s.closureDirection[closure.direction]]);
  }
  rows.push([day ? formatDate(day) : s.closureHours, closure.hours || s.closureAllDay]);
  body.appendChild(metaDisclosure(rows));

  const history = closureHistory(closure);
  const links = closureLinks(closure);
  if (expired) body.append(links, history);
  else body.append(history, links);
}

/**
 * How long the possession runs, and how much of it is left.
 *
 * The block that answers the question the overlay could not: a weekend
 * possession and a four-month one draw as the same kind of thing on a map, and
 * the only way to tell which one you had clicked was to subtract two dates
 * yourself. The bar is measured against the day the tiles describe rather than
 * the reader's clock, for the same reason the sidebar states that day at all -
 * one clock for the whole overlay, so the bar can never say "finished" about
 * something the map is still drawing.
 *
 * A bar is only drawn once there is enough of it to read. Under a week it is
 * three fat blocks that say less than the dates either side of it, so those
 * dates are all a short possession gets.
 */
const BAR_MIN_DAYS = 7;

function closureSpan(closure: ClosureRecord, day: string, current: boolean): HTMLElement {
  const s = t();
  const box = el('div', `closure-span band-${closure.band}`);
  const progress = progressOn(closure, day);

  const head = el('div', 'span-head');
  head.appendChild(el('span', 'span-length', s.closureSpan(closure.days)));
  if (progress && current) {
    head.appendChild(
      el('span', 'span-left', progress.left ? s.closureLeft(progress.left) : s.closureEndsToday),
    );
  }
  box.appendChild(head);

  if (progress && progress.total >= BAR_MIN_DAYS) {
    const bar = el('div', 'span-bar');
    const pct = (v: number) => `${(Math.min(1, Math.max(0, v)) * 100).toFixed(1)}%`;

    // The stretch first, so the elapsed fill and the tick paint over it: it is
    // background about the plan, not a third thing competing for the eye.
    if (progress.firstEndThrough !== null) {
      const added = el('div', 'span-added');
      added.style.left = pct(progress.firstEndThrough);
      added.title = s.closureFirstEndTick(formatDate(closure.firstEnd));
      bar.appendChild(added);
      const tick = el('div', 'span-tick');
      tick.style.left = pct(progress.firstEndThrough);
      bar.appendChild(tick);
    }
    const gone = el('div', 'span-gone');
    gone.style.width = pct(progress.through);
    bar.appendChild(gone);

    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', s.closureThrough(progress.gone, progress.total));
    box.appendChild(bar);
  }

  // The two dates read as the ends of the bar above them and carry no visible
  // labels for it; a reader who cannot see the bar gets the labels instead.
  const ends = el('div', 'span-ends');
  const from = el('span', '', formatDate(closure.begin));
  from.setAttribute('aria-label', `${s.closureFrom} ${formatDate(closure.begin)}`);
  const until = el('span', '', formatDate(closure.end));
  until.setAttribute('aria-label', `${s.closureUntil} ${formatDate(closure.end)}`);
  ends.append(from, until);
  box.appendChild(ends);
  return box;
}

/**
 * Where to read DB's own account of the work.
 *
 * Two links and a caveat, because a per-possession link does not exist: DB
 * InfraGO's own map puts nothing in its URL, and the feed carries no reference
 * beyond the fields already on this panel. The search is offered as a search -
 * it matches the prose on project pages, so it will sometimes turn up works
 * that merely mention the place - and the register is credited as the source
 * this record came from rather than as a page about it.
 */
function closureLinks(closure: ClosureRecord): HTMLElement {
  const s = t();
  const box = el('div', 'closure-links');
  const more = el('details');
  more.append(el('summary', '', s.closureOfficial));

  const list = el('ul', 'closure-link-list');
  const link = (href: string, text: string) => {
    const a = el('a', '', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const li = el('li');
    li.appendChild(a);
    return li;
  };
  list.append(link('https://strecken-info.de', s.closureRegister));
  const projects = el('ul', 'closure-link-list');
  projects.append(link(projectSearchUrl(closure), s.closureProjectSearch));
  more.append(projects, el('p', 'muted small', s.closureProjectNote));
  box.append(list, more);
  return box;
}

/**
 * What our own log knows about this closure.
 *
 * There is no upstream archive to read - DB publishes the plan as it stands and
 * nothing before it - so this is the record the nightly job has kept since it
 * first ran, and it says so when it has nothing. The interesting case is a
 * possession whose end date has moved: that is the fact no snapshot of the
 * current plan can tell you, and the reason the log exists at all.
 */
function closureHistory(closure: ClosureRecord): HTMLElement {
  const s = t();
  const box = el('details', 'closure-history');
  const revisions = Math.max(closure.extended, closure.moves.length);
  box.appendChild(
    el(
      'summary',
      '',
      revisions ? `${s.closureHistory} (${s.closureExtended(revisions)})` : s.closureHistory,
    ),
  );

  if (!closure.since) {
    box.appendChild(el('p', 'muted small', s.closureNoHistory));
    return box;
  }

  const list = el('ul', 'closure-log');
  list.appendChild(el('li', '', `${s.closureSince} ${formatDate(closure.since)}`));

  // Where the moves themselves are on the tile these two would only restate,
  // less precisely, what the list below says - so they are the fallback for a
  // tile built before the moves were carried, not a summary of them.
  const moved = endMoved(closure);
  if (!closure.moves.length) {
    if (moved === 'later') {
      list.appendChild(el('li', 'moved-later', s.closureMovedLater(formatDate(closure.firstEnd))));
    } else if (moved === 'earlier') {
      list.appendChild(el('li', '', s.closureMovedEarlier(formatDate(closure.firstEnd))));
    }
  }
  box.appendChild(list);
  box.appendChild(closureMoves(closure));
  return box;
}

/**
 * Each time the end date moved, in the order it moved.
 *
 * "Rescheduled 3 times" is a count, and a count of a possession being pushed
 * back is the least interesting form of the fact: it cannot say whether that
 * was three weeks or three months, nor whether the moves are getting bigger -
 * which is what tells a reader whether to believe the date now on the panel.
 * Each move is a row, and the net is stated once at the end so the headline is
 * not something the reader has to add up.
 *
 * The dates are the days our log noticed, not the days DB decided: nothing
 * upstream publishes the second, and labelling one as the other would invent a
 * record. That is why the row leads with the dates that moved rather than with
 * when it happened.
 */
function closureMoves(closure: ClosureRecord): HTMLElement {
  const s = t();
  const box = el('div', 'closure-moves');
  if (!closure.moves.length) return box;

  box.appendChild(el('h4', 'punct-sub', s.closureMoves));
  const list = el('ol', 'closure-move-list');
  for (const m of closure.moves) {
    const later = m.delta > 0;
    const row = el(
      'li',
      later ? 'moved-later' : '',
      later
        ? s.closureMoveLater(formatDate(m.was), formatDate(m.now), m.delta)
        : s.closureMoveEarlier(formatDate(m.was), formatDate(m.now), -m.delta),
    );
    row.title = formatDate(m.logged);
    list.appendChild(row);
  }
  box.appendChild(list);

  // The net against the *first* end we ever recorded, not the sum of the moves:
  // the two differ once a possession has been pushed back and then pulled
  // forward again, and the one a reader means by "how much longer" is the
  // distance from where it started.
  const net = spanDays(closure.firstEnd, closure.end) - 1;
  if (net > 0) box.appendChild(el('p', 'muted small', s.closureNetLater(net)));
  if (closure.moves.length >= MAX_MOVES) {
    box.appendChild(el('p', 'muted small', s.closureMovesTruncated));
  }
  return box;
}

/** "2026-07" as the month a rider reads, not as a key. */
function formatMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function setStatus(message: string) {
  const node = document.getElementById('status');
  if (!node) return;
  node.textContent = message;
  node.classList.add('show');
  window.setTimeout(() => node.classList.remove('show'), 2400);
}

// ---------------------------------------------------------------------------
// Station panel
// ---------------------------------------------------------------------------

export interface StationHandlers {
  onClose: () => void;
  /** "Directions from/to here": hand this end to the planner. */
  onDirections: (dir: 'from' | 'to', station: StationRecord) => void;
  /**
   * Fill the board. main.ts owns the request, its abort generation and its
   * late-response guards; this only provides the container and the frame around
   * it.
   */
  loadDepartures: (container: HTMLElement) => void;
  /** Optional DB StaDa/FaSta station metadata and live lift/escalator outages. */
  loadFacilities?: (container: HTMLElement) => void;
}

/** Populate the station facilities & live lift/escalator outage block. */
export function renderStationFacilities(container: HTMLElement, data: StationFacilities): void {
  const s = t().stationFacilities;
  const parts: HTMLElement[] = [];

  const outages = data.facilities?.outages ?? [];
  if (outages.length) {
    const box = el('details', 'facility-outages');
    const summary = el('summary', 'facility-outages-summary', s.outageHeading(outages.length));
    box.appendChild(summary);

    const list = el('ul', 'facility-outage-list');
    for (const o of outages) {
      const li = el('li', 'facility-outage-item');
      const kind = el(
        'span',
        'facility-outage-kind',
        o.type === 'elevator' ? s.elevator : s.escalator,
      );
      li.appendChild(kind);
      if (o.description) {
        const desc = el('span', 'facility-outage-desc', o.description);
        desc.lang = 'de';
        li.appendChild(desc);
      }
      if (o.state === 'unknown') {
        li.appendChild(el('span', 'muted small', ` (${s.statusUnknown})`));
      }
      if (o.explanation) {
        const exp = el('span', 'facility-outage-note muted small', o.explanation);
        exp.lang = 'de';
        li.appendChild(exp);
      }
      list.appendChild(li);
    }
    box.appendChild(list);
    parts.push(box);
  }

  const tags: string[] = [];
  if (data.steplessAccess === 'yes') tags.push(s.steplessYes);
  else if (data.steplessAccess === 'partial') tags.push(s.steplessPartial);
  else if (data.steplessAccess === 'no') tags.push(s.steplessNo);

  if (data.facilities && outages.length === 0) {
    const total = data.facilities.elevatorsTotal + data.facilities.escalatorsTotal;
    if (total > 0) tags.push(s.allLiftsWorking(total));
  }
  if (data.bicycleParking) tags.push(s.bicycleParking);
  if (data.lockers) tags.push(s.lockers);
  if (data.wifi) tags.push(s.wifi);

  if (tags.length) {
    const strip = el('ul', 'facility-tags');
    for (const label of tags) strip.appendChild(el('li', 'facility-tag', label));
    parts.push(strip);
  }

  if (!parts.length) {
    container.hidden = true;
    return;
  }

  markStationFacilitiesUsed();
  container.replaceChildren(...parts);
  container.hidden = false;
}

export interface StationServicePosition {
  lineId: string;
  expanded: boolean;
  scrollTop: number;
}

export function stationServicePosition(lineId: string): StationServicePosition {
  const body = document.querySelector<HTMLElement>('#detail .inspector-body');
  return {
    lineId,
    expanded: body?.querySelector<HTMLDetailsElement>('.pop-lines .more-services')?.open ?? false,
    scrollTop: body?.scrollTop ?? 0,
  };
}

export function restoreStationServicePosition(position: StationServicePosition): void {
  const body = document.querySelector<HTMLElement>('#detail .inspector-body');
  if (!body) return;
  // The row being returned to lives behind the lines tab.
  body.querySelector<HTMLButtonElement>('#station-lines')?.click();
  const more = body.querySelector<HTMLDetailsElement>('.pop-lines .more-services');
  if (more) more.open = position.expanded;
  body.scrollTop = position.scrollTop;
  const row = Array.from(body.querySelectorAll<HTMLButtonElement>('.pop-lines [data-line]')).find(
    (button) => button.dataset.line === position.lineId,
  );
  if (row?.getClientRects().length) {
    row.focus({ preventScroll: true });
    const bounds = row.getBoundingClientRect();
    const viewport = body.getBoundingClientRect();
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
      row.scrollIntoView({ block: 'nearest' });
    }
  }
}

/**
 * The inspector for a station.
 *
 * Identity first, then what serves it, then what is about to leave it. The
 * departure board is the evidence and states its own loading, empty and error
 * cases; the station's own codes are metadata and fold away. Line badges are
 * the same buttons the map has always opened a line from, and the two action
 * buttons are the reason the planner lives inside the map rather than beside
 * it.
 *
 * Every piece of text here is inserted as text, not markup: the name is an OSM
 * tag and the departures come from an external API, so neither is trusted to be
 * HTML.
 */
export function renderStationPanel(station: StationRecord, handlers: StationHandlers) {
  inspectorClose = handlers.onClose;
  // A station with no id is keyed by where it is as well as what it is called:
  // two places can share a name, and reusing one's board under the other's
  // heading would be evidence for the wrong station.
  const key = station.id
    ? `station:${station.id}`
    : `station:${station.name}@${station.at[0]},${station.at[1]}`;
  if (key === shownKey) return;

  const s = t();
  const title = el('h2', 'detail-title', station.name);
  const body = openInspector(station.name, [title]);
  shownKey = key;

  const services = el('div', 'pop-lines');
  if (station.lines.length) {
    const more = el('details', 'more-services');
    const limit = 3;
    if (station.lines.length > limit)
      more.appendChild(el('summary', '', s.moreMatches(station.lines.length - limit)));
    station.lines.forEach((line, i) => {
      const row = lineRow(line, station.name);
      (i < limit ? services : more).appendChild(row);
    });
    if (station.lines.length > limit) services.appendChild(more);
  } else services.appendChild(el('p', 'muted', s.noLinesInView));

  const actions = el('div', 'pop-actions');
  const action = (dir: 'from' | 'to', label: string) => {
    const b = el('button', 'pop-action', label);
    b.type = 'button';
    b.onclick = () => handlers.onDirections(dir, station);
    return b;
  };
  actions.append(action('from', s.planDirectionsFrom), action('to', s.planDirectionsTo));
  body.appendChild(actions);

  const facilities = el('div', 'station-facilities');
  facilities.hidden = true;
  body.appendChild(facilities);
  handlers.loadFacilities?.(facilities);

  const lines = el('div', 'station-lines');
  lines.append(
    el('h3', 'pop-lines-label', s.lineCount(station.lines.length)),
    el('p', 'station-note'),
    services,
  );

  // A station with no resolved stopId has no board to show, except standalone
  // bus stops whose Transitous stopId is resolved lazily on click.
  const canLoadDepartures =
    Boolean(station.stopId) ||
    (station.lines.length > 0 && station.lines.every((l) => isBusMode(l.mode)));
  if (canLoadDepartures) {
    const departures = el('div', 'station-departures');
    const live = el('div', 'pop-live');
    const note = el('p', 'departure-note');
    note.hidden = true;
    departures.append(note, live);
    const tabs = segmentedTabs({
      idPrefix: 'station',
      label: s.stationSections,
      keys: ['departures', 'lines'],
      names: { departures: s.stationDeparturesTab, lines: s.stationLinesTab },
      panels: { departures, lines },
      onPick: () => {},
    });
    // Every station opens on its next trains.
    tabs.show('departures');
    body.append(tabs.bar, departures, lines);
    handlers.loadDepartures(live);
  } else body.appendChild(lines);
  updateStationNote();

  const rows: [string, string][] = [];
  if (station.uicRef) rows.push([s.uicRef, station.uicRef]);
  if (station.stopId) rows.push([s.stopRef, station.stopId]);
  if (rows.length) body.appendChild(metaDisclosure(rows));
}
