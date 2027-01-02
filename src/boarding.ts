/**
 * What a rail leg says about boarding with a bike or a wheelchair.
 *
 * This is deliberately a reading of the sources Everyline already has, not a
 * new feed: MOTIS's collapsed boarding flags and IRIS's explicit train notes.
 * It keeps what the sources say apart instead of folding it into one verdict:
 *
 * - availability and accessibility (bikes, wheelchair, reservation);
 * - explicit conditions attached to the train (bike restrictions, boarding not
 *   guaranteed);
 * - explicit equipment notes (multi-purpose area, boarding aid, accessible
 *   facilities/toilet) - not proof that boarding is impossible or possible;
 * - every other note, left for the general leg note.
 *
 * Missing and conflicting fields stay unknown. MOTIS's `bikesAllowed: true`
 * and an IRIS "no bicycles" note disagree, so bikes become unknown with the
 * conflict flagged rather than picking a winner. `wheelchairAccessible` is
 * only true where the feed explicitly marked it; `NOT_ACCESSIBLE` means "not
 * stated". Coach order, sectors and exact wheelchair spaces need an authorised
 * vehicle-sequence source and are intentionally absent.
 */

import type { Leg, LegPlace, ReservationStatus } from './routing.ts';

const BOARDING_MODES = new Set([
  'HIGHSPEED_RAIL',
  'LONG_DISTANCE',
  'NIGHT_RAIL',
  'REGIONAL_FAST_RAIL',
  'REGIONAL_RAIL',
  'SUBURBAN',
  'METRO',
  'SUBWAY',
  'RAIL',
]);

/** IRIS quality codes that state a boarding condition explicitly. */
const CONDITION_NOTES = new Set(['91', '92', '96']);
/** IRIS quality codes that name equipment on the train, not a boarding verdict. */
const EQUIPMENT_NOTES = new Set(['79', '83', '93', '95']);
const BIKE_RESTRICTION_NOTES = new Set(['91', '92']);

export type BikesAvailability = 'yes' | 'no' | 'unknown';
export type WheelchairAvailability = 'yes' | 'unknown';
export type BoardingReservation = Exclude<ReservationStatus, null> | 'unknown';

export interface BoardingDetails {
  bikes: { status: BikesAvailability; conflict: boolean };
  wheelchair: { status: WheelchairAvailability };
  reservation: BoardingReservation;
  /** Note codes shown as explicit conditions, in feed order. */
  conditions: string[];
  /** Note codes shown as explicit equipment, in feed order. */
  equipment: string[];
  /** Notes that are not boarding-specific and stay in the general leg note. */
  otherNotes: string[];
}

/** Details for a rail leg, or null for modes this model does not cover. */
export function boardingDetails(
  leg: Pick<Leg, 'mode' | 'bikesAllowed' | 'wheelchairAccessible' | 'reservation' | 'notes'>,
): BoardingDetails | null {
  if (!BOARDING_MODES.has(leg.mode)) return null;
  const notes = [...new Set(leg.notes ?? [])];
  const bikeRestricted = notes.some((note) => BIKE_RESTRICTION_NOTES.has(note));
  const conflict = leg.bikesAllowed === true && bikeRestricted;
  const bikes: BikesAvailability = conflict
    ? 'unknown'
    : bikeRestricted
      ? 'no'
      : leg.bikesAllowed === true
        ? 'yes'
        : 'unknown';
  return {
    bikes: { status: bikes, conflict },
    wheelchair: { status: leg.wheelchairAccessible === true ? 'yes' : 'unknown' },
    reservation: leg.reservation ?? 'unknown',
    conditions: notes.filter((note) => CONDITION_NOTES.has(note)),
    equipment: notes.filter((note) => EQUIPMENT_NOTES.has(note)),
    otherNotes: notes.filter((note) => !CONDITION_NOTES.has(note) && !EQUIPMENT_NOTES.has(note)),
  };
}

/** Whether an IRIS note restricts bikes on the train. */
export function isBikeRestrictionNote(note: string): boolean {
  return BIKE_RESTRICTION_NOTES.has(note);
}

/** Whether a stop can be handed to bahn.de for a per-leg check. */
export function isGermanStop(place: Pick<LegPlace, 'stopId' | 'tz'>): boolean {
  return (
    place.stopId?.startsWith('de-') === true ||
    place.stopId?.startsWith('de_') === true ||
    place.tz === 'Europe/Berlin'
  );
}
