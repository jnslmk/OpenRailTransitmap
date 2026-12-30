/** Screen-space placement for journey map markers and labels. */

import { approxMetres } from './itinerary.ts';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LabelRequest {
  /** Screen points on the route the label may name, best first. */
  points: { x: number; y: number }[];
  width: number;
  height: number;
}

export interface LabelSpot {
  point: number;
  /** From the point to the label's centre, in pixels. */
  offset: [number, number];
}

export interface NamedPoint {
  name: string;
  at: [number, number];
}

type ScreenPoint = { x: number; y: number };

/**
 * Keep intermediate stops a readable distance apart in CSS pixels. The caller
 * supplies stops in priority order, with endpoints and transfers reserved first.
 */
export function spacedJourneyStops(
  stops: readonly ScreenPoint[],
  anchors: readonly ScreenPoint[],
): Set<ScreenPoint> {
  const kept: ScreenPoint[] = [];
  const within = (a: ScreenPoint, b: ScreenPoint, distance: number) =>
    (a.x - b.x) ** 2 + (a.y - b.y) ** 2 < distance ** 2;
  for (const stop of stops) {
    if (anchors.some((anchor) => within(stop, anchor, 28))) continue;
    if (kept.some((other) => within(stop, other, 24))) continue;
    kept.push(stop);
  }
  return new Set(kept);
}

const GAP = 8;

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

function placeStem(name: string): string {
  return name
    .toLocaleLowerCase('de')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\/.*$/, ' ')
    .replace(/\b(hauptbahnhof|hbf|bahnhof|bf|zob|am main)\b/g, ' ')
    .replace(/[-–—]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function samePlaceStem(stopName: string, cityName: string): boolean {
  const stop = placeStem(stopName);
  const city = placeStem(cityName);
  if (!stop || !city) return false;
  return stop === city || stop.startsWith(`${city} `) || city.startsWith(`${stop} `);
}

/**
 * Exact basemap city/town names that collide with a labeled journey stop in
 * Plan mode (either because their centre sits right beside the stop or because
 * their base name matches within the same city area, e.g. `Oldenburg` under
 * `Oldenburg(Oldb)Hbf` without hiding `Oldenburg in Holstein` far away).
 */
export function suppressedCityNames(
  stops: readonly NamedPoint[],
  places: readonly NamedPoint[],
  closeDistanceM = 2500,
  sameNameDistanceM = 6000,
): string[] {
  const hidden = new Set<string>();
  for (const place of places) {
    if (!place.name) continue;
    for (const stop of stops) {
      const dist = approxMetres(stop.at, place.at);
      if (
        dist <= closeDistanceM ||
        (dist <= sameNameDistanceM && samePlaceStem(stop.name, place.name))
      ) {
        hidden.add(place.name);
        break;
      }
    }
  }
  return [...hidden].sort();
}

/**
 * Each label beside one of its points, clear of the labels before it, of the
 * obstacles and of the map's edges. `avoid` is what a label should not cover if
 * it can help it, the drawn route above all. One with no room is left out: the
 * list beside the map still offers that journey.
 */
export function placeLabels(
  requests: readonly LabelRequest[],
  view: { width: number; height: number },
  obstacles: readonly Box[],
  avoid: readonly Box[] = [],
): (LabelSpot | null)[] {
  const taken = [...obstacles];
  return requests.map(({ points, width, height }) => {
    const offsets = [GAP, GAP * 5].flatMap((gap): [number, number][] => {
      const dx = width / 2 + gap;
      const dy = height / 2 + gap;
      return [
        [dx, 0],
        [-dx, 0],
        [0, -dy],
        [0, dy],
      ];
    });
    for (const soft of [avoid, []]) {
      for (const [point, { x, y }] of points.entries()) {
        for (const offset of offsets) {
          const left = x + offset[0] - width / 2;
          const top = y + offset[1] - height / 2;
          const box = { left, top, right: left + width, bottom: top + height };
          if (left < 0 || top < 0 || box.right > view.width || box.bottom > view.height) continue;
          if (taken.some((other) => overlaps(box, other))) continue;
          if (soft.some((other) => overlaps(box, other))) continue;
          taken.push(box);
          return { point, offset };
        }
      }
    }
    return null;
  });
}
