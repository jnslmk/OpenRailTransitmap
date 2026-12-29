import type { GeolocateControl, Map } from 'maplibre-gl';

type CompassEvent = Pick<DeviceOrientationEvent, 'alpha' | 'beta' | 'gamma' | 'absolute'> & {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
};

function isHeading(value: unknown): value is number {
  return typeof value === 'number' && value >= 0 && value <= 360;
}

export function compassHeading(event: CompassEvent, screenAngle: number): number | null {
  if (isHeading(event.webkitCompassHeading) && (event.webkitCompassAccuracy ?? 0) >= 0) {
    return event.webkitCompassHeading + screenAngle;
  }
  if (!event.absolute || !isHeading(event.alpha)) return null;

  // Project the top edge of the display onto the ground before applying yaw.
  const radians = Math.PI / 180;
  const beta = (event.beta ?? 0) * radians;
  const gamma = (event.gamma ?? 0) * radians;
  const angle = screenAngle * radians;
  const east = Math.sin(angle) * Math.cos(gamma);
  const north =
    Math.cos(angle) * Math.cos(beta) + Math.sin(angle) * Math.sin(beta) * Math.sin(gamma);
  return Math.hypot(east, north) < 0.01
    ? null
    : (Math.atan2(east, north) / radians - event.alpha + 720) % 360;
}

/** Add a heading to the existing GPS dot so it shares the dot's position and lifetime. */
export function mountLocationHeading(map: Map, geolocate: GeolocateControl): void {
  const container = map.getContainer();
  const cone = document.createElement('span');
  cone.className = 'location-heading';
  cone.hidden = true;
  cone.setAttribute('aria-hidden', 'true');

  let hasFix = false;
  let course: number | null = null;
  let compass: CompassEvent | null = null;
  let sensor: AbortController | undefined;

  function render() {
    // The compass follows the top of the display. GPS course is already north-relative.
    const screenAngle = screen.orientation?.angle ?? window.orientation ?? 0;
    const heading = (compass && compassHeading(compass, screenAngle)) ?? course;
    cone.hidden = !hasFix || heading === null;
    if (heading !== null) cone.style.transform = `rotate(${heading - map.getBearing()}deg)`;
  }

  function onOrientation(event: CompassEvent) {
    // Relative orientation has an arbitrary zero and cannot point to north.
    if (!event.absolute && !('webkitCompassHeading' in event)) return;
    compass = event;
    render();
  }

  async function startCompass() {
    const orientation = window.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & {
          requestPermission?: (absolute?: boolean) => Promise<PermissionState>;
        })
      | undefined;
    if (sensor || !orientation) return;
    sensor = new AbortController();
    const { signal } = sensor;
    try {
      // MapLibre fires the start event inside the Locate button's click handler.
      if (
        orientation.requestPermission &&
        (await orientation.requestPermission(true)) !== 'granted'
      )
        return;
    } catch {
      return;
    }
    if (signal.aborted) return;

    window.addEventListener('deviceorientationabsolute', onOrientation, { signal });
    window.addEventListener('deviceorientation', onOrientation, { signal });
    if (screen.orientation) screen.orientation.addEventListener('change', render, { signal });
    else window.addEventListener('orientationchange', render, { signal });
  }

  function invalidateFix() {
    hasFix = false;
    course = null;
    render();
  }

  function stopCompass() {
    sensor?.abort();
    sensor = undefined;
    compass = null;
    invalidateFix();
    cone.remove();
  }

  geolocate.on('trackuserlocationstart', () => void startCompass());
  geolocate.on('trackuserlocationend', () => {
    // MapLibre also fires this when panning breaks camera lock. In that case
    // the Locate button stays pressed and the position continues updating.
    queueMicrotask(() => {
      if (!container.querySelector('.maplibregl-ctrl-geolocate[aria-pressed="true"]'))
        stopCompass();
    });
  });
  geolocate.on('geolocate', ({ coords }: GeolocationPosition) => {
    const dot = container.querySelector('.maplibregl-user-location-dot');
    if (!dot) return;
    if (cone.parentElement !== dot) dot.append(cone);
    hasFix = true;
    course = isHeading(coords.heading) ? coords.heading : null;
    render();
  });
  geolocate.on('outofmaxbounds', invalidateFix);
  geolocate.on('error', ({ code }: GeolocationPositionError) => {
    if (code === 1) stopCompass();
    else invalidateFix();
  });
  map.on('rotate', render);
  void map.once('remove', stopCompass);
}
