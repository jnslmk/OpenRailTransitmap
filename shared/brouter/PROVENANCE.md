# BRouter Profile & Lookup Provenance

All BRouter routing profiles and tag lookup definitions in this directory are
derived solely from upstream **[abrensch/brouter](https://github.com/abrensch/brouter)**,
licensed under the **MIT License**.

## Pinned Upstream Source

- **Repository:** `https://github.com/abrensch/brouter`
- **Tag:** `v1.7.10`
- **Commit:** `4d2639af77ea5ed9c30d3e400764eb6f9e8522da`
- **License:** MIT License (`Copyright (c) 2019 BRouter contributors`)

## File Lineage

| Local file | Upstream MIT base (`v1.7.10`) | Modifications |
| --- | --- | --- |
| `lookups.dat` | `misc/profiles2/lookups.dat` | Unmodified verbatim copy matching `.rd5` tag lookup IDs. |
| `profiles/everyline-commute.brf` | `misc/profiles2/trekking.brf` | Exposes Everyline canonical globals (`surface_mode`, `bike_route_pref`, `avoid_signals`, `avoid_hills`); adds commuter surface, cycleway/network, signal/stop/level-crossing, and hill-cost controls. |
| `profiles/everyline-shortest.brf` | `misc/profiles2/shortest.brf` | Enforces legal bicycle access (`validForBikes = true`, kinematic speed parameters) while staying distance-first and honoring the 4 canonical globals. |
| `profiles/everyline-road.brf` | `misc/profiles2/fastbike.brf` | Exposes the 4 canonical globals with fast paved road/cycleway baseline (`surface_mode = 0` default). |
| `profiles/everyline-gravel.brf` | `misc/profiles2/trekking.brf` | Exposes the 4 canonical globals tuned for compacted/gravel tracks (`surface_mode = 2` default) with mild penalties on busy primary/secondary asphalt. |

## Clean-Room Policy

Do **not** copy third-party non-MIT `.brf` profiles (such as GPL or CC-BY-SA
community profiles) into this directory. Any future tuning must be written fresh
or derived strictly from MIT / CC0 / public-domain upstream BRouter sources.

## Upstream MIT License Notice

```text
The MIT License (MIT)

Copyright (c) 2019 BRouter contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
