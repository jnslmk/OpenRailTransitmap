type Pixel = [number, number];
export type ScreenBox = [left: number, top: number, right: number, bottom: number];

interface TrainLabel {
  id: string;
  at: Pixel;
  width: number;
  attached: boolean;
}

export interface LabelPlacement extends TrainLabel {
  center: Pixel;
  offset: Pixel;
}

export const CAPSULE_RISE = 18;
const HALF_HEIGHT = 13;
const GAP = 3;
const ANCHOR_CLEARANCE = 4;

function boxAt([x, y]: Pixel, width: number): ScreenBox {
  return [x - width / 2, y - HALF_HEIGHT, x + width / 2, y + HALF_HEIGHT];
}

function overlap(a: ScreenBox, b: ScreenBox): boolean {
  return a[0] < b[2] + GAP && a[2] > b[0] - GAP && a[1] < b[3] + GAP && a[3] > b[1] - GAP;
}

function leaderHitsBox([x, y]: Pixel, end: Pixel, box: ScreenBox): boolean {
  let enter = 0;
  let exit = 1;
  const clip = (start: number, finish: number, low: number, high: number) => {
    const delta = finish - start;
    if (!delta) return start >= low && start <= high;
    const a = (low - start) / delta;
    const b = (high - start) / delta;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    return enter <= exit;
  };
  return clip(x, end[0], box[0], box[2]) && clip(y, end[1], box[1], box[3]);
}

function crosses(a: Pixel, b: Pixel, c: Pixel, d: Pixel): boolean {
  const side = (u: Pixel, v: Pixel, p: Pixel) =>
    (v[0] - u[0]) * (p[1] - u[1]) - (v[1] - u[1]) * (p[0] - u[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

/** Place in screen pixels. Keep the last offset while the default is occupied
 * so moving trains do not switch label sides as they pass one another. */
export function placeTrainLabels(
  labels: TrainLabel[],
  [width, height]: Pixel,
  previous: ReadonlyMap<string, Pixel>,
  controls: ScreenBox[] = [],
): LabelPlacement[] {
  const placed: (LabelPlacement & { box: ScreenBox })[] = [];
  const sorted = [...labels].sort((a, b) => a.id.localeCompare(b.id));
  for (const label of sorted) {
    const insetX = label.width / 2 + GAP;
    const insetY = HALF_HEIGHT + GAP;
    if (2 * insetX > width || 2 * insetY > height) continue;
    const step = Math.max(22, Math.ceil(label.width / 2) + GAP);
    const offsets: Pixel[] = [];
    for (const y of [0, 2 * CAPSULE_RISE, -29, 2 * CAPSULE_RISE + 29, -58]) {
      for (const x of [0, -step, step, -2 * step, 2 * step]) offsets.push([x, y]);
    }
    const remembered = previous.get(label.id);
    if (remembered) offsets.splice(1, 0, remembered);

    let fallback: (LabelPlacement & { box: ScreenBox }) | undefined;
    for (const [dx, dy] of offsets) {
      const center: Pixel = [
        Math.max(insetX, Math.min(width - insetX, label.at[0] + dx)),
        Math.max(insetY, Math.min(height - insetY, label.at[1] - CAPSULE_RISE + dy)),
      ];
      const box = boxAt(center, label.width);
      if (controls.some((control) => overlap(box, control))) continue;
      if (labels.some(({ at, attached }) => attached && overlap(box, [at[0], at[1], at[0], at[1]])))
        continue;
      if (
        label.attached &&
        labels.some(
          ({ at: [x, y], attached }) =>
            attached &&
            Math.hypot(x - label.at[0], y - label.at[1]) > 2 * ANCHOR_CLEARANCE &&
            leaderHitsBox(label.at, center, [
              x - ANCHOR_CLEARANCE,
              y - ANCHOR_CLEARANCE,
              x + ANCHOR_CLEARANCE,
              y + ANCHOR_CLEARANCE,
            ]),
        )
      )
        continue;
      if (placed.some((other) => overlap(box, other.box))) continue;
      const candidate = {
        ...label,
        center,
        offset: [center[0] - label.at[0], center[1] - label.at[1] + CAPSULE_RISE] as Pixel,
        box,
      };
      // At the edge of a viewport, short leaders can be forced to cross.
      // Preserve readable capsules and their fixed anchors in that case.
      fallback ??= candidate;
      if (
        placed.some(
          (other) =>
            (label.attached && leaderHitsBox(label.at, center, other.box)) ||
            (other.attached && leaderHitsBox(other.at, other.center, box)) ||
            (label.attached && other.attached && crosses(label.at, center, other.at, other.center)),
        )
      )
        continue;
      fallback = candidate;
      break;
    }
    if (fallback) placed.push(fallback);
  }
  return placed;
}
