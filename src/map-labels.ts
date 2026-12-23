/** Where the boxed labels of the alternative journeys go on the map. No DOM here. */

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

const GAP = 8;

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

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
