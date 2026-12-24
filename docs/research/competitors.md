# Competing apps and what their names say

Research date 2026-12-24. On the same day the maintainer chose **Everyline Maps**
from these results. Earlier names and domains are in
[naming.md](../design/naming.md).

## What was found

- **No other app found combines both halves of this one:** every line drawn as
  its own band on a real map, and that line's punctuality by station.
- **Catenary Maps is closest on the map side.** It draws labelled route lines
  with live vehicles and plans trips, in far more countries, and is open source.
  No punctuality history turned up in its feature list or interface texts.
- **TrainsRadar is closest on service quality.** It reports punctuality by line
  and operator in 30 countries. Its map shows trains, not lines, and its
  [RE1 page](https://trainsradar.com/line/RE1?country=DE) pools ten separate
  German networks that all have an RE1.
- **Names follow the main job.** Network maps and general map apps mostly say
  "map". Live trackers say "radar" or "track". Journey planners say neither.
- **HERE Maps dropped the word in 2016.** It called the name
  ["a bit too generic"](https://www.here.com/learn/blog/goodbye-here-maps-say-hello-to-here-wego)
  and "too similar to a bunch of other, lesser apps".

## The apps

The apps were picked by hand from web searches, the German App Store, GitHub and the
[Transitous client list](https://transitous.org/), so the counts show a pattern
and are not market statistics. "No licence found" means none turned up, not that
the app is confirmed closed source. Platforms may be incomplete. "Closeness"
is a judgement against this app. "Last activity" is the store release or the
last push to the code.

### Network maps: draw lines or tracks on a map

10 of 15 names contain a word for "map".

| App | What it does | Coverage | Platforms | Licence | Last activity | Closeness |
| --- | --- | --- | --- | --- | --- | --- |
| [Catenary Maps](https://github.com/catenarytransit/catenary-web) | Labelled route lines with live vehicles, delays, alerts and trip planning | Europe, North America, Japan, Australia | Web, iOS | AGPL-3.0 | Dec 2026 | Very close |
| [ÖPNVKarte](https://xn--pnvkarte-m4a.de/) | Public transport routes from OpenStreetMap, coloured by mode | Worldwide | Web | No licence found | Site online | Close |
| [OpenRailwayMap](https://github.com/hiddewie/OpenRailwayMap-vector) | Tracks, speeds, signals and electrification, not services | Worldwide | Web | GPL-3.0 | Dec 2026 | Partly |
| [Railmap for Open Railway Map](https://apps.apple.com/de/app/id1374554550) | OpenRailwayMap layers as a paid app | Worldwide | iOS | Paid app | Dec 2026 | Partly |
| [RailsMaps](https://railsmaps.com) | Tracks filtered by speed, gauge and use | Worldwide | Web, iOS, Android | No licence found | Site online | Partly |
| [Carto Tchoo](https://carto.tchoo.net) | Railway map based on OpenStreetMap | Not checked | Web | No licence found | Site online | Partly |
| [flosm](https://www.flosm.org/en/publictransportinfo.html) | Public transport layer: rail, light rail, bus and ferry | Worldwide | Web | No licence found | Data weekly | Partly |
| [LOOM](https://loom.cs.uni-freiburg.de) | Research tool that draws bundled transit lines | Demo | Web, command line | GPL-3.0 | Jul 2026 | Partly |
| [geOps Mobility Portal](https://mobility.portal.geops.io) | Live vehicles, stations and network plans | Worldwide | Web | No licence found | Site online | Close |
| [strecken.info](https://strecken-info.de) | DB InfraGO's own map of closures and disruptions | Germany | Web | Operator site | Site online | Partly |
| [World Transit Maps](https://apps.apple.com/de/app/id1077627714) | Schematic city maps with a route finder | Selected cities | iOS | App Store | Jan 2026 | Partly |
| [City Rail Map](https://apps.apple.com/de/app/id1032469973) | Offline city rail maps | Selected cities | iOS | App Store | Dec 2025 | Partly |
| [Mapway](https://www.mapway.com) | Metro map apps, one per city | Selected cities | iOS, Android | App Store | Dec 2026 | Partly |
| [OpenMetroMaps](https://github.com/OpenMetroMaps/OpenMetroMaps) | Free schematic metro maps | Selected cities | Web | Public code | Jul 2026 | Distant |
| [Chronotrains](https://www.chronotrains.com/en) | How far you can get by train, and direct routes | Europe | Web | No licence found | Site online | Distant |

### Live trackers: show moving trains

0 of 14 names contain a word for "map".

| App | What it does | Coverage | Platforms | Licence | Last activity | Closeness |
| --- | --- | --- | --- | --- | --- | --- |
| [TrainsRadar](https://trainsradar.com/) | Moving trains, plus punctuality by train, station, line and operator | 30 countries | Web | No licence found | Live data | Very close |
| [Zugfinder](https://www.zugfinder.net/en/start) | Train positions, delay history and connection reliability | Central Europe | Web | No licence found | Live data | Close |
| [raildot](https://www.raildot.com/) | Live map, planner, boards and reliability pages | Britain and Europe | Web | No licence found | Live data | Close |
| [Nahverkehr-Radar](https://github.com/lukegraphix/nahverkehr-radar) | Map, departures, planner and calculated vehicle positions | Germany | Web | AGPL-3.0 | Dec 2026 | Close |
| [Train2Track](https://github.com/John99101/Train2Track) | Local transport moving on a map, with delays | 11 German cities | iOS, Android | AGPL-3.0 | Nov 2026 | Close |
| [Punctuality Check](https://github.com/pangwayne/nahverkehr-map) | Live punctuality map for buses, trams and trains | Bonn, Cologne, Düsseldorf | Web | MIT | Nov 2026 | Close |
| [TRAVIC](https://travic.app) | Vehicles moving along timetables | Worldwide | Web | No licence found | Site online | Partly |
| [TrainLive](https://trainlive.cc/) | Live trains and station boards, uses Transitous | Europe | Web | No licence found | Live data | Partly |
| [Rail Radar](https://www.railradar24.com/) | Live trains and station boards | 16 European countries | Web | No licence found | Live data | Partly |
| [Train Radar](https://trainradar.co/) | Live trains with route, platforms and delays | Europe | iOS | Free and Pro | Live data | Partly |
| [TrainTracker24](https://www.traintracker24.com) | Live trains and infrastructure layers | Five countries, incl. Germany | Web | No licence found | Live data | Partly |
| [Trainradar24](https://apps.apple.com/de/app/id6477523081) | Trains on a map, boards and planner | Germany and others | iOS | App Store | Dec 2026 | Partly |
| [TrainsFYI](https://apps.apple.com/de/app/id6741248139) | Live train map and tracker | Worldwide | iOS | App Store | Dec 2026 | Partly |
| [Mini Tokyo 3D](https://github.com/nagix/mini-tokyo-3d) | 3D live map of public transport | Tokyo | Web | MIT | Dec 2026 | Partly |

### Journey planners: get you from A to B

1 of 24 names contain a word for "map".

| App | What it does | Coverage | Platforms | Licence | Last activity | Closeness |
| --- | --- | --- | --- | --- | --- | --- |
| [DB Navigator](https://apps.apple.com/de/app/id343555245) | Planner, tickets and live information | Germany and beyond | iOS, Android | App Store | Dec 2026 | Partly |
| [Transit](https://apps.apple.com/de/app/id498151501) | Nearby departures, planner and live vehicles | 1,500+ cities | iOS, Android | App Store | Dec 2026 | Partly |
| [Citymapper](https://citymapper.com) | City journey planner | Selected cities | Web, iOS, Android | App Store | Dec 2026 | Partly |
| [Moovit](https://moovitapp.com) | City journey planner | Worldwide | Web, iOS, Android | App Store | Dec 2026 | Partly |
| [Öffi](https://gitlab.com/oeffi/oeffi) | Planner, departures and network plans | Many regions | Android | Public code | Nov 2026 | Partly |
| [Transportr](https://github.com/grote/Transportr) | Planner without ads or tracking | Many regions | Android | GPL-3.0 | Oct 2026 | Partly |
| [KDE Itinerary](https://apps.kde.org/itinerary/) | Travel assistant, uses Transitous | Worldwide | Linux, Android | Public code | Dec 2026 | Distant |
| [KTrip](https://apps.kde.org/ktrip/) | Planner, uses Transitous | Many regions | Linux, Android | Public code | Dec 2026 | Distant |
| [Railway](https://gitlab.com/schmiddi-on-mobile/railway) | Planner, uses Transitous | Many regions | Linux | GPL-3.0+ | Dec 2026 | Distant |
| [Transportia](https://github.com/Wafler1/transportia) | Planner with vehicles on a map | Transitous coverage | Mobile | GPL-3.0 | Oct 2026 | Partly |
| [Vahrplan](https://github.com/dabund24/vahrplan) | Plans long trips with connection diagrams | Germany | Web | GPL-3.0 | Dec 2026 | Partly |
| [Quervia](https://github.com/quervia/quervia) | Bike, transit and car routing with live delays | Germany | Web, Android | AGPL-3.0 | Dec 2026 | Close |
| [bahn.expert](https://github.com/marudor/bahn.expert) | Departures and detailed train information | Germany | Web | Public code, no licence found | Code: Feb 2025 | Partly |
| [Bahn-Vorhersage](https://gitlab.com/bahnvorhersage) | Ranks trips by how likely you make the change | Germany | Web, iOS | GPL-3.0+ | Dec 2026 | Close |
| [ÖPNV Navigator](https://apps.apple.com/de/app/id1239908782) | Planner for many regional networks | Germany | iOS | App Store | Dec 2026 | Partly |
| [Abfahrt!](https://apps.apple.com/de/app/id6759207598) | Live departures, stop map and planner | 28 countries | iOS | App Store | Dec 2026 | Partly |
| [Bahn (Jan Grüner)](https://apps.apple.com/de/app/id1622187352) | Timetable, live information and tracking | Germany | iOS | App Store | Dec 2026 | Partly |
| [Bahnfinder](https://apps.apple.com/de/app/id6446902537) | Departures and trip progress | Germany | iOS | App Store | Dec 2026 | Distant |
| [RailNow](https://apps.apple.com/de/app/id6808368027) | Departures, planner and live map | 24 countries | iOS | App Store | Dec 2026 | Partly |
| [Takt](https://apps.apple.com/de/app/id6800249598) | Departures, platforms and crowding | Dresden region | iOS | App Store | Dec 2026 | Distant |
| [Rail Planner](https://apps.apple.com/de/app/id579547877) | Interrail and Eurail trip planner | Europe | iOS, Android | App Store | Dec 2026 | Distant |
| [Rome2Rio](https://apps.apple.com/de/app/id569793256) | Compares trains, buses, ferries and flights | Worldwide | Web, iOS, Android | App Store | Dec 2026 | Distant |
| [Trainline](https://www.thetrainline.com/de) | Compares and sells tickets | Europe | Web, iOS, Android | App Store | Dec 2026 | Distant |
| [Träwelling](https://github.com/Traewelling/traewelling) | Check-ins and travel log | Many regions | Web | AGPL-3.0 | Dec 2026 | Distant |

### General map apps: roads, places and directions

9 of 15 names contain a word for "map".

| App | What it does | Coverage | Platforms | Licence | Last activity | Closeness |
| --- | --- | --- | --- | --- | --- | --- |
| [Google Maps](https://apps.apple.com/de/app/id585027354) | General map with transit | Worldwide | Web, iOS, Android | App Store | Dec 2026 | Distant |
| [Apple Maps](https://apps.apple.com/de/app/id915056765) | General map with transit | Worldwide | iOS | App Store | Oct 2026 | Distant |
| [Organic Maps](https://github.com/organicmaps/organicmaps) | Offline maps | Worldwide | iOS, Android | Public code | Dec 2026 | Distant |
| [CoMaps](https://codeberg.org/comaps/comaps) | Offline maps, a community fork of Organic Maps | Worldwide | iOS, Android | Public code | Dec 2026 | Distant |
| [GNOME Maps](https://gitlab.gnome.org/GNOME/gnome-maps) | Desktop map, transit through Transitous | Worldwide | Linux | LGPL | Dec 2026 | Distant |
| [MAPS.ME](https://apps.apple.com/de/app/id510623322) | Offline maps | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [Mapy.com](https://apps.apple.com/de/app/id411411020) | Offline maps | Worldwide | Web, iOS, Android | App Store | Dec 2026 | Distant |
| [Guru Maps](https://apps.apple.com/de/app/id321745474) | Offline maps | Worldwide | iOS, Android | App Store | Nov 2026 | Distant |
| [Yandex Maps](https://apps.apple.com/de/app/id313877526) | General map | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [HERE WeGo](https://apps.apple.com/de/app/id955837609) | General map, called HERE Maps until 2016 | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [OsmAnd](https://github.com/osmandapp/OsmAnd) | Offline maps | Worldwide | iOS, Android | Public code | Dec 2026 | Distant |
| [Magic Earth](https://apps.apple.com/de/app/id1007331679) | General map | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [Waze](https://apps.apple.com/de/app/id323229106) | Car navigation | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [TomTom](https://apps.apple.com/de/app/id1438106561) | Car navigation | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |
| [Sygic](https://apps.apple.com/de/app/id585193266) | Car navigation | Worldwide | iOS, Android | App Store | Dec 2026 | Distant |

Rome2Rio, HERE WeGo and similar apps are listed for their names more than for
their features.

## Names that contain "maps"

No record at the registry on 2026-12-24 for `.com`, `.app`, `.de`, `.net` and
`.org`, unless noted. That does not prove a normal price.

| Name | Domains | Conflicts found |
| --- | --- | --- |
| Everyline Maps | all five free | No app in transit or maps. `everyline.com` and `everyline.app` are registered |
| Punctual Maps | all five free | Unrelated apps called Punctual |
| Junction Maps | all five free | GeoJunxion, a map data company; many apps called Junction |
| OpenLineMap | all five free | None. Reads like OpenRailwayMap |
| Interchange Maps | all five free | "Interchange: London Tube Map" on the App Store |
| Takt Maps | all five free | [Takt](https://apps.apple.com/de/app/id6800249598), a transit app for Dresden |
| Connect the Stops | all five free | None, for comparison |

Trademarks were checked only for Everyline Maps, in
[naming.md](../design/naming.md#trademarks). Company registers, social media
handles and Google Play were not checked for any name.
