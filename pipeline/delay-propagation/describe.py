"""Step 5. How delays spread, nationwide: the tables behind the report's first half.

Usage: describe.py 2025-11 2025-12 ...   -> $DELAY_CACHE/results/describe.json
"""

import json
import sys

from common import CACHE, connect, files


def spread(lines: list[tuple[str, float]]) -> dict[str, float]:
    """How much of the difference between lines goes with who runs them (one-way random effects)."""
    groups: dict[str, list[float]] = {}
    for operator, share in lines:
        groups.setdefault(operator, []).append(share)
    n, k = len(lines), len(groups)
    middle = sum(q for _, q in lines) / n
    means = {o: sum(v) / len(v) for o, v in groups.items()}
    within = sum((q - means[o]) ** 2 for o, q in lines) / (n - k)
    between = sum(len(v) * (means[o] - middle) ** 2 for o, v in groups.items()) / (k - 1)
    size = (n - sum(len(v) ** 2 for v in groups.values()) / n) / (k - 1)
    extra = max(0.0, (between - within) / size)
    return {"lines": n, "operators": k, "share": extra / (extra + within)}


def main(months: list[str]) -> None:
    con = connect("2500MB", 6)
    out: dict[str, object] = {"months": months}

    def table(name: str, sql: str) -> None:
        found = con.execute(sql).fetchall()
        out[name] = [dict(zip([d[0] for d in con.description], row)) for row in found]

    prop, hist = files("prop", months), files("hist", months)
    con.execute(f"create temp table p as select line, cat, eva, ahead, hour, band, sum(n) as n, sum(n5) as n5, sum(before) as b, sum(after) as a from {prop} group by all")
    con.execute(f"create temp table h as select line, cat, eva, hour, weekend, sum(n) as n, sum(n5) as n5, sum(n10) as n10, sum(total) as total from {hist} group by all")
    share = "sum(n)::bigint as n, round(sum(n5) / sum(n), 4)::float as late5, round(sum(a - b) / sum(n), 3)::float as change"
    table("carry", f"select cat, ahead, band, {share} from p group by 1, 2, 3 order by 1, 2, 3")
    table("carry_hour", f"select cat, hour, {share} from p where ahead = 30 and band = 5 group by 1, 2 order by 1, 2")
    table("punctual_hour", f"select cat, hour, {share} from p where ahead = 30 and band = 0 group by 1, 2 order by 1, 2")
    table("base", "select cat, sum(n)::bigint as n, round(sum(n5) / sum(n), 4)::float as late5, round(sum(n10) / sum(n), 4)::float as late10, round(sum(total) / sum(n), 3)::float as mean from h group by 1 order by 1")
    # The clock and the calendar. A month or hour is also held against the usual share of the same
    # lines, so that a month with more night trains in it does not look punctual for that reason.
    table("hours", "select cat, hour, weekend, sum(n)::bigint as n, round(sum(n5) / sum(n), 4)::float as late5, round(sum(total) / sum(n), 2)::float as mean from h group by 1, 2, 3 order by 1, 2, 3")
    con.execute("create temp table hm (month varchar, line varchar, cat varchar, hour int, weekend boolean, n bigint, n5 bigint)")
    con.execute("create temp table pm (month varchar, cat varchar, band int, n bigint, n5 bigint)")
    for month in months:
        con.execute(f"insert into hm select '{month}', line, cat, hour, weekend, sum(n), sum(n5) from {files('hist', [month])} group by all")
        con.execute(f"insert into pm select '{month}', cat, band, sum(n), sum(n5) from {files('prop', [month])} where ahead = 30 group by all")
    table("months", """with usual as (select line, cat, hour, weekend, sum(n5) / sum(n) as q from hm group by all having count(distinct month) >= 10)
        select cat, month, sum(hm.n)::bigint as n, round(sum(hm.n5) / sum(hm.n), 4)::float as late5, round(sum(hm.n5) / sum(hm.n * q), 3)::float as against_usual
        from hm join usual using (line, cat, hour, weekend) group by 1, 2 order by 1, 2""")
    table("carry_month", "select cat, month, band, sum(n)::bigint as n, round(sum(n5) / sum(n), 4)::float as late5 from pm group by 1, 2, 3 order by 1, 2, 3")
    if {"2025-11", "2026-11"} <= set(months):
        table("november", """select a.cat, round(sum(a.n5) / sum(a.n), 4)::float as in_2025, round(sum(a.n * b.n5 / b.n) / sum(a.n), 4)::float as in_2026
            from hm a join hm b using (line, cat, hour, weekend) where a.month = '2025-11' and b.month = '2026-11' group by 1 order by 1""")
    # Spread between lines: how sure is it that a train 5-9 late is still 5+ late half an hour on?
    con.execute("create temp table l as select line, arg_max(cat, n) as cat, sum(n) as n, sum(n5) / sum(n) as q, sum(a - b) / sum(n) as change from p where ahead = 30 and band = 5 group by 1 having sum(n) >= 1000")
    table("line_spread", "select cat, count(*) as lines, " + ", ".join(f"round(quantile_cont(q, {q}), 3)::float as p{int(q * 100)}" for q in (0.1, 0.25, 0.5, 0.75, 0.9)) + " from l group by 1 order by 1")
    table("lines_recover", "select line, cat, n::bigint as n, round(q, 3)::float as late5, round(change, 2)::float as change from l order by q limit 15")
    table("lines_keep", "select line, cat, n::bigint as n, round(q, 3)::float as late5, round(change, 2)::float as change from l order by q desc limit 15")
    # Operators, and the lines of one of them. The operator's code stands before the line.
    who = "split_part(line, '|', 1)"
    table("operators", f"""select operator, h.n::bigint as n, late5, mean, k.n::bigint as behind, keep, change from
        (select {who} as operator, sum(n) as n, round(sum(n5) / sum(n), 4)::float as late5, round(sum(total) / sum(n), 2)::float as mean from h where cat <> 'long' group by 1) h
        join (select {who} as operator, sum(n) as n, round(sum(n5) / sum(n), 4)::float as keep, round(sum(a - b) / sum(n), 2)::float as change
              from p where cat <> 'long' and ahead = 30 and band = 5 group by 1) k using (operator) where h.n >= 150000 and k.n >= 2000 order by late5""")
    table("erixx", f"""select line, h.n::bigint as n, late5, mean, k.n::bigint as behind, keep from
        (select line, sum(n) as n, round(sum(n5) / sum(n), 4)::float as late5, round(sum(total) / sum(n), 2)::float as mean from h where {who} = 'X2' group by 1) h
        left join (select line, sum(n) as n, round(sum(n5) / sum(n), 4)::float as keep from p where ahead = 30 and band = 5 group by 1) k using (line) order by late5""")
    out["between_operators"] = {cat: spread(con.execute(f"select {who}, sum(n5) / sum(n) from p where cat = '{cat}' and ahead = 30 and band = 5 group by line having sum(n) >= 500").fetchall())
                                for cat in ("regional", "sbahn")}
    out["late_between_operators"] = {cat: spread(con.execute(f"select {who}, sum(n5) / sum(n) from h where cat = '{cat}' group by line having sum(n) >= 5000").fetchall())
                                     for cat in ("regional", "sbahn")}
    # Where late trains catch up: change over the last half hour, by the stop they reach.
    table("stops_recover", "select eva, sum(n)::bigint as n, round(sum(a - b) / sum(n), 2)::float as change, round(sum(n5) / sum(n), 3)::float as late5 from p where ahead = 15 and band in (5, 10) group by 1 having sum(n) >= 2000 order by change limit 15")
    table("stops_worsen", "select eva, sum(n)::bigint as n, round(sum(a - b) / sum(n), 2)::float as change, round(sum(n5) / sum(n), 3)::float as late5 from p where ahead = 15 and band in (0, 2) group by 1 having sum(n) >= 5000 order by change desc limit 15")

    con.execute("create temp table turn (line varchar, cat varchar, eva int, gap int, din int, dout int, early boolean)")
    from history import CATEGORY, LINE

    for month in months:
        t = CACHE / "tables"
        con.execute(f"""create or replace temp table ends as select tid, sn, eva, pa, pd, ca, cd, va, vd, xa, xd
            from '{t}/stops-{month}*.parquet' where planned and (pa is null or pd is null)""")
        con.execute(f"""insert into turn
            select {LINE}, {CATEGORY}, o.eva, date_diff('minute', i.pa, o.pd), date_diff('minute', i.pa, i.ca),
                date_diff('minute', o.pd, o.cd), o.cd < i.ca
            from '{t}/pairs-{month}.parquet' p
            join ends o on o.tid = p.otid and o.sn = p.osn join ends i on i.tid = p.itid and i.sn = p.isn
            join '{t}/runs-{month}.parquet' r on r.tid = p.otid
            where o.vd and i.va and not coalesce(o.xd, false) and not coalesce(i.xa, false)""")
    con.execute("delete from turn where din not between -10 and 240 or dout not between -10 and 240")
    measures = "count(*) as n, round(avg((dout >= 5)::int), 4)::float as late5, round(median(dout), 1)::float as out_median, round(avg(early::int), 3)::float as left_before"
    table("turn_excess", f"select cat, greatest(least(din - gap, 25), -25)::int as over, {measures} from turn group by 1, 2 order by 1, 2")
    table("turn_gap", f"select case when gap < 6 then 3 when gap < 11 then 6 when gap < 16 then 11 when gap < 31 then 16 else 31 end as gap, case when din < 5 then 0 when din < 10 then 5 when din < 15 then 10 when din < 20 then 15 when din < 30 then 20 else 30 end as arrived_late, {measures} from turn group by 1, 2 order by 1, 2")
    table("turn_termini", """select eva, line, median(gap)::int as gap, count(*) as n,
        count(*) filter (din - gap between -1 and 20) as cases,
        round(avg((dout >= 5)::int) filter (din - gap between -1 and 20), 3)::float as passes_on,
        round(avg(early::int) filter (din - gap between 1 and 20), 3)::float as left_before,
        round(avg((dout >= 5)::int) filter (din <= 1), 3)::float as otherwise
        from turn group by 1, 2 having cases >= 40 order by cases desc""")
    # How much of the record is an outcome, and what treating the rest as one would do.
    stops = "read_parquet([" + ", ".join(f"'{CACHE}/tables/stops-{m}*.parquet'" for m in months) + "])"
    table("audit", f"""select hour(pd)::int as hour, count(*)::bigint as n, round(avg((cd is null)::int), 3)::float as silent,
        round(avg(vd::int), 3)::float as verified from {stops} where pd is not null and planned and not coalesce(xd, false)
        group by 1 order by 1""")
    table("audit_all", f"""select count(*)::bigint as n, round(avg((cd is null)::int), 3)::float as silent, round(avg(vd::int), 3)::float as verified
        from {stops} where pd is not null and planned and not coalesce(xd, false)""")
    recent = files("samples", [m for m in months if m in ("2026-10", "2026-11")])
    table("audit_forecast_as_outcome", f"""select y is not null as verified, count(*)::bigint as n,
        round(avg((last = f)::int), 3)::float as same_as_forecast, round(avg((last >= 5)::int), 3)::float as late5
        from {recent} where not cancelled and last is not null and f is not null and lead > 20 group by 1 order by 1""")
    # The line that started this: Uelzen - Gifhorn - Braunschweig.
    table("rb47", f"""select src::int as src, eva::int as eva, ahead, band, sum(n)::bigint as n, round(sum(n5) / sum(n), 3)::float as late5
        from {files("prop", months)} where line = 'X2|RB47' group by all having sum(n) >= 30 order by 1, 2, 3, 4""")
    # How far to believe DB when it expects a late train to catch up, and whether that lasts.
    con.execute(f"""create temp table f as select case when date < date '2026-09-01' then 'summer' else 'autumn' end as season, owner as operator,
            count(*)::bigint as n, count(*) filter (y >= 5) as late, count(*) filter (y >= 5 and f >= 5) as caught,
            count(*) filter (d0 >= 5 and coalesce(f, 0) < 5) as hoped, count(*) filter (d0 >= 5 and coalesce(f, 0) < 5 and y >= 5) as hoped_late
        from read_parquet('{CACHE}/tables/moments-*.parquet') where date >= date '2026-07-01' and date < date '2026-12-01' and month(date) <> 9 group by all""")
    table("forecast", "select * from f order by all")
    table("forecast_lasts", """select count(*) as operators, round(corr(a.late / a.n, b.late / b.n), 2) as late, round(corr(a.caught / a.late, b.caught / b.late), 2) as caught
        from f a join f b using (operator) where a.season = 'summer' and b.season = 'autumn' and a.n >= 25000 and b.n >= 5000""")
    termini = out["turn_termini"]
    table("names", f"select eva::int as eva, any_value(station_name) as name from '{CACHE}/monthly/data-{months[-1]}.parquet' group by 1")
    names = {row["eva"]: row["name"] for row in out.pop("names")}  # type: ignore[attr-defined]
    for key in ("turn_termini", "stops_recover", "stops_worsen"):
        for row in out[key]:  # type: ignore[attr-defined]
            row["station"] = names.get(row["eva"], str(row["eva"]))
    for row in out["rb47"]:  # type: ignore[attr-defined]
        row["from"], row["to"] = names.get(row["src"]), names.get(row["eva"])
    (CACHE / "results").mkdir(exist_ok=True)
    (CACHE / "results" / "describe.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(len(termini), "termini with enough late arrivals")


if __name__ == "__main__":
    main(sys.argv[1:])
