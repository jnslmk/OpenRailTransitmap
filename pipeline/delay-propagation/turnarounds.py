"""Step 2. Which arriving train probably becomes which departing one.

The feed names the next trip for only ~1.5% of trains. For the rest the best clue is
the platform: the last train of the same operator and line to end at the platform this
one starts from, if no other departure from there came in between.

Usage: turnarounds.py YYYY-MM [...]
"""

import sys

from common import CACHE, connect, split_id
from extract import source

MIN_TURN, MAX_TURN = 3, 75


def pair(month: str) -> None:
    out = CACHE / "tables"
    con = connect("1800MB", 4)
    con.execute(f"""create temp table raw as
        select id, departure_planned_platform as dpl, arrival_planned_platform as apl,
            arrival_transition as nxt, departure_transition as prv
        from read_parquet('{source("plan", month)}')
        where (departure_planned_time is null) <> (arrival_planned_time is null)""")
    con.execute(f"""create temp table ends as
        select {split_id()}, any_value(dpl) as dpl, any_value(apl) as apl,
            any_value(nxt) as nxt, any_value(prv) as prv
        from raw group by all""")
    con.execute(f"""create temp table e as
        select s.tid, s.sn, s.eva, s.pa, s.pd, r.owner, r.line, r.type, e.dpl, e.apl, e.nxt, e.prv
        from ends e join '{out}/stops-{month}*.parquet' s using (tid, sn)
            join '{out}/runs-{month}.parquet' r using (tid)
        where not regexp_matches(r.type, '(?i)bus') and s.planned""")
    con.execute(f"""create temp table named as
        select tid as otid, {split_id("prv").replace("as tid", "as itid").replace("as sn", "as isn")}
        from e where pa is null and prv is not null""")
    con.execute(f"""create temp table cand as
        select o.tid as otid, i.tid as itid, i.sn as isn, o.eva, o.pd, i.pa,
            coalesce(o.line = i.line, false) as same_line,
            row_number() over (partition by o.tid order by i.pa desc, i.tid) as rank_o,
            row_number() over (partition by i.tid order by o.pd, o.tid) as rank_i
        from e o join e i on o.eva = i.eva and o.owner = i.owner and o.dpl = i.apl
            and i.pa between o.pd - interval {MAX_TURN} minute and o.pd - interval {MIN_TURN} minute
        where o.pa is null and o.pd is not null and i.pd is null and i.pa is not null""")
    con.execute(f"""copy (
        select o.tid as otid, o.sn as osn, coalesce(n.itid, c.itid) as itid,
            coalesce(n.isn, c.isn) as isn,
            case when n.itid is not null then 'named' when c.same_line then 'line' else 'platform' end as how
        from e o left join named n on n.otid = o.tid
            left join cand c on c.otid = o.tid and c.rank_o = 1 and c.rank_i = 1
        where o.pa is null and o.pd is not null and coalesce(n.itid, c.itid) is not null
    ) to '{out}/pairs-{month}.parquet' (compression zstd)""")
    print(month, con.execute(f"""
        select p.how, count(*) as pairs, median(gap) as gap,
            count(*) filter (din - gap between 3 and 20) as tight,
            round(avg((ocd < ica)::int) filter (din - gap between 3 and 20), 3) as impossible,
            round(avg((dout >= 5)::int) filter (din <= 1), 3) as late_after_punctual,
            round(avg((dout >= 5)::int) filter (din between 10 and 20 and gap <= 15), 3) as late_after_late
        from (select p.how, date_diff('minute', i.pa, o.pd) as gap, date_diff('minute', i.pa, i.ca) as din,
                date_diff('minute', o.pd, o.cd) as dout, o.cd as ocd, i.ca as ica
            from '{out}/pairs-{month}.parquet' p
            join '{out}/stops-{month}*.parquet' o on o.tid = p.otid and o.sn = p.osn
            join '{out}/stops-{month}*.parquet' i on i.tid = p.itid and i.sn = p.isn
            where o.vd and i.va and not o.xd and not i.xa) p group by 1 order by 2 desc""").fetchall(), flush=True)


if __name__ == "__main__":
    for month in sys.argv[1:]:
        pair(month)
