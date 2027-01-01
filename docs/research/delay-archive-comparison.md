# Everyline Maps delay prediction benchmark

Replay run on 30 December 2026.

- On 122,432 prediction moments from 26–28 December, Everyline's shipped model reduced mean absolute delay error by **5.2%** versus DB. It estimated **10.46%** would be at least five minutes late, compared with **8.49%** observed.
- Among scheduled regional and S-Bahn departures without a recorded cancellation, **19.04%** lacked a confirmed outcome in November 2026, compared with **0.68%** in both November and December 2025.

## Missing outcomes in piebro

Counts from the existing extracted stop and run tables, grouped by the local planned time on each side. These are scheduled regional and S-Bahn events, excluding added stops. Cancellations are counted as recorded. A changed time is confirmed if DB still reported it at least two minutes after that time. A stop can have only an arrival or a departure.

| Month | Event | Planned | Recorded cancelled | Missing changed time | Unconfirmed changed time | Confirmed |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Nov 2025 | Arrival | 12,179,452 | 458,459 | 52,694 | 27,466 | 11,640,833 |
| Nov 2025 | Departure | 12,180,578 | 458,297 | 53,706 | 26,160 | 11,642,415 |
| Dec 2025 | Arrival | 13,836,272 | 459,010 | 69,737 | 21,323 | 13,286,202 |
| Dec 2025 | Departure | 13,836,496 | 458,801 | 70,313 | 20,296 | 13,287,086 |
| Nov 2026 | Arrival | 12,683,064 | 433,456 | 1,246,700 | 1,133,144 | 9,869,764 |
| Nov 2026 | Departure | 12,687,248 | 433,326 | 1,246,842 | 1,086,127 | 9,920,953 |

The earlier analysis found that scoring the last pre-event forecast as the outcome during gaps made DB appear more accurate. [Delay propagation report](delay-propagation.md#can-the-changed-time-be-trusted)

## Held-out piebro replay

The frozen `data/likely-late.json` on `origin/main` used outcomes through **23 December 2026**. The replay downloaded piebro's raw files for 24–29 December. It scored nationwide regional and S-Bahn prediction moments on **26–28 December**, and used 24 December only for the DB probability baseline. The intervening day allows the calibration labels to settle before the test. The raw dataset revision observed at retrieval was [c974f36764d2](https://huggingface.co/datasets/piebro/deutsche-bahn-data/tree/c974f36764d2fd2c65b40c1e3778355278b9a122).

The [replay script](delay-propagation/archive-replay.py) reassembles collection rounds from the timestamped replies, grouping consecutive minutes with gaps of at most three minutes. Each cutoff is the last change timestamp of the round. Predictions use only plans collected by that instant and the latest changed-time record seen during the round. The existing model can use previous stops, nearby departures, and incoming trains when the plans and observations needed to construct those inputs are known by the cutoff. The replay uses the same model weights and feature transforms as the app and reconstructs inputs from the archived nationwide replies. Coverage and turnaround matching can differ from a live journey-planner request.

Ten of the 22 reconstructed test rounds had any scheduled targets in the 5–60-minute window that the archive had already collected. One of those rounds had only one target. Across the ten rounds, 127,586 planned moments had known schedules. There were 2,611 eventually marked cancelled and 312 without a changed time among the remainder. These counts describe the schedules and cancellation records available in piebro.

The common score cohort requires a confirmed, non-cancelled outcome and the model's usual delay bounds. Lead means minutes until the scheduled time. An explicit DB changed time is used as the DB point forecast, with zero minutes as the schedule fallback when DB is silent. DB supplies no probability for a five-minute delay. For Brier scores the DB baseline uses smoothed 24 December frequencies within each lead band and five forecast groups (silent, non-positive, 1–4, 5–9, and 10+ minutes), with only labels whose last included observation was before 26 December.

| Lead (min) | Scored moments | DB explicit | MAE DB (min) | MAE shipped (min) | Brier DB | Brier shipped | Late observed | Shipped mean probability |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5–<15 | 25,500 | 97.4% | 1.090 | 1.043 | 0.0479 | 0.0421 | 8.77% | 9.73% |
| 15–<30 | 38,213 | 95.0% | 1.291 | 1.217 | 0.0594 | 0.0532 | 8.77% | 10.52% |
| 30–<45 | 32,785 | 82.3% | 1.431 | 1.352 | 0.0604 | 0.0576 | 8.11% | 10.56% |
| 45–60 | 25,934 | 68.3% | 1.594 | 1.519 | 0.0661 | 0.0632 | 8.28% | 10.95% |
| All | 122,432 | 86.4% | 1.351 | 1.281 | 0.0587 | 0.0542 | 8.49% | 10.46% |

With an explicit DB forecast, MAE went from **1.357 to 1.289 minutes**. The DB-derived probabilities averaged **8.44%** compared with **8.49%** observed. The shipped model issued **88** extra warnings at 80% or higher where DB showed under five minutes or was silent. The outcome was at least five minutes late for **85** of those warnings. Across all **2,952** moments the shipped model put at 80% or higher, its mean prediction was **94.4%** and the observed late rate was **90.1%**. Using only the first scored moment per event gave 98,390 events and MAE of 1.367 for DB versus 1.292 minutes for the shipped model. The test covers three holiday dates, and the DB probability baseline uses one calibration day.

### Reproduce the replay

From the repository root, using the Python requirements in the [pipeline README](../../pipeline/delay-propagation/README.md):

```sh
export DELAY_CACHE="$PWD/.codex-tmp/archive-comparison/piebro"
mkdir -p "$DELAY_CACHE"
export PYTHONPATH="$PWD/pipeline/delay-propagation"
python pipeline/delay-propagation/recent.py 2026-12 24 29
python docs/research/delay-propagation/archive-replay.py
```

`recent.py` reads the archive's current raw files. Reproducing the exact results requires the same versions of those files and the frozen model on commit `84ee6deb926731583a27fd5b0dd2c2b7c07465f6`. The output is stored in the scratch cache.

## Bahn-Vorhersage archive access

The [parsed archive](https://bahnvorhersage.de/en/open-data/parsed-train-delays/) could not be downloaded with a standard Mobilithek account, and the publisher's public materials yielded no Parquet sample. The benchmark used piebro throughout. It cannot establish how many outcomes Bahn-Vorhersage would recover or whether its data would improve predictions. [Mobilithek offer](https://mobilithek.info/offers/938616012299546624)

Both archives derive from DB Timetables. Bahn-Vorhersage documents stop events from September 2021 and timestamped forecast histories from September 2023. It publishes annual exports after year-end, so early-year observations wait nearly a year plus publication time. Piebro's raw files usually arrive the next day, which fits Everyline's refresh schedule. [Bahn-Vorhersage data paper](https://opus.bibliothek.uni-augsburg.de/opus4/frontdoor/index/index/docId/127213) · [Everyline refresh](../../pipeline/delay-propagation/README.md)
