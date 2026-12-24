"""The shipped model: a small neural network, and on top of it what the last weeks say.

The network sees what the station feeds say now, how late the line and stop usually are, and a
short learned vector for each operator, line and hour. It gives the log-odds of being five or
more minutes late, and the delay to expect. It learns from a year in which old days count less.

It is slow to notice that a line has changed, so four small numbers per operator and line follow
the last weeks (`recent_shifts`). Construction, a new timetable or a change of operator shows up
there within days, and fades again within weeks.

`inputs` and `predict` are repeated by `src/likely-late.ts`.
"""

import base64
import datetime as dt
from pathlib import Path

import numpy as np

from history import CATEGORY, LINE, SETTLED

THRESHOLD = 5  # Minutes from which a train is late.
CATEGORIES = ("regional", "sbahn")
DAYS = ("weekday", "saturday", "sunday")
YEAR = 365
# Days after which a day counts half: for the network and history, and for the recent shifts.
HALF_LIFE, RECENT_HALF_LIFE = 120, 14
RECENT_DAYS = 70
# So many cases an operator or line has to have before its own weeks outweigh "no change". Lower, and
# lines follow chance; higher, and one that was always punctual stays so on paper when it breaks down.
RECENT_STRENGTH = {"operator": 200, "line": 50}
EXAMPLES = 4_000_000
VECTORS = {"operator": 6, "line": 10, "hour": 4}
HIDDEN = (192, 64)
HOURS = len(CATEGORIES) * len(DAYS) * 24
# A line is known from this many departures. A stop is listed where it differs this much from its line.
MIN_CASES, WORTH_LISTING = 100, 3
ATTRIBUTION = "Derived from Deutsche Bahn timetable data collected by piebro/deutsche-bahn-data, CC BY 4.0"


# What usually happens


def history(con, usual: str, before: dt.date, days: int = YEAR) -> dict:
    """Percent of departures five or more late per line and stop, over the year before a day."""
    con.execute(f"""create or replace temp table h as
        select line, any_value(cat) as cat, eva, sum(n) as cases, sum(n * w) as n, sum(n5 * w) as n5
        from (select *, 0.5 ^ (date_diff('day', day, date '{before}') / {HALF_LIFE}) as w from read_parquet('{usual}')
              where day < date '{before}' and day >= date '{before}' - {days}) group by line, eva""")
    con.execute("""create or replace temp table l as with c as (select cat, sum(n5) / sum(n) as q from h group by 1)
        select line, sum(cases) as cases, (sum(n5) + 500 * sum(n * q) / sum(n)) / (sum(n) + 500) as q
        from h join c using (cat) group by 1""")
    lines = {line: {"late": round(q * 100), "cases": int(n)} for line, n, q in
             con.execute(f"select line, cases, q from l where cases >= {MIN_CASES} order by line").fetchall()}
    for line, eva, q in con.execute(f"""select line, eva, (n5 + 100 * q) / (n + 100) from h join l using (line)
            where h.cases >= {MIN_CASES} order by line, eva""").fetchall():
        if line in lines and abs(round(q * 100) - lines[line]["late"]) >= WORTH_LISTING:
            lines[line].setdefault("stops", {})[str(eva)] = round(q * 100)
    return {"unknown": round(100 * con.execute("select sum(n5) / sum(n) from h").fetchall()[0][0]), "lines": lines}


# Moments, with what a model knows of their lines


def fading(start: dt.date, half_life: float = HALF_LIFE) -> str:
    """SQL for how much a day before `start` counts."""
    return f"0.5 ^ (date_diff('day', date, date '{start}') / {half_life})"


def sample(con, files: str, start: dt.date, weight: str | None = None) -> str:
    """SQL for the examples to learn from: moments of the year before a day, likelier the more they weigh."""
    weight = weight or fading(start)
    past = f"date < date '{start}' and date >= date '{start}' - {YEAR}"
    total = con.execute(f"select sum({weight}) from read_parquet('{files}') where {past}").fetchall()[0][0]
    return f"{past} and u < {65536 * min(1, EXAMPLES / total)}::double * {weight}"


def moments(con, files: str, known: dict, where: str) -> dict[str, np.ndarray]:
    """Rows of `moments-*.parquet` as columns. Lines and operators become numbers: their place in
    `known`, counted from 1, or 0 where the model has never met them."""
    import pyarrow as pa

    lines = list(known["lines"])
    operators = sorted({line.split("|")[0] for line in lines})
    con.register("known_line", pa.table({"line": lines, "i": pa.array(range(1, len(lines) + 1), pa.int32()), "late": pa.array([known["lines"][n]["late"] for n in lines], pa.float32())}))
    con.register("known_operator", pa.table({"owner": operators, "o": pa.array(range(1, len(operators) + 1), pa.int32())}))
    stops = [(n, int(eva), q) for n in lines for eva, q in known["lines"][n].get("stops", {}).items()]
    con.register("known_stop", pa.table({"line": pa.array([s[0] for s in stops], pa.string()), "eva": pa.array([s[1] for s in stops], pa.int32()), "at": pa.array([s[2] for s in stops], pa.float32())}))
    x = con.execute(f"""select m.* exclude (line, owner), coalesce(i, 0) as line, coalesce(o, 0) as operator,
            coalesce("at", late, {known["unknown"]})::float as usual, coalesce(late, {known["unknown"]})::float as usual_line
        from (select * from read_parquet('{files}') where {where}) m
            left join known_line using (line) left join known_stop using (line, eva) left join known_operator using (owner)
        order by m.t, m.u, line, m.eva -- training depends a little on the order of rows, so fix it
    """).fetchnumpy()
    return {k: np.ma.filled(v.astype("f4"), np.nan) if np.ma.isMaskedArray(v) and v.dtype.kind == "f" else np.ma.getdata(v) for k, v in x.items()}


INPUTS = ("silent", "shown", "shown log", "shown to 5", "lead", "seen", "seen log", "more", "run", "since", "tight", "tight more",
          "incoming", "gap", "arrived", "incoming seen", "ride", "arrival", "here", "around", "usual", "usual line",
          "turnaround", "no lead", "sbahn", "weekend")


def inputs(x: dict) -> np.ndarray:
    """One column for each of `INPUTS`, all of them about -3 to 3."""
    some, late = np.nan_to_num, lambda v: np.clip(np.nan_to_num(v), -5, 60)
    log = lambda v: np.sign(v) * np.log1p(np.abs(v))
    # Averages of few trains count for little.
    mean = lambda v, n, weight: some(v) * some(n) / (some(n) + weight)
    usual = lambda v: np.log(np.clip(v, 0.5, 99.5) / (100 - np.clip(v, 0.5, 99.5)))
    under_way = ~np.isnan(x["d0"])
    turning = ~under_way & ~np.isnan(x["fi"]) & (x["overdue"] == 0)
    f, seen, run = late(x["f"]), np.where(under_way, late(x["d0"]), 0), np.where(under_way, np.minimum(some(x["run"]), 120), 0)
    # Minutes the incoming train eats into the planned turnaround.
    tight = np.where(turning, np.clip(some(x["fi"]) - some(x["gap"]), -30, 30), -30)
    return np.column_stack([
        np.isnan(x["f"]), f / 10, log(f), np.clip(f - 4, 0, 1), x["lead"] / 60,
        seen / 10, log(seen), np.where(under_way, np.clip(seen - f, 0, 20), 0) / 10, run / 60, np.where(under_way, np.clip(run - x["lead"] - seen, 0, 30), 0) / 30,
        tight / 10, np.where(turning, np.clip(tight + 4 - f, 0, 20), 0) / 10,
        np.where(turning, late(x["fi"]), 0) / 10, np.where(turning, np.clip(some(x["gap"]), -10, 60), 0) / 30, turning & (x["arrived"] == 1), np.where(turning, late(x["di"]), 0) / 10,
        np.minimum(some(x["ride"]), 60) / 60, x["arrival"], mean(x["here"], x["n_here"], 1) / 10, mean(x["around"], x["n_around"], 3) / 10,
        usual(x["usual"]), usual(x["usual_line"]), turning, ~under_way & ~turning, x["sbahn"], x["day"] > 0,
    ]).astype("f4")


def hour_of_week(x: dict) -> np.ndarray:
    """Type of train, type of day and hour, as one number."""
    return x["sbahn"].astype("i4") * 72 + x["day"].astype("i4") * 24 + x["hour"].astype("i4")


def shift_terms(x: dict) -> np.ndarray:
    """What an operator or line can differ in: its lateness where DB shows under and over five minutes, and what
    becomes of a delay DB does not pass on, of the train itself or of its incoming train."""
    f = np.maximum(np.nan_to_num(x["f"]), 0)
    under_way = ~np.isnan(x["d0"])
    turning = ~under_way & ~np.isnan(x["fi"]) & (x["overdue"] == 0)
    trail = np.where(under_way, np.clip(np.nan_to_num(x["d0"]) - f, 0, 10), 0)
    turn = np.where(turning, np.clip(np.nan_to_num(x["fi"]) - np.nan_to_num(x["gap"]) + 4 - f, 0, 10), 0)
    return np.column_stack([f < THRESHOLD, f >= THRESHOLD, trail / 5, turn / 5]).astype("f4")


# Fitting


def train(x: dict, known: dict, epochs: int = 3, batch: int = 8192, seed: int = 1) -> dict:
    """The network's part of the model file, from moments of the past."""
    import torch

    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    X = inputs(x)
    # An input that never changes gets no weight worth speaking of, rather than a huge one.
    mean, spread = X.mean(0), np.where(X.std(0) > 0.01, X.std(0) + 1e-3, 1)
    names = {"operator": x["operator"], "line": x["line"], "hour": hour_of_week(x)}
    lines = list(known["lines"])
    operators = sorted({line.split("|")[0] for line in lines})
    sizes = {"operator": len(operators) + 1, "line": len(lines) + 1, "hour": HOURS}
    # Vector 0 is all zeros and stands for a name the model has never met.
    learned = torch.nn.ModuleDict({k: torch.nn.Embedding(sizes[k], d, padding_idx=None if k == "hour" else 0) for k, d in VECTORS.items()})
    for k, table in learned.items():
        torch.nn.init.normal_(table.weight, 0, 0.01)
        if k != "hour":
            table.weight.data[0] = 0
    widths = (X.shape[1] + sum(VECTORS.values()), *HIDDEN, 2)
    layers = torch.nn.ModuleList(torch.nn.Linear(a, b) for a, b in zip(widths, widths[1:]))

    def forward(numbers, at):
        h = torch.cat([numbers, *(learned[k](at[k]) for k in VECTORS)], 1)
        for layer in layers[:-1]:
            h = torch.relu(layer(h))
        return layers[-1](h)

    numbers = torch.from_numpy((X - mean) / spread)
    at = {k: torch.from_numpy(v.astype("i8")) for k, v in names.items()}
    late = torch.from_numpy((x["y"] >= THRESHOLD).astype("f4"))
    minutes = torch.from_numpy(np.clip(x["y"], -5, 60).astype("f4") / 5)
    steps = max(1, len(late) // batch)
    rate = 6e-3
    optimizer = torch.optim.AdamW([{"params": learned.parameters(), "weight_decay": 0.5}, {"params": layers.parameters(), "weight_decay": 1e-4}], lr=rate / 3)
    schedule = torch.optim.lr_scheduler.OneCycleLR(optimizer, rate, total_steps=epochs * steps + 1)
    for _ in range(epochs):
        shuffled = torch.from_numpy(rng.permutation(len(late)))
        for i in range(steps):
            j = shuffled[i * batch : (i + 1) * batch]
            own = {k: v[j] for k, v in at.items()}
            # Now and then a name is hidden, so that the network knows what to do without one.
            hidden = torch.rand(len(j)) < 0.03
            own["line"] = torch.where(hidden, 0, own["line"])
            own["operator"] = torch.where(hidden & (torch.rand(len(j)) < 0.5), 0, own["operator"])
            out = forward(numbers[j], own)
            # The median delay has the smallest average miss, which is what L1 looks for.
            loss = torch.nn.functional.binary_cross_entropy_with_logits(out[:, 0], late[j]) + 0.15 * (out[:, 1] - minutes[j]).abs().mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            schedule.step()
    weights = [(layer.weight.detach().numpy().astype("f8"), layer.bias.detach().numpy().astype("f8")) for layer in layers]
    # Take the plain inputs, and give minutes, so that nobody has to know of `mean` and `spread`.
    first, constant = weights[0]
    n = X.shape[1]
    constant = constant - first[:, :n] @ (mean / spread)
    first = np.column_stack([first[:, :n] / spread, first[:, n:]])
    tables, start = {}, n
    for k, d in VECTORS.items():
        table = learned[k].weight.detach().numpy().astype("f8")
        size = np.abs(table).max(0) + 1e-9
        tables[k] = np.round(table / size * 127).astype("i1")
        first[:, start : start + d] *= size / 127
        start += d
    last, end = weights[-1]
    weights = [(first, constant), *weights[1:-1], (last * [[1], [5]], end * [1, 5])]
    return {
        "inputs": list(INPUTS),
        "layers": [packed(w, b) for w, b in weights],
        "hours": text(tables["hour"]),
        "operators": {o: {"vector": text(tables["operator"][i + 1])} for i, o in enumerate(operators)},
        "lines": {line: {**known["lines"][line], "vector": text(tables["line"][i + 1])} for i, line in enumerate(lines)},
        "unknown": known["unknown"],
    }


def text(whole: np.ndarray) -> str:
    return base64.b64encode(whole.astype("i1").tobytes()).decode()


def packed(w: np.ndarray, b: np.ndarray) -> dict:
    """A layer in whole numbers up to 127, with a factor for each input."""
    size = np.abs(w).max(0) / 127 + 1e-12
    return {"factors": [float(f"{v:.5g}") for v in size], "weights": text(np.round(w / size)), "constants": [float(f"{v:.5g}") for v in b]}


def fit_shifts(X: np.ndarray, z: np.ndarray, late: np.ndarray, at: dict[str, np.ndarray], weight: np.ndarray, rounds: int = 7) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """One number per group for each column of `X`, added to the log-odds `z`: first for each operator, then
    for what is left by line. Gives the groups that got any, and their numbers. Group -1 gets none."""
    out, k = {}, X.shape[1]
    X, z = X.astype("f8"), z.astype("f8")
    for level, strength in RECENT_STRENGTH.items():
        names, own = np.unique(at[level], return_inverse=True)
        total = lambda v, own=own, n=len(names): np.bincount(own, v, n)
        B = np.zeros((len(names), k))
        for _ in range(rounds):
            q = 1 / (1 + np.exp(-z - (X * B[own]).sum(1)))
            slope = np.column_stack([total(weight * X[:, a] * (late - q)) for a in range(k)])
            bend = np.stack([total(weight * q * (1 - q) * X[:, a] * X[:, b]) for a in range(k) for b in range(k)], 1).reshape(-1, k, k)
            B += np.linalg.solve(bend + strength * np.eye(k), (slope - strength * B)[..., None])[..., 0]
        B = np.round(B, 2)
        B[names < 0] = 0
        z = z + (X * B[own]).sum(1)
        used = B.any(1)
        out[level] = names[used], B[used]
    return out


def recent_shifts(model: dict, x: dict, today: dt.date, z: np.ndarray | None = None) -> None:
    """What the last weeks say against the network, added to each operator and line of the model.
    `z` is what the network says of `x`, for those who know it already."""
    for entry in (*model["operators"].values(), *model["lines"].values()):
        entry.pop("shift", None)
    z = network(model, x)[0] if z is None else z
    age = (np.datetime64(today) - x["date"].astype("datetime64[D]")).astype(int)
    at = {k: x[k].astype("i8") - 1 for k in RECENT_STRENGTH}  # -1, a name not met, gets nothing.
    tables = fit_shifts(shift_terms(x), z, x["y"] >= THRESHOLD, at, 0.5 ** (age / RECENT_HALF_LIFE))
    for level, entries in (("operator", list(model["operators"].values())), ("line", list(model["lines"].values()))):
        for i, b in zip(*tables[level]):
            entries[i]["shift"] = [int(v) if v == int(v) else float(v) for v in b.round(2)]


# Using it


def vectors(entries: dict) -> np.ndarray:
    """One row per operator or line, after a first row of zeros for those not in the model."""
    rows = [np.frombuffer(base64.b64decode(e["vector"]), "i1") for e in entries.values()]
    return np.vstack([np.zeros_like(rows[0]), *rows]).astype("f4")


def shifts(entries: dict) -> np.ndarray:
    none = [0] * 4
    return np.array([none, *(e.get("shift", none) for e in entries.values())], "f4")


def network(model: dict, x: dict) -> tuple[np.ndarray, np.ndarray]:
    """Log-odds of being late and the expected delay, before the recent shifts."""
    if tuple(model["inputs"]) != INPUTS:
        raise ValueError("The model was trained on other inputs than this code computes")
    operators, lines = vectors(model["operators"]), vectors(model["lines"])
    hours = np.frombuffer(base64.b64decode(model["hours"]), "i1").reshape(HOURS, -1).astype("f4")
    layers = [(np.frombuffer(base64.b64decode(v["weights"]), "i1").reshape(len(v["constants"]), -1) * np.array(v["factors"], "f4"), np.array(v["constants"], "f4")) for v in model["layers"]]
    out = []
    for i in range(0, len(x["lead"]), 200_000):
        part = {k: v[i : i + 200_000] for k, v in x.items()}
        h = np.column_stack([inputs(part), operators[part["operator"]], lines[part["line"]], hours[hour_of_week(part)]])
        for w, b in layers[:-1]:
            h = np.maximum(h @ w.T + b, 0)
        out.append(h @ layers[-1][0].T + layers[-1][1])
    both = np.concatenate(out).astype("f8") if out else np.zeros((0, 2))
    return both[:, 0], both[:, 1]


def predict(model: dict, x: dict) -> tuple[np.ndarray, np.ndarray]:
    """The chance of being five or more minutes late, and the expected delay."""
    z, expected = network(model, x)
    shift = shifts(model["operators"])[x["operator"]] + shifts(model["lines"])[x["line"]]
    return 1 / (1 + np.exp(-z - (shift_terms(x) * shift).sum(1))), expected


def gather(con, month: str, target: Path) -> None:
    """What the network needs of a month's prediction moments, without long-distance trains."""
    con.execute(f"""copy (
        with raw as (select *, {CATEGORY} as cat, {LINE} as key,
                count(y) over w >= {SETTLED} * count(case when not cancelled then last end) over w as settled
            from read_parquet('{target.parent}/samples-{month}.*.parquet') window w as (partition by t, floor(lead / 10)))
        select t, p::date as date, (hash(tid, sn, t) % 65536)::usmallint as u, key as line, owner, eva, (cat = 'sbahn')::utinyint as sbahn,
            hour(p)::utinyint as hour, greatest(isodow(p) - 5, 0)::utinyint as day, lead::float as lead, y::float as y,
            (case when f is not null then greatest(least(f, 240), -10) end)::float as f, d0::float as d0, run::float as run, coalesce(op <= t, true)::utinyint as overdue,
            date_diff('minute', op, p)::float as ride, gap::float as gap, fi::float as fi, arrived::utinyint as arrived, di::float as di,
            arrival::utinyint as arrival, round(here, 2)::float as here, n_here::float as n_here, round(around, 2)::float as around, n_around::float as n_around
        from raw where settled and cat <> 'long' and y between -10 and 240 and (d0 is null or d0 between -10 and 240)
        order by line, eva, t
    ) to '{target}' (format parquet, compression zstd, compression_level 9)""")
