# Punctuality for the Hannover map selection

Research date 2026-12-18

The screenshot shows 38 routes. The project has December 2025–November 2026 data for all seven Hannover S-Bahn routes and 13 ÜSTRA Stadtbahn routes. A one-night probe covers ÜSTRA line 12. A December 11–15 sample provides departure predictions for all 16 FlixBus routes. Line 16 remains unscored.

## Hannover S-Bahn and Stadtbahn

The project joins [archived DB Timetables updates](https://huggingface.co/datasets/piebro/deutsche-bahn-data) to the S-Bahn lines. It estimates Stadtbahn departures from [archived gtfs.de updates](https://mirror.traines.eu/german-gtfs-rt/), sampling every fifth day and retaining 69 days in the window. See the [punctuality method](../punctuality.md) and the two committed data files for the [S-Bahn](../../data/punctuality.json) and [Stadtbahn](../../data/punctuality-local.json). The route and stop exports reproduce those figures. Route percentages use the raw histogram counts. Stop percentages use the precision stored in the data files.

All running-departure percentages use a threshold of less than six minutes late. The rail and tram archives also report cancellation flags for matched stop events. S21 had 7,156 flags among 10,080 matched events (71.0%) and S51 had 6,329 among 9,033 (70.1%). Counting all matched events, 23.8% and 27.6%, respectively, were on time. The operator reported that vehicle availability kept both reinforcement services suspended beyond August 31, 2026, and cited additional construction for S51. [S-Bahn Hannover notice](https://www.sbahn-hannover.de/de/neuigkeiten/informationen-zu-den-linien-s21-und-s51)

Line 12's timetable shows weekend overnight service. Across 144 snapshots from December 12–13, the probe matched 99 explicit departure predictions from eight runs, all on December 12 local time. All 99 were under six minutes late. The probe matched the trip and stop sequence against the December 7 and 14 timetable versions and used the latest explicit delay from 20 minutes before to 60 minutes after scheduled departure. It found no valid line 12 matches on the second night. [ÜSTRA line 12 timetable](https://www.uestra.de/fahrplan/fahrplaene/detail/gvh:02012:%20:H:j27-1), [Realtime archives](https://mirror.traines.eu/german-gtfs-rt/), [Timetable archives](https://mirror.traines.eu/german-gtfs/)

Line 16 was absent from both archived timetable snapshots and the operator's current index. ÜSTRA reports 91.6% for the whole Stadtbahn network in 2025, using a window of −1 to +5 minutes. [ÜSTRA timetable index](https://www.uestra.de/routemaps.json), [ÜSTRA Sustainability Report 2025, quality indicators](https://www.uestra.de/fileadmin/user_upload/PDF/Nachhaltigkeit/Nachhaltigkeitsbericht_2025_barrierefrei.pdf)

## FlixBus sample

The [realtime archive](https://mirror.traines.eu/flixbus-gtfs-rt/) contains daily snapshots of the [FlixBus trip-update feed](https://global.api.flixbus.com/gis/v1/gtfs-rt/flavour/generic/region/eu/agency/bus_train/trip-update). The [French National Access Point](https://transport.data.gouv.fr/datasets/flixbus-horaires-theoriques-du-reseau-europeen-1) identifies FlixBus France as the publisher, provides timetable history and lists ODbL and specific conditions. The archive's [license pointer](https://mirror.traines.eu/flixbus-gtfs-rt/LICENSE.txt) points to the [Transitous feed registry](https://github.com/public-transport/transitous/blob/main/feeds/eu.json).

The probe joined FlixBus snapshots from December 10–15 at two-minute intervals to the December 7 and 14 timetable snapshots by exact trip ID, service date, stop sequence and stop ID. It included scheduled pickup departures from December 11 through 15 CET and took the last explicit stop prediction in the 20 minutes before each departure. Delay was less than six minutes for 138 of 464 predicted departures. Across the same routes, the timetables listed 1,925 departures, giving 24.1% prediction coverage. Samples range from 4 to 57 departures per route. The feed also flagged 43 scheduled stops as cancelled or skipped.

A spot check of the live feed found relative delay fields and no departure event timestamps. Predicted delays can differ from actual departure delays. The low, uneven prediction coverage prevents a reliable route-wide punctuality rate or cancellation rate from this sample. The route export includes the scheduled and predicted counts and leaves the all-events on-time rate and cancellation percentage blank for these routes.
