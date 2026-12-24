/**
 * Deutsche Bahn's word on one train of the map, asked for when it is tapped.
 *
 * Not for all of them: IRIS answers by station, and a view of the Ruhr has some
 * 180 stations to ask every minute. One train is a few requests.
 */

import { lateMinutes, disruptionsOf, expectedAt } from './db-live.ts';
import { lookUpTrain, nameAt, platformMoved } from './iris.ts';
import { badgeOf } from './routing.ts';
import type { TrainPosition } from './train-positions.ts';

/** How the train runs at the stop it is heading for or waiting at. */
export interface TrainWord {
  cancelled: boolean;
  /** Epoch milliseconds; null where DB has not said when. */
  expected: number | null;
  /** Whole minutes behind the timetable, never below zero. */
  late: number;
  platform: string | null;
  /** Where it was planned to stop, if that is somewhere else. */
  platformWas: string | null;
  /** Why it is late or cancelled, as keys of `trainNotes` in `strings.ts`. */
  notes: string[];
}

/**
 * The number behind a label: `ICE 570`, `RB38 (14438)`. The one in `RE60` is the
 * line's, and a train without a number of its own is found by line, minute and way.
 */
export function labelNumber({ label, mode }: Pick<TrainPosition, 'label' | 'mode'>): string | null {
  const digits =
    /\((\d+)\)\s*$/.exec(label) ?? (mode === 'longdistance' ? /^[A-Z]+ (\d+)$/.exec(label) : null);
  return digits?.[1].replace(/^0+/, '') || null;
}

export async function askAboutTrain(train: TrainPosition): Promise<TrainWord | null> {
  const waiting = train.kind === 'dwell';
  const { at } = waiting ? train.fromStop : train.toStop;
  const { at: beyond } = waiting ? train.toStop : train.fromStop;
  if (train.mode === 'tram' || !at) return null;
  const mapName = beyond && (await nameAt(beyond[0], beyond[1]));
  const planned = new Date(train.nextPlanned);
  const found = await lookUpTrain(
    { name: train.to, lon: at[0], lat: at[1] },
    waiting ? 'dp' : 'ar',
    {
      line: badgeOf(train.label),
      number: labelNumber(train),
      at: planned,
      towards: [train.beyond, ...(mapName ? [mapName] : [])],
    },
  );
  if (found?.kind !== 'live') return null;
  const { event } = found;
  const expected = expectedAt(event, planned);
  const late = Math.max(0, lateMinutes(planned, expected));
  const was = event.plannedPlatform;
  return {
    cancelled: event.cancelled,
    expected: event.cancelled ? null : (expected?.getTime() ?? (event.live ? +planned : null)),
    late,
    platform: event.platform,
    platformWas: event.platform && was && platformMoved(event.platform, was) ? was : null,
    notes:
      late || event.cancelled
        ? [
            ...(event.reason ? [event.reason] : []),
            ...disruptionsOf(found.train, event.planned ?? ''),
          ]
        : [],
  };
}
