"""How the network does on months it has not seen, and what else was tried.

    compare.py gather 2026-09 [...]   the two tables per month that all of this needs
    compare.py replay 2026-09 [...]   as it ships: trained before the month, following along weekly
    compare.py kinds 2026-09 [...]    a table, boosted trees and the network, on the same examples
    compare.py past 2026-11 [...]     from how long a past, and how fast to forget it
    compare.py report                 the tables of the report, from `replay`

Results go to $DELAY_CACHE/results.
"""

import datetime as dt
import json
import sys
import time

import numpy as np

import network
from common import CACHE, connect
from history import usual
from network import THRESHOLD

TABLES, OUT = CACHE / "tables", CACHE / "results"
FILES, USUAL = f"{TABLES}/moments-*.parquet", f"{TABLES}/usual-*.parquet"
NEW_TIMETABLE = dt.date(2026, 12, 14)
DB_ONLY = "DB's forecast"
EXAMPLE = "800720|RB82"  # A line to show week by week, picked because it got so much worse.


def month_of(name: str) -> tuple[dt.date, str]:
    """Its first day, and SQL for its moments."""
    first = dt.date.fromisoformat(f"{name}-01")
    after = (first + dt.timedelta(32)).replace(day=1)
    return first, f"date >= date '{first}' and date < date '{after}'"


def gather(name: str) -> None:
    usual(name, TABLES / f"usual-{name}.parquet")
    network.gather(connect("2500MB", 4), name, TABLES / f"moments-{name}.parquet")


def interval(day, hit, late, rounds: int = 300) -> list[float]:
    """95% interval of the share that is right, drawing whole days: trains of a day go wrong together."""
    days, at = np.unique(day[hit], return_inverse=True)
    n = np.bincount(at, minlength=len(days)).astype(float)
    k = np.bincount(at, weights=late[hit], minlength=len(days))
    draws = np.random.default_rng(1).integers(0, len(days), (rounds, len(days)))
    q = k[draws].sum(1) / np.maximum(n[draws].sum(1), 1)
    return [round(float(v), 3) for v in np.quantile(q, [0.025, 0.975])]


def right_at(p: np.ndarray, late: np.ndarray, caught: float) -> float:
    """The share that is right among the strongest warnings, as many as catch this share of the late."""
    hits = np.cumsum(late[np.argsort(-p, kind="stable")])
    n = int(np.searchsorted(hits, caught * hits[-1])) + 1
    return float(hits[n - 1] / n)


def scores(p: np.ndarray, x: dict) -> dict:
    late, below = x["y"] >= THRESHOLD, np.nan_to_num(x["f"]) < THRESHOLD
    q = np.clip(p, 1e-6, 1 - 1e-6)
    w = below & (p >= 0.8)
    return {"loss": float(-np.log(np.where(late, q, 1 - q)).mean()), "right at 3%": right_at(p[below], late[below], 0.03),
            "n": int(w.sum()), "right": float(late[w].mean()), "caught": float(late[w].sum() / late[below].sum())}


def departed(z: np.ndarray, x: dict, today: dt.date, lines: int) -> np.ndarray:
    """Lines whose last two weeks were clearly later (1, or 2 by 20 points and more) or better (-1, -2) than
    the network said. Trains go wrong together, so whole days are the unit of chance."""
    age = (np.datetime64(today) - x["date"].astype("datetime64[D]")).astype(int)
    r = (age >= 1) & (age <= 14)
    off, at = (x["y"][r] >= THRESHOLD) - 1 / (1 + np.exp(-z[r])), x["line"][r].astype(int)
    by_day = np.bincount(at * 15 + age[r], off, lines * 15).reshape(lines, 15)
    n = np.bincount(at, minlength=lines)
    mean, sure = by_day.sum(1) / np.maximum(n, 1), np.abs(by_day.sum(1)) >= 2 * np.sqrt((by_day**2).sum(1))
    found = np.sign(mean) * (1 + (np.abs(mean) >= 0.2)) * (sure & (n >= 100) & (np.abs(mean) >= 0.1))
    found[0] = 0  # Not a line, but all that the model does not know.
    return found


def replay(name: str) -> None:
    """The network of the first day of a month, with recent shifts from the day before each week."""
    con, t0 = connect("2500MB", 5), time.time()
    first, where = month_of(name)
    known = network.history(con, USUAL, first)
    model = network.train(network.moments(con, FILES, known, network.sample(con, FILES, first)), known)
    x = network.moments(con, FILES, model, where)
    recent = network.moments(con, FILES, model, f"date < date '{first}' + 31 and date >= date '{first}' - {network.RECENT_DAYS}")
    z, expected = network.network(model, x)
    said = network.network(model, recent)[0]
    plain = 1 / (1 + np.exp(-z))
    days, seen = x["date"].astype("datetime64[D]"), recent["date"].astype("datetime64[D]")
    follow = {7: plain.copy(), 1: plain.copy(), 31: plain.copy()}
    changed = np.zeros(len(z))
    for step, p in follow.items():
        for day in range(0, 31, step):
            today = first + dt.timedelta(day)
            now = (days >= np.datetime64(today)) & (days < np.datetime64(today + dt.timedelta(step)))
            if now.any():
                before = (seen < np.datetime64(today)) & (seen >= np.datetime64(today) - np.timedelta64(network.RECENT_DAYS, "D"))
                network.recent_shifts(model, {k: v[before] for k, v in recent.items()}, today, said[before])
                p[now] = network.predict(model, {k: v[now] for k, v in x.items()})[0]
                if step == 7:
                    changed[now] = departed(said, recent, today, len(model["lines"]) + 1)[x["line"][now]]
    np.savez(OUT / f"replay-{name}.npz", p=follow[7], daily=follow[1], monthly=follow[31], plain=plain, expected=expected, changed=changed,
             day=days.astype(int), **{k: x[k] for k in ("y", "f", "hour", "sbahn", "line", "lead", "d0")}, weekday=x["day"], names=np.array(["", *model["lines"]]))
    print(name, f"{time.time() - t0:.0f} s", {k: scores(p, x) for k, p in (("as it ships", follow[7]), ("without the last weeks", plain))}, flush=True)


def kinds(name: str) -> None:
    """The same past, the same four million examples and the same test month for every kind of model."""
    import lightgbm as lgb

    con, t0 = connect("2500MB", 5), time.time()
    first, where = month_of(name)
    known = network.history(con, USUAL, first)
    a = network.moments(con, FILES, known, network.sample(con, FILES, first))
    b = network.moments(con, FILES, known, where)
    late, out = a["y"] >= THRESHOLD, {}

    def keep(kind: str, p: np.ndarray) -> None:
        out[kind] = scores(p, b)
        print(name, kind, {k: round(v, 4) for k, v in out[kind].items()}, f"{time.time() - t0:.0f} s", flush=True)

    situation = lambda x: np.where(~np.isnan(x["d0"]), 0, np.where(~np.isnan(x["fi"]) & (x["overdue"] == 0), 1, 2))

    def cell(x):
        """What DB shows, what the train or its incoming train shows, how far ahead: about 1,100 cells."""
        s, own = situation(x), np.nan_to_num(np.where(situation(x) == 0, x["d0"], x["fi"] - x["gap"] + 4))
        parts = ((np.digitize(np.nan_to_num(x["f"]), (1, 2, 3, 4, 5, 7, 10, 15)), 9), (np.where(s == 2, 0, np.digitize(own, (1, 3, 5, 7, 10, 15))), 7), (np.digitize(x["lead"], (20, 40)), 3), (s, 3), (x["sbahn"].astype(int), 2))
        at = np.zeros(len(s), "i8")
        for v, n in parts:
            at = at * n + v
        return at

    n, k = np.bincount(cell(a), minlength=1200), np.bincount(cell(a), late, 1200)
    q = (k + 20 * late.mean()) / (n + 20)
    said = np.bincount(a["line"], q[cell(a)], len(known["lines"]) + 1)
    factor = (np.bincount(a["line"], late, len(said)) + 50) / (said + 50)
    keep("table", np.clip(q[cell(b)] * factor[b["line"]], 0, 0.999))

    grid = lambda x: np.column_stack([network.inputs(x), network.hour_of_week(x) % 24])
    options = {"objective": "binary", "learning_rate": 0.1, "num_leaves": 127, "min_data_in_leaf": 300, "max_bin": 127, "verbose": -1, "num_threads": 5, "seed": 1}
    booster = lgb.train(options, lgb.Dataset(grid(a), late), 200)
    keep("boosted trees", booster.predict(grid(b)))
    keep("network", 1 / (1 + np.exp(-network.network(network.train(a, known), b)[0])))
    (OUT / f"kinds-{name}.json").write_text(json.dumps(out, indent=1))


def spans(name: str) -> None:
    con, out = connect("2500MB", 5), {}
    first, where = month_of(name)
    half_life = network.HALF_LIFE
    for label, days, fade in (("1 month", 30, 1e6), ("3 months", 91, 1e6), ("6 months", 182, 1e6), ("9 months", 273, 1e6), ("12 months", 365, 1e6),
                              ("12 months, half after 60 days", 365, 60), ("12 months, half after 120 days", 365, 120), ("12 months, half after 240 days", 365, 240)):
        network.HALF_LIFE = fade
        known = network.history(con, USUAL, first, days)
        a = network.moments(con, FILES, known, network.sample(con, FILES, first, f"(date >= date '{first}' - {days})::int * {network.fading(first, fade)}"))
        # A short past has fewer examples, so go over them more often.
        model = network.train(a, known, epochs=min(6, max(3, round(3 * network.EXAMPLES / len(a["y"])))))
        x = network.moments(con, FILES, model, where)
        out[label] = {"examples": len(a["y"]), **scores(1 / (1 + np.exp(-network.network(model, x)[0])), x)}
        print(name, label, out[label], flush=True)
    network.HALF_LIFE = half_life
    (OUT / f"past-{name}.json").write_text(json.dumps(out, indent=1))


def weeks(of: dict, name: str) -> list[dict]:
    """One line week by week: how often it was late, and what was said with and without the recent shifts."""
    found = []
    for x in of.values():
        w = x["names"][x["line"]] == name
        found.append(np.column_stack([x[k][w] for k in ("day", "y", "plain", "p")]))
    day, y, plain, p = np.concatenate(found).T
    week = (day.astype(int) + 3) // 7  # Weeks begin on Monday.
    return [{"week": f"{dt.date(1970, 1, 1) + dt.timedelta(int(i) * 7 - 3)}", "n": int(m.sum()), "late": float((y[m] >= THRESHOLD).mean()), "without": float(plain[m].mean()), "with": float(p[m].mean())}
            for i in np.unique(week) if (m := week == i).any()]


def report() -> None:
    """What the report quotes, from the replayed months."""
    months = sorted(p.stem[7:] for p in OUT.glob("replay-*.npz"))
    of = {m: dict(np.load(OUT / f"replay-{m}.npz")) for m in months}
    december = of["2026-12"]
    new = december["day"] >= (NEW_TIMETABLE - dt.date(1970, 1, 1)).days
    join = lambda parts: {k: np.concatenate([p[k] for p in parts]) for k in parts[0] if k not in ("names", "line")}
    sets = {"Sep-Nov": join([of[m] for m in ("2026-09", "2026-10", "2026-11")]), "14-23 Dec": {k: v[new] for k, v in december.items() if k != "names"}, "May-Nov": join([of[m] for m in months if m < "2026-12"])}
    out = {}
    for name, x in sets.items():
        late, shown, kind = x["y"] >= THRESHOLD, np.nan_to_num(x["f"]), x["sbahn"] == 1
        row = {"moments": len(late), "days": len(np.unique(x["day"])), "late": float(late.mean()), "warnings": {}, "miss": {}, "hours": {}, "calibration": []}
        for part, where in (("below", shown < THRESHOLD), ("fine", shown <= 1)):
            for tau in (0.6, 0.7, 0.8, 0.85, 0.9):
                w = where & (x["p"] >= tau)
                row["warnings"][f"{part}|{tau}"] = {"n": int(w.sum()), "right": float(late[w].mean()), "range": interval(x["day"], w, late), "nearly": float((x["y"][w] >= 3).mean()), "caught": float(late[w].sum() / late[where].sum())}
        for part, w in (("all", kind | True), ("regional", ~kind), ("sbahn", kind)):
            row["miss"][part] = {DB_ONLY: float(np.abs(shown - x["y"])[w].mean()), "network": float(np.abs(x["expected"] - x["y"])[w].mean())}
        for part, a, b in (("night", 0, 6), ("morning", 6, 10), ("midday", 10, 15), ("rush", 15, 19), ("evening", 19, 24)):
            for day, wd in (("weekday", x["weekday"] == 0), ("weekend", x["weekday"] > 0)):
                m = (x["hour"] >= a) & (x["hour"] < b) & wd
                w = m & (shown < THRESHOLD) & (x["p"] >= 0.8)
                row["hours"][f"{part}|{day}"] = {"n": int(w.sum()), "right": float(late[w].mean()) if w.any() else None, "range": interval(x["day"], w, late) if w.sum() > 50 else None,
                                                  "said": float(x["p"][m].mean()), "late": float(late[m].mean())}
        row["calibration"] = [{"said": float(x["p"][m].mean()), "was": float(late[m].mean()), "n": int(m.sum())} for b in range(10) if (m := (x["p"] >= b / 10) & (x["p"] < (b + 1) / 10 + (b == 9))).any()]
        row["lead"] = {str(a): {DB_ONLY: float(np.abs(shown - x["y"])[m].mean()), "network": float(np.abs(x["expected"] - x["y"])[m].mean())}
                       for a, b in ((0, 15), (15, 30), (30, 45), (45, 61)) if (m := (x["lead"] >= a) & (x["lead"] < b)).any()}
        row["all warnings"] = [{"tau": t / 100, "right": float(late[w].mean()), "caught": float(late[w].sum() / late.sum())} for t in range(30, 96, 5) if (w := x["p"] >= t / 100).any()]
        db = shown >= THRESHOLD
        row["DB warns"] = {"right": float(late[db].mean()), "caught": float(late[db].sum() / late.sum())}
        w = x["p"] >= np.quantile(x["p"], 1 - db.mean())
        row["as many warnings as DB"] = {"right": float(late[w].mean()), "caught": float(late[w].sum() / late.sum())}
        out[name] = row
    # Lines that had changed, picked before the week they are judged on.
    follow = {}
    for m in months:
        x, late = of[m], of[m]["y"] >= THRESHOLD
        loss = lambda p, w, late=late: float(-np.log(np.clip(np.where(late, p, 1 - p), 1e-6, 1))[w].mean())
        follow[m] = {part: {"share": float(w.mean()), **{k: loss(x[k], w) for k in ("plain", "monthly", "p", "daily")}, "late": float(late[w].mean()), "said without": float(x["plain"][w].mean()), "said with": float(x["p"][w].mean())}
                     for part, w in (("all", late | True), ("got worse", x["changed"] > 0), ("got much worse", x["changed"] > 1), ("got better", x["changed"] < 0)) if w.any()}
    out["follow"] = follow
    out["one line"] = {"line": EXAMPLE, "weeks": weeks(of, EXAMPLE)}
    (OUT / "network.json").write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    mode, *given = sys.argv[1:]
    if mode == "report":
        report()
    for one in given:
        {"gather": gather, "replay": replay, "kinds": kinds, "past": spans}[mode](one)
