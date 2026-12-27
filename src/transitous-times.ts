export interface RawDepartureTimes {
  scheduledDeparture?: string;
  departure?: string;
  departureTimestampReason?: string;
}

export function toDate(iso: string | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function decodeDepartureTimes(
  raw: RawDepartureTimes,
  scheduledFallback?: string,
): { scheduled: Date | null; actual: Date | null; departureObserved?: true } {
  const scheduled = toDate(raw.scheduledDeparture) ?? toDate(scheduledFallback);
  const reported = toDate(raw.departure);
  return {
    scheduled,
    actual: reported ?? scheduled,
    ...(reported && raw.departureTimestampReason === 'OBSERVED' ? { departureObserved: true } : {}),
  };
}
