import alignment from '../config/hannover-berlin.json';
import type { ClosureRecord } from './closures.ts';
import type { Position } from '../shared/construction.ts';

// Operator announcements describe a corridor, not an individual departure.
// Join only reviewed possessions on the named VzG route and snapshot dates.
export interface Diversion {
  usual: Position[];
  diverted: Position[];
  stops: { name: string; at: Position }[];
  minutes: number;
  colour: string;
}

export interface ServicePlan {
  id: string;
  route: string;
  closures: string[];
  from: string;
  through: string;
  title: string;
  source: string;
  url: string;
  replacement: string;
  diversion?: Diversion;
}

const plans: ServicePlan[] = [
  {
    id: 'hannover-berlin',
    route: '6107',
    closures: ['75DA1.5', '75AA3.1', '75AA3.3', '75A73.1', '75A73.6', '7546B.3'],
    from: '2026-12-13',
    through: '2027-12-11',
    title: 'Hannover ↔ Berlin',
    source: 'Deutsche Bahn · 20 Nov 2026',
    url: 'https://www.deutschebahn.com/de/presse/pressestart_zentrales_uebersicht/Hannover-Berlin-Verbesserungen-beim-Verkehrskonzept-ab-Mitte-Dezember--14097488',
    replacement:
      'Regional replacement bus X2 runs nonstop between Wolfsburg and Stendal every two hours.',
    diversion: {
      // Simplified OSM rail alignments from this project's ICE 10 and IC 56
      // layers. DB confirms the via cities, not the intervening tracks.
      usual: alignment.usual as Position[],
      diverted: alignment.diverted as Position[],
      stops: [
        { name: 'Hannover', at: [9.7418, 52.3766] },
        { name: 'Braunschweig', at: [10.54034, 52.25214] },
        { name: 'Magdeburg', at: [11.62672, 52.13052] },
        { name: 'Berlin', at: [13.3695, 52.5251] },
      ],
      minutes: 80,
      colour: '#006c60',
    },
  },
  {
    id: 'elleringhausen',
    route: '2550',
    closures: ['3B559.2'],
    from: '2026-12-13',
    through: '2027-12-11',
    title: 'Elleringhauser Tunnel',
    source: 'NWL · 27 Oct 2026',
    url: 'https://www.nwl-info.de/newsroom/neuer-jahresfahrplan-2027-neue-konzepte-und-saubere-takte-fuer-westfalen-lippe.html',
    replacement:
      'Night works include replacement buses. An extra early-morning RB97 runs from Brilon Wald to Bestwig. Bus path unavailable.',
  },
];

export function servicePlan(c: ClosureRecord) {
  if (c.effect !== 'closed' || !c.day || c.day < c.begin || c.day > c.end) return;
  return plans.find(
    (p) =>
      p.route === c.routes && p.closures.includes(c.id) && c.day >= p.from && c.day <= p.through,
  );
}
