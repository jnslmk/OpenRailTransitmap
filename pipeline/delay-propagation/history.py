"""Step 4. What usually happens, per line and stop, as sums that add up across months.

    hist-M   delays by operator, line, stop, next stop, time of day
    prop-M   delays at a stop against the same train's delay 15, 30 and 45 minutes earlier

Only times DB still reported after they had passed count, and only in hours where that
holds for nearly all trains: DB drops passed stops after about 6.5 hours, and those still
there after a longer gap between two fetches are later than the rest.

Usage: history.py YYYY-MM [...]
"""

import sys
import time
from pathlib import Path

from common import CACHE, connect

SLICES = 6
SETTLED = 0.95
CATEGORY = """case when flag = 'F' or type in ('RJ', 'RJX', 'NJ', 'ECE', 'FLX', 'TGV', 'WB', 'EN') then 'long'
    when type in ('S', 'SBH') then 'sbahn' else 'regional' end"""
# Long-distance trains carry no line, so their product stands in for it. Until the
# timetable of 14 December 2025 most lines were bare numbers: `1` where it is now `S1`.
LINE = r"""owner || '|' || case when regexp_full_match(line, '\d+') and type in ('S', 'RB', 'RE')
    then type || line else coalesce(line, type) end"""


def settled_delays(con, month: str):
    """The delay of every train at every stop in table `s`, one slice of the trains at a time."""
    out = CACHE / "tables"
    con.execute(f"""create temp table run as select tid, {LINE} as line, {CATEGORY} as cat
        from '{out}/runs-{month}.parquet' where not regexp_matches(type, '(?i)bus')""")
    con.execute(f"""create temp table hours as select date_trunc('hour', pd) as h
        from '{out}/stops-{month}*.parquet' where cd is not null and not coalesce(xd, false) group by 1
        having avg(vd::int) >= {SETTLED}""")
    for part in range(SLICES):
        con.execute(f"""create or replace temp table s as
            select s.tid, r.line, r.cat, s.eva, coalesce(s.pd, s.pa) as p,
                lead(s.eva) over (partition by s.tid order by s.sn) as nxt,
                case when s.pd is not null and s.vd and not coalesce(s.xd, false) then date_diff('minute', s.pd, s.cd)
                     when s.pd is null and s.va and not coalesce(s.xa, false) then date_diff('minute', s.pa, s.ca) end as d
            from '{out}/stops-{month}*.parquet' s join run r using (tid)
            where s.tid % {SLICES} = {part} and s.planned""")
        con.execute("delete from s where d is null or d not between -10 and 240 "
                    "or date_trunc('hour', p) not in (select h from hours)")
        yield part


def usual(month: str, target: Path) -> None:
    """Departures and late ones per line, stop and day: all that the network needs of the past."""
    con = connect("1500MB", 4)
    con.execute("create temp table u (line varchar, cat varchar, eva int, day date, n int, n5 int)")
    for _ in settled_delays(con, month):
        con.execute("insert into u select line, cat, eva, p::date, count(*), sum((d >= 5)::int) from s where cat <> 'long' group by all")
    con.execute(f"""copy (select line, cat, eva, day, sum(n)::int as n, sum(n5)::int as n5 from u group by all order by all)
        to '{target}' (format parquet, compression zstd)""")


def summarise(month: str) -> None:
    out, t0 = CACHE / "tables", time.time()
    con = connect("1500MB", 4)
    for part in settled_delays(con, month):
        con.execute(f"""copy (
            select line, cat, eva, nxt, hour(p)::tinyint as hour, isodow(p) > 5 as weekend, count(*)::int as n,
                sum((d >= 5)::int)::int as n5, sum((d >= 10)::int)::int as n10,
                sum(least(d, 60))::int as total
            from s group by all) to '{out}/hist-{month}.{part}.parquet' (compression zstd)""")
        con.execute(f"""copy (
            select k.line, k.cat, j.eva as src, k.eva, h.ahead, hour(k.p)::tinyint as hour,
                case when j.d <= 1 then 0 when j.d < 5 then 2 when j.d < 10 then 5
                     when j.d < 20 then 10 else 20 end::tinyint as band,
                count(*)::int as n, sum((k.d >= 5)::int)::int as n5, sum(least(j.d, 60))::int as before,
                sum(least(k.d, 60))::int as after, sum(date_diff('minute', j.p, k.p))::int as run
            from (select *, p - to_minutes(ahead) as cut from s, (values (15), (30), (45)) h(ahead)) k
                asof join s j on j.tid = k.tid and k.cut >= j.p
                join (values (15), (30), (45)) h(ahead) on h.ahead = k.ahead
            where date_diff('minute', j.p, k.p) < h.ahead + 15
            group by all) to '{out}/prop-{month}.{part}.parquet' (compression zstd)""")
    print(month, "settled hours", con.execute("select count(*) from hours").fetchall()[0][0], con.execute(f"""
        select ahead, band, sum(n) as n, round(sum(n5) / sum(n), 3) as late5,
            round(sum(after - before) / sum(n), 2) as change
        from '{out}/prop-{month}.*.parquet' group by 1, 2 order by 1, 2""").fetchall(), f"{time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    for month in sys.argv[1:]:
        summarise(month)
