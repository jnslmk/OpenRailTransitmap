"""Bring the late-train model up to date. `.github/workflows/delay-model.yml` runs this.

1. Get what is new: the months DB's archive has finished, and the raw replies of the current one.
2. Train the network on the year before the last week, and let that week be the judge: the new
   model has to do about as well there as the published one, and be honest about its chances.
3. Only then write it, with the last week worked into the history and the recent shifts.

    refresh.py data                      step 1
    refresh.py model [--published FILE]  steps 2 and 3; exit code 3 if the new model is refused

Everything is kept in $DELAY_CACHE, by default ~/.cache/delay-model. Unlike the analysis, this
deletes a month's big files once it has what the network needs, about 45 MB a month.
"""

import argparse
import datetime as dt
import gzip
import json
import os
import shutil
import sys
import time
import urllib.error
from pathlib import Path

os.environ.setdefault("DELAY_CACHE", str(Path.home() / ".cache" / "delay-model"))

import numpy as np

import extract
import history
import network
import recent
import samples
import turnarounds
from common import CACHE, connect
from network import DAYS, THRESHOLD

ROOT = Path(__file__).resolve().parents[2]
TABLES = CACHE / "tables"
MONTHS = 12  # Finished ones, next to the current one.
RAW = ".raw"
JUDGE_DAYS, JUDGE_ROWS = 7, 40_000
# So old may the newest day be, and so much of the published model's test has to be new to it.
STALE_DAYS, COMPARE_ROWS = 10, 10_000
WARN = 0.8
# DB drops a stop from its feed about this many hours after the train has passed.
MEMORY_HOURS = 6.5


# Data


def month_before(month: str, back: int) -> str:
    year, number = map(int, month.split("-"))
    total = year * 12 + number - 1 - back
    return f"{total // 12}-{total % 12 + 1:02d}"


def archived(month: str) -> bool:
    """Whether the archive has all three files of a finished month."""
    try:
        for kind in extract.FOLDERS:
            recent.ask(extract.remote(kind, month), method="HEAD")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return False
        raise
    return True


def tables(month: str, source: str = "") -> list[Path]:
    """The three files that stay of a month. Those made from raw replies have a name of their own, `RAW`,
    so that a month never counts as finished before its files from the archive are there."""
    return [TABLES / f"{kind}-{month}{source}.parquet" for kind in ("moments", "usual", "fetches")]


def digest(month: str, source: str = "") -> None:
    """The analysis steps for a month whose files are in place, down to the tables that stay."""
    extract.extract(month)
    turnarounds.pair(month)
    samples.build(month)
    # Under other names until all are whole, in case the run is cut short.
    parts = [file.with_suffix(".part") for file in tables(month, source)]
    con = connect("2500MB", 4)
    network.gather(con, month, parts[0])
    history.usual(month, parts[1])
    con.execute(f"copy (select distinct date_trunc('minute', s) as t from '{TABLES}/snaps-{month}*.parquet' order by t) to '{parts[2]}' (format parquet)")
    for part in parts:
        part.rename(part.with_suffix(".parquet"))
    for kind in ("runs", "stops", "snaps", "pairs", "samples"):
        for file in TABLES.glob(f"{kind}-{month}*.parquet"):
            file.unlink()
    for kind in extract.FOLDERS:
        (CACHE / kind / f"data-{month}.parquet").unlink(missing_ok=True)


def data(today: dt.date) -> None:
    """Every finished month once, and the current one again with its newest days."""
    TABLES.mkdir(parents=True, exist_ok=True)
    now, yesterday = f"{today:%Y-%m}", today - dt.timedelta(1)
    for back in range(MONTHS, -1, -1):
        month, started = month_before(now, back), time.time()
        finished = tables(month)
        if not all(file.exists() for file in finished):
            if back and archived(month):
                for kind in extract.FOLDERS:
                    (CACHE / kind).mkdir(exist_ok=True)
                    recent.ask(extract.remote(kind, month), CACHE / kind / f"data-{month}.parquet")
                digest(month)
            elif back <= 1:
                # Yesterday is the last whole day. The archive is a few days late with a finished month.
                last = min(yesterday, dt.date.fromisoformat(f"{month_before(month, -1)}-01") - dt.timedelta(1))
                if f"{last:%Y-%m}" != month or not recent.main(month, 1, last.day):
                    print(f"Nothing from {month} yet")
                    continue
                digest(month, RAW)
            elif not all(file.exists() for file in tables(month, RAW)):
                print(f"::warning::The archive has no files for {month}. The model goes without that month.")
            print(f"{month} took {time.time() - started:.0f} s", flush=True)
        if all(file.exists() for file in finished):
            for file in tables(month, RAW):
                file.unlink(missing_ok=True)
            shutil.rmtree(CACHE / "raw-parts" / month, ignore_errors=True)
    keep = {file for back in range(MONTHS + 1) for source in ("", RAW) for file in tables(month_before(now, back), source)}
    for file in set(TABLES.glob("*.parquet")) - keep:
        file.unlink()


# Judging


def measures(chance: np.ndarray, expected: np.ndarray, x: dict) -> dict:
    late, shown = x["y"] >= THRESHOLD, np.nan_to_num(x["f"])
    p = np.clip(chance, 1e-6, 1 - 1e-6)
    beyond = (p >= WARN) & (shown < THRESHOLD)
    return {"loss": round(float(-np.mean(np.where(late, np.log(p), np.log(1 - p)))), 5), "said": round(float(p.mean()), 4), "miss": round(float(np.abs(expected - x["y"]).mean()), 3),
            "warnings": int(beyond.sum()), "right": round(float(late[beyond].mean()), 3) if beyond.any() else None,
            "caught": round(float(late[beyond].sum() / max(1, late[shown < THRESHOLD].sum())), 4)}


def objections(new: dict, week: dict, same: dict | None = None, old: dict | None = None) -> list[str]:
    """Why a new model should not replace the published one. `same` is the new one on the days of `old`."""
    found = []
    # They mostly learned from the same days, so a draw is good enough.
    if old and same and same["loss"] > 1.01 * old["loss"]:
        found.append(f"it is worse than the published model: a loss of {same['loss']} against {old['loss']}")
    if not 0.8 <= new["said"] / week["late"] <= 1.25:
        found.append(f"it expects {new['said']:.1%} of trains to be late, and {week['late']:.1%} were")
    if new["warnings"] >= 200 and new["right"] < 0.75:
        found.append(f"only {new['right']:.0%} of its {new['warnings']} warnings came true")
    if new["miss"] > week["miss of DB"]:
        found.append(f"it misses by {new['miss']} minutes on average, and DB's forecast by {week['miss of DB']}")
    return found


def example(x: dict, i: int, names: tuple[list[str], list[str]], chance: float, expected: float) -> dict:
    """One moment in the shape `predictLate` takes. The averages stand in for the single trains."""
    at = lambda name: None if np.isnan(v := float(x[name][i])) else v
    trains = lambda mean, n: [at(mean)] * int(at(n)) if at(n) else []
    line = names[1][x["line"][i] - 1] if x["line"][i] else f"{names[0][x['operator'][i] - 1] if x['operator'][i] else 'nobody'}|unknown"
    out = {"category": "sbahn" if x["sbahn"][i] else "regional", "line": line, "eva": int(x["eva"][i]), "lead": at("lead"), "hour": int(x["hour"][i]), "day": DAYS[int(x["day"][i])],
           "shown": at("f"), "ends": bool(x["arrival"][i]), "ride": at("ride") or 0, "here": trains("here", "n_here"), "around": trains("around", "n_around")}
    basis = "no lead"
    if at("d0") is not None:
        basis, out["seen"] = "under way", {"delay": at("d0"), "run": at("run")}
    elif at("fi") is not None and not x["overdue"][i]:
        basis, out["incoming"] = "turnaround", {"delay": at("fi"), "gap": at("gap"), "arrived": bool(x["arrived"][i])}
        if at("di") is not None:
            out["incoming"]["seen"] = at("di")
    return {"input": out, "basis": basis, "chance": round(chance, 6), "expected": round(expected, 5)}


def cases(model: dict, x: dict, each: int = 5) -> list[dict]:
    """Moments of every kind with the answers of this side, for the tests of the other."""
    chance, expected = network.predict(model, x)
    names = list(model["operators"]), list(model["lines"])
    rng, out = np.random.default_rng(7), []
    under_way, turning = ~np.isnan(x["d0"]), ~np.isnan(x["fi"]) & (x["overdue"] == 0)
    for kind in (under_way, ~under_way & turning, ~under_way & ~turning):
        for sbahn in (0, 1):
            for met in (True, False):
                found = np.flatnonzero(kind & (x["sbahn"] == sbahn) & ((x["line"] > 0) == met))
                out += [example(x, int(i), names, float(chance[i]), float(expected[i])) for i in rng.permutation(found)[: each if met else 1]]
    return out


def fresh_model(con, files: str, usual: str, start: dt.date) -> tuple[dict, int]:
    """A model from what was known before a day."""
    known = network.history(con, usual, start)
    x = network.moments(con, files, known, network.sample(con, files, start))
    model = {**network.train(x, known), "trained": f"{start}"}
    follow(con, files, model, start)
    return model, len(x["y"])


def follow(con, files: str, model: dict, today: dt.date) -> None:
    network.recent_shifts(model, network.moments(con, files, model, f"date < date '{today}' and date >= date '{today}' - {network.RECENT_DAYS}"), today)


def renew(con, files: str, usual: str, model: dict, today: dt.date) -> None:
    """Everything but the network itself as it was known before a day: the history, and the last weeks."""
    known = network.history(con, usual, today)
    model["unknown"] = known["unknown"]
    for line, entry in model["lines"].items():
        if line in known["lines"]:
            model["lines"][line] = {**known["lines"][line], "vector": entry["vector"]}
    follow(con, files, model, today)


def coverage(con, fetches: str, start: dt.date, end: dt.date) -> float:
    """The share of the time whose trains were still in DB's feed at the next fetch. The rest is lost."""
    times = con.execute(f"select t from read_parquet('{fetches}') where t >= timestamp '{start}' and t < timestamp '{end}' order by t").fetchnumpy()["t"]
    gaps = np.diff(times) / np.timedelta64(1, "h")
    return float(np.minimum(gaps, MEMORY_HOURS).sum() / gaps.sum()) if len(gaps) else 0.0


def log(out: Path, record: dict) -> None:
    """Every verdict is kept, so that a slow decline shows."""
    print(json.dumps(record, indent=1), flush=True)
    with (out / "data" / "likely-late-log.jsonl").open("a") as file:
        file.write(json.dumps(record) + "\n")


def model(published: Path | None, out: Path, today: dt.date) -> int:
    t0, con = time.time(), connect("2500MB", os.cpu_count() or 4)
    files, usual = f"{TABLES}/moments-*.parquet", f"{TABLES}/usual-*.parquet"
    record: dict = {"date": f"{today}"}
    (out / "data").mkdir(parents=True, exist_ok=True)

    def refuse(reasons: list[str]) -> int:
        log(out, {**record, "refused": reasons})
        print("::error::The published model stays: " + "; ".join(reasons))
        return 3

    last = con.execute(f"select max(date) from read_parquet('{files}')").fetchall()[0][0]
    tomorrow = last + dt.timedelta(1)
    if (today - last).days > STALE_DAYS:
        return refuse([f"the newest delays are from {last}"])
    for days in (JUDGE_DAYS, 2 * JUDGE_DAYS, 4 * JUDGE_DAYS):
        start = tomorrow - dt.timedelta(days)
        if con.execute(f"select count(*) from read_parquet('{files}') where date >= date '{start}'").fetchall()[0][0] >= JUDGE_ROWS:
            break
    else:
        return refuse(["the last four weeks have too few delays to judge a model by"])
    covered = coverage(con, f"{TABLES}/fetches-*.parquet", start, tomorrow)
    if covered < 0.9:
        print(f"::warning::The archive has only {covered:.0%} of the time since {start}. It is probably being collected too seldom.")
    new, examples = fresh_model(con, files, usual, start)
    print(f"trained on {examples} moments before {start}, {time.time() - t0:.0f} s", flush=True)

    since = f"date >= date '{start}'"
    x = network.moments(con, files, new, since)
    y, shown = x["y"], np.nan_to_num(x["f"])
    week = {"from": f"{start}", "to": f"{last}", "covered": round(covered, 2), "moments": len(y), "late": round(float((y >= THRESHOLD).mean()), 4), "miss of DB": round(float(np.abs(shown - y).mean()), 3)}
    judged = measures(*network.predict(new, x), x)
    old = same = None
    if published and published.exists():
        before = json.loads(published.read_text())
        # Only on days that neither has been trained on. The network of the published one can have seen
        # some of them when the week had to be stretched.
        unseen = f"date >= date '{max(f'{start}', before['trained'])}'"
        rows = con.execute(f"select count(*) from read_parquet('{files}') where {unseen}").fetchall()[0][0]
        if before["inputs"] != new["inputs"] or rows < COMPARE_ROWS:
            print("The published model takes other inputs or has seen these days, so there is nothing to compare with")
        else:
            # Its history and shifts know this week by now, so take them back to where the new ones stand.
            renew(con, files, usual, before, start)
            x = network.moments(con, files, before, unseen)
            old = measures(*network.predict(before, x), x)
            x = network.moments(con, files, new, unseen)
            same = measures(*network.predict(new, x), x)
    record |= {"week": week, "examples": examples, "new": judged, "published": old, "new on the same days": same}
    if against := objections(judged, week, same, old):
        return refuse(against)

    # Accepted: let it learn from the week it was judged on.
    renew(con, files, usual, new, tomorrow)
    first = con.execute(f"select min(date) from read_parquet('{files}') where date >= date '{tomorrow}' - {network.YEAR}").fetchall()[0][0]
    new = {"version": f"{last}", "history": [f"{first}", f"{last}"], "attribution": network.ATTRIBUTION, **new}
    some = cases(new, network.moments(con, files, new, since))
    fixtures = out / "src" / "fixtures"
    fixtures.mkdir(parents=True, exist_ok=True)
    (fixtures / "likely-late-cases.json").write_text(json.dumps(some, indent=2, ensure_ascii=False) + "\n")
    log(out, {**record, "refused": []})
    # Last, and in one go: whatever is in its place is published.
    written = json.dumps(new, ensure_ascii=False, separators=(",", ":")) + "\n"
    part = out / "data" / "likely-late.part"
    part.write_text(written)
    part.rename(part.with_suffix(".json"))
    print(f"{len(new['lines'])} lines, {len(new['operators'])} operators, {len(written) / 1e3:.0f} kB, {len(gzip.compress(written.encode())) / 1e3:.0f} kB gzipped, {len(some)} cases, {time.time() - t0:.0f} s")
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Bring the late-train model up to date.")
    parser.add_argument("step", choices=("data", "model"))
    parser.add_argument("--today", type=dt.date.fromisoformat, default=dt.datetime.now(dt.UTC).date())
    parser.add_argument("--published", type=Path, help="the model to compare with")
    parser.add_argument("--out", type=Path, default=ROOT)
    given = parser.parse_args()
    sys.exit(data(given.today) if given.step == "data" else model(given.published, given.out, given.today))
