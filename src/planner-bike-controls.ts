/**
 * Reusable cycling-style controls and route-summary display widget shared by
 * the web journey planner (`src/planner.ts`) and the offline Android bike panel
 * (`android/web/`).
 *
 * Strictly follows `DESIGN.md` tokens (`.chip`, `.on`, `aria-pressed`, native
 * `<details>`, muted neutral surface bar with text labels, 44 px touch targets).
 */

import {
  BIKE_PRESETS,
  BIKE_PRESET_DEFAULTS,
  BIKE_ROUTE_PREFS,
  BIKE_SURFACES,
  bikeRouteOptionsForPreset,
  hasBikeRouteOverrides,
  normalizeBikeRouteOptions,
  type BikeRouteOptions,
  type BikeRouteSummary,
} from '../shared/bike-routing.ts';
import { el } from './dom.ts';
import { icon } from './icons.ts';
import { t } from './strings.ts';

export interface BikeStyleControlsProps {
  options: BikeRouteOptions;
  /** When true (Compare mode), wraps everything in a collapsed disclosure with a summary chip. */
  compact?: boolean;
  /** Persisted open state of the outer disclosure (compact mode). */
  disclosureOpen?: boolean;
  onToggleDisclosure?: (open: boolean) => void;
  /** Persisted open state of the Customize overrides disclosure. */
  customizeOpen?: boolean;
  onToggleCustomize?: (open: boolean) => void;
  onChange: (next: BikeRouteOptions) => void;
}

/** Concise list of active non-default overrides (e.g. `Paved · Avoid signals`). */
export function bikeOverrideSummaryText(options: BikeRouteOptions): string {
  const s = t();
  const normalized = normalizeBikeRouteOptions(options);
  const defaults = BIKE_PRESET_DEFAULTS[normalized.preset];
  const parts: string[] = [];
  if (normalized.surface !== defaults.surface) parts.push(s.planBikeSurfaces[normalized.surface]);
  if (normalized.bikeRoutes !== defaults.bikeRoutes) {
    parts.push(`${s.planBikeRoutes}: ${s.planBikeRoutePrefs[normalized.bikeRoutes]}`);
  }
  if (normalized.avoidSignals === 'avoid') parts.push(s.planBikeAvoidSignalsShort);
  if (normalized.avoidHills === 'avoid') parts.push(s.planBikeAvoidHillsShort);
  return parts.join(' · ');
}

/** Compact summary for Compare mode (e.g. `Commute` or `Gravel · Avoid hills`). */
export function bikeStyleSummaryText(options: BikeRouteOptions): string {
  const s = t();
  const normalized = normalizeBikeRouteOptions(options);
  const presetLabel = s.planBikePresets[normalized.preset];
  const overrides = bikeOverrideSummaryText(normalized);
  return overrides ? `${presetLabel} · ${overrides}` : presetLabel;
}

function buildStyleBody(props: BikeStyleControlsProps): HTMLElement {
  const s = t();
  const options = normalizeBikeRouteOptions(props.options);
  const wrap = el('div', 'plan-bike-style');

  // 1. Preset chip row
  const presets = el('div', 'row plan-bike-presets');
  presets.setAttribute('role', 'group');
  presets.setAttribute('aria-label', s.planBikeStyle);
  for (const preset of BIKE_PRESETS) {
    const active = options.preset === preset;
    const chip = el('button', `chip${active ? ' on' : ''}`, s.planBikePresets[preset]);
    chip.type = 'button';
    chip.dataset.bikePreset = preset;
    chip.dataset.keep = `bike-preset:${preset}`;
    chip.setAttribute('aria-pressed', String(active));
    chip.onclick = () => {
      if (options.preset === preset && !hasBikeRouteOverrides(options)) return;
      props.onChange(bikeRouteOptionsForPreset(preset));
    };
    presets.appendChild(chip);
  }
  wrap.appendChild(presets);

  // 2. Customize disclosure
  const overridesText = bikeOverrideSummaryText(options);
  const customize = el('details', 'plan-bike-style-options');
  if (overridesText) customize.classList.add('is-active');
  customize.open = Boolean(props.customizeOpen);
  customize.ontoggle = () => {
    if (customize.isConnected) props.onToggleCustomize?.(customize.open);
  };
  const summary = el('summary', '');
  summary.dataset.keep = 'bike-customize';
  const summaryLabel = el(
    'span',
    'plan-bike-customize-label',
    overridesText || s.planBikeCustomize,
  );
  const chevron = icon('chevron-down', 14);
  chevron.classList.add('plan-disclosure-chevron');
  summary.append(summaryLabel, chevron);
  customize.appendChild(summary);

  const body = el('div', 'plan-bike-style-body');

  // Surface segmented control
  const surfaceField = el('div', 'plan-option-field');
  const surfaceId = 'plan-bike-surface-label';
  const surfaceLabel = el('span', 'plan-option-label', s.planBikeSurface);
  surfaceLabel.id = surfaceId;
  const surfaceGroup = el('div', 'plan-bike-seg');
  surfaceGroup.setAttribute('role', 'group');
  surfaceGroup.setAttribute('aria-labelledby', surfaceId);
  for (const surface of BIKE_SURFACES) {
    const active = options.surface === surface;
    const btn = el(
      'button',
      `plan-bike-seg-btn${active ? ' on' : ''}`,
      s.planBikeSurfaces[surface],
    );
    btn.type = 'button';
    btn.dataset.bikeSurface = surface;
    btn.dataset.keep = `bike-surface:${surface}`;
    btn.setAttribute('aria-pressed', String(active));
    btn.onclick = () => {
      if (options.surface === surface) return;
      props.onChange({ ...options, surface });
    };
    surfaceGroup.appendChild(btn);
  }
  surfaceField.append(surfaceLabel, surfaceGroup);
  body.appendChild(surfaceField);

  // Bike routes segmented control
  const routesField = el('div', 'plan-option-field');
  const routesId = 'plan-bike-routes-label';
  const routesLabel = el('span', 'plan-option-label', s.planBikeRoutes);
  routesLabel.id = routesId;
  const routesGroup = el('div', 'plan-bike-seg');
  routesGroup.setAttribute('role', 'group');
  routesGroup.setAttribute('aria-labelledby', routesId);
  for (const pref of BIKE_ROUTE_PREFS) {
    const active = options.bikeRoutes === pref;
    const btn = el('button', `plan-bike-seg-btn${active ? ' on' : ''}`, s.planBikeRoutePrefs[pref]);
    btn.type = 'button';
    btn.dataset.bikeRoutes = pref;
    btn.dataset.keep = `bike-routes:${pref}`;
    btn.setAttribute('aria-pressed', String(active));
    btn.onclick = () => {
      if (options.bikeRoutes === pref) return;
      props.onChange({ ...options, bikeRoutes: pref });
    };
    routesGroup.appendChild(btn);
  }
  routesField.append(routesLabel, routesGroup);
  body.appendChild(routesField);

  // Avoid traffic lights & stops checkbox
  const signalsRow = el('label', 'toggle plan-bike-toggle');
  const signalsCb = el('input');
  signalsCb.type = 'checkbox';
  signalsCb.checked = options.avoidSignals === 'avoid';
  signalsCb.dataset.bikeAvoidSignals = '1';
  signalsCb.dataset.keep = 'bike-avoid-signals';
  signalsCb.onchange = () => {
    props.onChange({
      ...options,
      avoidSignals: signalsCb.checked ? 'avoid' : 'normal',
    });
  };
  signalsRow.append(signalsCb, el('span', 'label', s.planBikeAvoidSignals));
  body.appendChild(signalsRow);

  // Avoid steep hills checkbox
  const hillsRow = el('label', 'toggle plan-bike-toggle');
  const hillsCb = el('input');
  hillsCb.type = 'checkbox';
  hillsCb.checked = options.avoidHills === 'avoid';
  hillsCb.dataset.bikeAvoidHills = '1';
  hillsCb.dataset.keep = 'bike-avoid-hills';
  hillsCb.onchange = () => {
    props.onChange({
      ...options,
      avoidHills: hillsCb.checked ? 'avoid' : 'normal',
    });
  };
  hillsRow.append(hillsCb, el('span', 'label', s.planBikeAvoidHills));
  body.appendChild(hillsRow);

  customize.appendChild(body);
  wrap.appendChild(customize);
  return wrap;
}

export function renderBikeStyleControls(props: BikeStyleControlsProps): HTMLElement {
  const s = t();
  const options = normalizeBikeRouteOptions(props.options);
  if (!props.compact) {
    return buildStyleBody(props);
  }

  const disclosure = el('details', 'plan-bike-disclosure plan-bike-style-disclosure');
  if (options.preset !== 'commute' || hasBikeRouteOverrides(options)) {
    disclosure.classList.add('is-active');
  }
  disclosure.open = Boolean(props.disclosureOpen);
  disclosure.ontoggle = () => {
    if (disclosure.isConnected) props.onToggleDisclosure?.(disclosure.open);
  };
  const summary = el('summary', '');
  summary.dataset.keep = 'bike-style-disclosure';
  const label = el('span', 'plan-disclosure-label');
  label.append(icon('bike', 16), el('span', '', s.planBikeStyle));
  const summaryText = el('span', 'plan-disclosure-summary', bikeStyleSummaryText(options));
  const chevron = icon('chevron-down', 14);
  chevron.classList.add('plan-disclosure-chevron');
  summary.append(label, document.createTextNode(' '), summaryText, chevron);
  disclosure.appendChild(summary);

  const body = el('div', 'plan-disclosure-body');
  body.appendChild(buildStyleBody(props));
  disclosure.appendChild(body);
  return disclosure;
}

/**
 * Compact elevation, surface breakdown bar, cycleway share, and traffic-signal
 * summary displayed inside an expanded cycling route detail view.
 */
export function renderBikeRouteSummaryDetail(summary: BikeRouteSummary): HTMLElement {
  const s = t();
  const box = el('div', 'bike-summary');

  const headline = el('div', 'bike-summary-metrics');
  headline.append(
    el('span', 'bike-summary-elev', s.planBikeElevation(summary.ascentM, summary.descentM)),
  );
  if (summary.bikeRoutePct > 0) {
    headline.append(el('span', 'bike-summary-fact', s.planBikeRouteShare(summary.bikeRoutePct)));
  }
  if (summary.signalCount > 0) {
    headline.append(el('span', 'bike-summary-fact', s.planBikeSignalCount(summary.signalCount)));
  }
  box.appendChild(headline);

  const { pavedPct, compactedPct, unpavedPct, unknownPct } = summary.surface;
  const allSegments: {
    kind: 'paved' | 'compacted' | 'unpaved' | 'unknown';
    pct: number;
    label: string;
  }[] = [
    { kind: 'paved', pct: pavedPct, label: s.planBikeSurfacePaved(pavedPct) },
    { kind: 'compacted', pct: compactedPct, label: s.planBikeSurfaceCompacted(compactedPct) },
    { kind: 'unpaved', pct: unpavedPct, label: s.planBikeSurfaceUnpaved(unpavedPct) },
    { kind: 'unknown', pct: unknownPct, label: s.planBikeSurfaceUnknown(unknownPct) },
  ];
  const segments = allSegments.filter((seg) => seg.pct > 0);

  if (segments.length) {
    const bar = el('div', 'bike-surface-bar');
    bar.setAttribute('aria-hidden', 'true');
    for (const seg of segments) {
      const part = el('span', `bike-surface-seg is-${seg.kind}`);
      part.style.width = `${seg.pct}%`;
      bar.appendChild(part);
    }
    const legend = el(
      'p',
      'bike-surface-legend muted',
      segments.map((seg) => seg.label).join(' · '),
    );
    box.append(bar, legend);
  }

  return box;
}
