"""Step 3. Prediction moments: what was known at a fetch, and what happened later.

One row per stop due 5 to 60 minutes after a nationwide fetch, with DB's own forecast
at that moment (`f`), the train's delay where it was last seen (`d0`), its incoming
train if it has not set off, and the delay it had in the end (`y`). Rows whose end was
never observed keep `y` null: DB's last word on those (`last`) is a forecast, not an outcome.

Usage: samples.py YYYY-MM [...]
"""

import sys
import time

from common import CACHE, connect

LEAD_MIN, LEAD_MAX = 5, 60
SLICES = 6


def build(month: str) -> None:
    out = CACHE / "tables"
    t0 = time.time()
    con = connect("1500MB", 4)
    # A fetch of all stations takes about five minutes. Everything is judged from its
    # first second, which hands DB's forecasts up to five minutes of advantage.
    con.execute(f"""create temp table pull as
        with minutes as (select date_trunc('minute', s) as m, min(s) as s
                         from '{out}/snaps-{month}*.parquet' group by 1),
        marked as (select *, (m - lag(m) over (order by m) > interval 3 minute)::int as fresh from minutes),
        grouped as (select *, sum(coalesce(fresh, 1)) over (order by m) as b from marked)
        select b::int as b, min(s) as t, max(m) + interval 1 minute as t_end from grouped group by 1""")
    con.execute(f"""create temp table run as select tid, owner, type, line, number, flag
        from '{out}/runs-{month}.parquet' where not regexp_matches(type, '(?i)bus')""")
    # A few fetches at a time, so that nothing has to spill to disk.
    for part in range(SLICES):
        con.execute(f"create or replace temp table slice as select * from pull where b % {SLICES} = {part}")
        con.execute(f"""create or replace temp table seen as
            select x.tid, x.sn, f.b, any_value(f.t) as t, arg_min(x.ca, x.s) as ca, arg_min(x.cd, x.s) as cd
            from '{out}/snaps-{month}*.parquet' x join slice f on x.s >= f.t and x.s < f.t_end
            where not coalesce(x.xa, false) and not coalesce(x.xd, false)
                and coalesce(x.cd, x.ca) is not null
            group by x.tid, x.sn, f.b""")
        con.execute(f"""create or replace temp table stop as
            select s.tid, s.sn, s.eva, s.pa, s.pd, s.ca, s.cd, s.va, s.vd, coalesce(s.xa, false) as xa,
                coalesce(s.xd, false) as xd, coalesce(s.pd, s.pa) as p,
                lead(s.eva) over (partition by s.tid order by s.sn) as nxt
            from '{out}/stops-{month}*.parquet' s
            where s.planned and exists (select 1 from slice f where coalesce(s.pd, s.pa)
                between f.t - interval 4 hour and f.t + interval 150 minute)""")
        con.execute("""create or replace temp table passed as
            select v.tid, v.b, max(v.sn) as sn0,
                arg_max(date_diff('minute', s.p, coalesce(v.cd, v.ca)), v.sn) as d0,
                arg_max(s.p, v.sn) as p0, arg_max(s.eva, v.sn) as eva0
            from seen v join stop s using (tid, sn)
            where coalesce(v.cd, v.ca) <= v.t group by 1, 2""")
        con.execute(f"""create or replace temp table feeder as
            select p.otid as tid, p.osn, p.how, p.itid, p.isn, i.pa as ipa, i.eva as oeva
            from '{out}/pairs-{month}.parquet' p join stop i on i.tid = p.itid and i.sn = p.isn""")
        # How late trains have just been leaving here: it is in the same station's feed.
        con.execute("""create or replace temp table lately as
            select v.b, s.eva, s.nxt, r.owner, r.line, v.t, s.p,
                least(greatest(date_diff('minute', s.p, coalesce(v.cd, v.ca)), 0), 30) as d
            from seen v join stop s using (tid, sn) join run r using (tid)
            where coalesce(v.cd, v.ca) <= v.t and s.p >= v.t - interval 90 minute""")
        con.execute("""create or replace temp table here as
            select b, eva, nxt, owner, line, avg(d) as here, count(*) as n_here from lately group by all""")
        con.execute("""create or replace temp table around as
            select b, eva, avg(d) as around, count(*) as n_around from lately
            where p >= t - interval 45 minute group by all""")
        con.execute(f"""copy (
            select f.t, k.tid, k.sn, k.eva, k.nxt, r.owner, r.type, r.line, r.number, r.flag, k.p, k.pd is null as arrival,
                date_diff('second', f.t, k.p) / 60.0 as lead,
                date_diff('minute', k.p, coalesce(v.cd, v.ca)) as f,
                q.sn0, q.d0, q.eva0, date_diff('minute', q.p0, k.p) as run,
                o.p as op, date_diff('minute', o.p, coalesce(vo.cd, vo.ca)) as fo, o.eva as oeva,
                w.how, date_diff('minute', w.ipa, o.p) as gap,
                date_diff('minute', w.ipa, vi.ca) as fi, coalesce(vi.ca <= f.t, false) as arrived,
                qi.d0 as di, here.here, here.n_here, around.around, around.n_around,
                case when k.pd is not null then k.xd else k.xa end as cancelled,
                case when k.pd is not null and k.vd and not k.xd then date_diff('minute', k.pd, k.cd)
                     when k.pd is null and k.va and not k.xa then date_diff('minute', k.pa, k.ca) end as y,
                date_diff('minute', k.p, coalesce(case when k.pd is not null then k.cd end, k.ca)) as last
            from slice f
            join stop k on k.p between f.t + interval {LEAD_MIN} minute and f.t + interval {LEAD_MAX} minute
            join run r on r.tid = k.tid
            left join seen v on v.tid = k.tid and v.sn = k.sn and v.b = f.b
            left join passed q on q.tid = k.tid and q.b = f.b and q.sn0 < k.sn
            left join feeder w on w.tid = k.tid and q.tid is null
            left join (select tid, min(sn) as osn from stop group by 1) first on first.tid = k.tid and q.tid is null
            left join stop o on o.tid = k.tid and o.sn = first.osn
            left join seen vo on vo.tid = k.tid and vo.sn = first.osn and vo.b = f.b
            left join seen vi on vi.tid = w.itid and vi.sn = w.isn and vi.b = f.b
            left join here on here.b = f.b and here.eva = k.eva and here.owner = r.owner
                and here.line is not distinct from r.line and here.nxt is not distinct from k.nxt
            left join around on around.b = f.b and around.eva = k.eva
            left join passed qi on qi.tid = w.itid and qi.b = f.b
        ) to '{out}/samples-{month}.{part}.parquet' (compression zstd)""")
    print(month, con.execute(f"""select count(*) as rows, count(y) as with_outcome,
        round(avg(cancelled::int), 3) as cancelled, count(distinct t) as fetches,
        round(avg((f is null)::int), 3) as db_silent, round(avg((d0 is not null)::int), 3) as under_way,
        round(avg((how is not null)::int), 3) as with_feeder
        from '{out}/samples-{month}.*.parquet'""").fetchall(), f"{time.time() - t0:.0f} s", flush=True)


if __name__ == "__main__":
    for month in sys.argv[1:]:
        build(month)
