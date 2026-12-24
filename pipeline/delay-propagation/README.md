# Delay propagation

How late trains stay late, and a small model of which trains will be. The findings are in [the report](../../docs/research/delay-propagation.md).

These steps are Python, unlike the rest of `pipeline/`. They join about 170 million rows per question on a laptop's memory, which DuckDB does and the TypeScript pipeline's row-by-row readers do not, and they train models. The app only needs the two results, `data/likely-late.json` and `src/likely-late.ts`.

There are two uses, with the same data steps: the **refresh**, which keeps the model up to date, and the **analysis** behind the report.

## The refresh

[`delay-model.yml`](../../.github/workflows/delay-model.yml) runs it on Mondays and Thursdays:

1. **Pull** the published model from the branch `delay-model`, and the tables of the last 13 months from the release `delay-model-data` (`../delay-model.sh pull`).
2. **Get what is new** (`refresh.py data`): the raw replies of the current month, and a finished month once the archive has it. Of each month, three tables of about 20 MB stay. Those made from raw replies end in `.raw.parquet` and are made again on every run, until the archive has the finished month.
3. **Train** on the year before the last week, and **judge** on that week (`refresh.py model`), next to the published model set back to the same day. If it is refused, the published model stays, the verdict goes into the log and an issue is opened.
4. **Check** that `src/likely-late.ts` gives the same answers.
5. **Publish** the model and its log to the branch (`../delay-model.sh push`).

A new model is refused if on the last week

- its loss is more than 1% worse than the published model's, on days neither was trained on,
- it expects over 25% more or 20% fewer late trains than there were,
- fewer than 75% of its warnings from an 80% chance came true (counted from 200 warnings on), or
- its expected delay misses by more than DB's forecast.

Nothing is trained if the newest delays are more than 10 days old, or if even four weeks have too few to judge by. Every verdict goes into the log, with the share of the time the archive covers (`covered`). Below 90% the run also warns, since then the archive is being collected too seldom. It does not stop: hours with gaps are left out anyway, so less data is all that follows.

To run it here, with [uv](https://docs.astral.sh/uv/) and about 6 GB of free disk and memory:

```sh
cd pipeline/delay-propagation
export UV_INDEX_STRATEGY=unsafe-best-match
with="uv run --no-project --python 3.13 --index https://download.pytorch.org/whl/cpu --with-requirements requirements.txt python"
$with refresh.py data                                  # half an hour to an hour the first time, then minutes
$with refresh.py model --published ../../data/likely-late.json
$with -m unittest test_steps
(cd ../.. && npx prettier --write src/fixtures/likely-late-cases.json)
```

On GitHub the first run took 26 minutes and the second, with the tables stored, 3 ([times by step](../../docs/research/delay-propagation.md#keeping-it-up-to-date)).

Data goes to `~/.cache/delay-model`; set `DELAY_CACHE` to put it elsewhere. If the release is lost, the next run makes everything again from the archive. To redo a single month, for example after the archive has corrected it, delete that month's files from the release.

`requirements.txt` is made from `requirements.in`, with the command in its first lines.

**Changing the inputs:** `inputs` in `network.py` and `inputs` in `src/likely-late.ts` have to change together, and `INPUTS` with them. The refresh then has nothing to compare with, and only the other three rules apply.

## The analysis

This needs about 30 GB of free disk and 5 GB of free memory. Data goes to `~/.cache/delay-propagation`.

```sh
cd pipeline/delay-propagation
months="2025-11 2025-12 2026-01 2026-02 2026-03 2026-04 2026-05 2026-06 2026-07 2026-08 2026-09 2026-10 2026-11"
with="uv run --no-project --index https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match --with torch --with duckdb --with numpy --with lightgbm --with pyarrow python"

$with recent.py 2026-12 1 23       # raw replies of December, as if they were a monthly file
bash run.sh $months 2026-12        # download and data steps, about 3 minutes a month, two at a time
$with compare.py gather $months 2026-12               # the two tables per month the network learns from
$with describe.py $months          # how delays spread, by operator, hour and month too
$with connections.py $months       # single sections of a line
$with compare.py replay 2026-0{5,6,7,8,9} 2026-1{0,1,2}   # the network on months it has not seen
$with compare.py kinds 2026-09 2026-10 2026-11        # kinds of model
$with compare.py past 2026-09 2026-11                 # how much of the past to use
$with compare.py report            # what the report quotes of these
$with charts.py                    # the report's charts
```

`run.sh` skips what is already there. To redo a month, delete its files in `tables/`. The commands after it start afresh. Training on several cores is not exactly repeatable: twice the same gives a loss that differs in the fifth decimal. `compare.py` takes 2 to 10 minutes a month and uses all cores, so run its months one after another.

## Files

| File | Does |
| --- | --- |
| `extract.py` | One month to `runs`, `stops` and `snaps`: planned times, last recorded times and whether each was confirmed after the fact, and what DB said at each fetch. |
| `recent.py` | The raw replies of a month that has no monthly files yet, in the same shape. |
| `turnarounds.py` | Pairs a train's end with the return trip that starts from the same platform. |
| `samples.py` | Prediction moments: what was known at a fetch, and how it ended. |
| `history.py` | Usual lateness per line and stop, and delay against the same train's delay 15, 30 and 45 minutes earlier. |
| `network.py` | **The shipped model**: its inputs, training, and the shifts that follow the last weeks. Repeated by `src/likely-late.ts`. |
| `refresh.py` | The refresh. |
| `compare.py` | The network on months it has not seen, next to other kinds of model and shorter pasts. |
| `describe.py`, `connections.py`, `operators.py`, `charts.py` | How delays spread, and the report's charts. |

The first version of the model, made of formulas, is not here any more. [The report](../../docs/research/delay-propagation.md#the-first-version) says which numbers came from it.
