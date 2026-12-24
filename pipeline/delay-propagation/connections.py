"""Step 5b. Single connections: where on a line delays arise and are made up, and how much of what
sets connections apart is the operator, the line, or the pair of stops.

    step-M   change of delay between one stop and the next, per line, by the delay before

Usage: connections.py 2025-11 2025-12 ...   -> $DELAY_CACHE/results/connections.json
"""

import json
import sys
import time

import numpy as np

from common import CACHE, connect
from history import CATEGORY, LINE, SETTLED

SLICES = 4
# RB47 from Uelzen to Braunschweig, for the stop-by-stop table.
RB47 = "X2|RB47"


def steps(month: str) -> None:
    out, t0 = CACHE / "tables", time.time()
    target = out / f"step-{month}.parquet"
    if target.exists():
        return
    con = connect("1500MB", 4)
    con.execute(f"""create temp table run as select tid, {LINE} as line, {CATEGORY} as cat
        from '{out}/runs-{month}.parquet' where not regexp_matches(type, '(?i)bus')""")
    con.execute(f"""create temp table hours as select date_trunc('hour', pd) as h from '{out}/stops-{month}*.parquet'
        where cd is not null and not coalesce(xd, false) group by 1 having avg(vd::int) >= {SETTLED}""")
    con.execute("create temp table step (line varchar, cat varchar, eva int, nxt int, band tinyint, n int, change int, late int, dwell int, dwells int)")
    for part in range(SLICES):
        # Delay on leaving, or on arriving at a train's last stop. `dwell` is what the wait at the next stop adds.
        con.execute(f"""insert into step
            with s as (
                select s.tid, s.sn, r.line, r.cat, s.eva, coalesce(s.pd, s.pa) as p,
                    case when s.va and not coalesce(s.xa, false) then date_diff('minute', s.pa, s.ca) end as a,
                    case when s.pd is not null and s.vd and not coalesce(s.xd, false) then date_diff('minute', s.pd, s.cd)
                         when s.pd is null and s.va and not coalesce(s.xa, false) then date_diff('minute', s.pa, s.ca) end as d
                from '{out}/stops-{month}*.parquet' s join run r using (tid)
                where s.tid % {SLICES} = {part} and s.planned and r.cat <> 'long'),
            k as (select *, lead(eva) over w as nxt, lead(d) over w as d2, lead(a) over w as a2, lead(p) over w as p2
                from s window w as (partition by tid order by sn))
            select line, cat, eva, nxt, case when d <= 1 then 0 when d < 5 then 2 when d < 10 then 5 else 10 end, count(*),
                sum(greatest(least(d2 - d, 30), -30)), sum((d2 >= 5)::int), sum(greatest(least(d2 - a2, 30), -30)), count(d2 - a2)
            from k where nxt is not null and d between -10 and 240 and d2 between -10 and 240
                and date_trunc('hour', p) in (select h from hours) and date_trunc('hour', p2) in (select h from hours) group by all""")
    con.execute(f"copy step to '{target}' (compression zstd)")
    print(month, con.execute("select sum(n) from step").fetchall()[0][0], f"{time.time() - t0:.0f} s", flush=True)


def shares(rows: list[tuple]) -> dict:
    """Variance that lasts from one half of the data to the other, split by level. Two halves with
    their own chance errors agree only in what is really there, so their covariance is free of noise."""
    line, n1, k1, n2, k2 = zip(*rows)
    operator = np.unique([v.split("|")[0] for v in line], return_inverse=True)[1]
    line = np.unique(line, return_inverse=True)[1]
    n1, k1, n2, k2 = (np.array(v, float) for v in (n1, k1, n2, k2))
    w, a, b = n1 + n2, k1 / n1, k2 / n2
    mean = lambda v, at: (np.bincount(at, w * v) / np.bincount(at, w))[at]
    both = lambda u, v: float(((u - np.average(u, weights=w)) * (v - np.average(v, weights=w)) * w).sum() / w.sum())
    parts = [both(mean(a, operator), mean(b, operator)), both(mean(a, line) - mean(a, operator), mean(b, line) - mean(b, operator)), both(a - mean(a, line), b - mean(b, line))]
    return {"pairs": len(rows), "lines": int(line.max()) + 1, "mean": float((k1 + k2).sum() / w.sum()), "spread": sum(parts) ** 0.5,
            **{name: part / sum(parts) for name, part in zip(("operator", "line", "pair of stops"), parts)}}


def main(months: list[str]) -> None:
    for month in months:
        steps(month)
    con = connect("2500MB", 6)
    middle = months[len(months) // 2]
    out: dict[str, object] = {"months": months, "halves_split_at": middle}
    listed = lambda kind, tail: "read_parquet([" + ", ".join(f"'{CACHE}/tables/{kind}-{m}{tail}'" for m in months) + "], filename=true)"
    month_of = r"regexp_extract(filename, '-(\d{4}-\d\d)\.', 1)"
    con.execute(f"create temp table name as select eva::int as eva, any_value(station_name) as name from '{CACHE}/monthly/data-{months[-1]}.parquet' group by 1")
    con.execute(f"create temp table s as select * exclude (filename), {month_of} >= '{middle}' as second from {listed('step', '.parquet')}")

    def table(sql: str) -> list[dict]:
        found = con.execute(sql).fetchall()
        return [dict(zip([d[0] for d in con.description], row)) for row in found]

    # Sections, for trains 5-9 minutes late: enough cases in both halves, and the two halves agree.
    con.execute("""create temp table section as select line, cat, eva, nxt, sum(n) as n,
            sum(change) filter (not second) / sum(n) filter (not second) as first_half, sum(change) filter (second) / sum(n) filter (second) as second_half,
            sum(change) / sum(n) as change, sum(late) / sum(n) as late
        from s where band = 5 group by 1, 2, 3, 4 having sum(n) filter (not second) >= 100 and sum(n) filter (second) >= 100""")
    out["sections"] = table("select count(*) as n, corr(first_half, second_half) as agree, quantile_cont(change, 0.05) as p5, median(change) as p50, quantile_cont(change, 0.95) as p95 from section")[0]
    for key, order, low in (("adds", "desc", "least"), ("makes_up", "asc", "greatest")):
        out[key] = table(f"""select line, cat, a.name as "from", b.name as "to", n::bigint as n, first_half, second_half, change, late
            from section x join name a on a.eva = x.eva join name b on b.eva = x.nxt order by {low}(first_half, second_half) {order} limit 25""")
    out["rb47"] = table(f"""select a.name as "from", b.name as "to", sum(n)::bigint as n, sum(change) / sum(n) as change, sum(dwell) / sum(dwells) as dwell,
            sum(change) filter (not second) / sum(n) filter (not second) as first_half, sum(change) filter (second) / sum(n) filter (second) as second_half,
            sum(n) filter (band = 5)::bigint as n_behind, sum(change) filter (band = 5) / sum(n) filter (band = 5) as change_behind, sum(late) filter (band = 5) / sum(n) filter (band = 5) as late_behind,
            sum(late) filter (band < 5) / sum(n) filter (band < 5) as newly_late
        from s join name a on a.eva = s.eva join name b on b.eva = s.nxt where line = '{RB47}' group by 1, 2 having sum(n) >= 500 order by n desc""")
    # Still 5 or more late half an hour on, given 5-9 late.
    out["variance"] = {}
    for cat in ("regional", "sbahn"):
        found = con.execute(f"""with p as (select line, src, eva, {month_of} >= '{middle}' as second, n, n5 from {listed('prop', '.*.parquet')} where ahead = 30 and band = 5 and cat = '{cat}')
            select line, sum(n) filter (not second), sum(n5) filter (not second), sum(n) filter (second), sum(n5) filter (second) from p
            group by line, src, eva having sum(n) filter (not second) >= 50 and sum(n) filter (second) >= 50""").fetchall()
        out["variance"][cat] = shares(found)
    (CACHE / "results").mkdir(exist_ok=True)
    (CACHE / "results" / "connections.json").write_text(json.dumps(out, indent=1, ensure_ascii=False, default=float))
    print(json.dumps({k: out[k] for k in ("sections", "variance")}, indent=1))


if __name__ == "__main__":
    main(sys.argv[1:])
