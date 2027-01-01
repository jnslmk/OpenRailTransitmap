"""Replay the frozen model on raw piebro data with batch-end cutoffs."""

import json
from pathlib import Path

import network
import numpy as np
from common import CACHE, berlin, connect, split_id
from history import CATEGORY, LINE

con = connect()
plan = CACHE / "plan/data-2026-12.parquet"
change = CACHE / "change/data-2026-12.parquet"
ROOT = Path(__file__).resolve().parents[3]
out = CACHE / "archive-replay-2026-12.parquet"
con.execute(
    f"""
create temp table changes as
select id, {split_id()}, {berlin("snapshot_timestamp")} as s,
    arrival_change_time as ca, departure_change_time as cd,
    arrival_change_status as sa, departure_change_status as sd
from read_parquet(?)
where ca is not null or cd is not null or sa is not null or sd is not null
""",
    [str(change)],
)
con.execute("""
create temp table rounds as
with minutes as (select distinct date_trunc('minute', s) m from changes),
marked as (select *, coalesce((m - lag(m) over (order by m) > interval 3 minute)::int, 1) fresh from minutes),
grouped as (select m, sum(fresh) over (order by m) b from marked)
select b, min(s) start_at, max(s) t
from grouped join changes on m = date_trunc('minute', s)
group by b
""")
con.execute(
    f"""
create temp table plans as
select id, {split_id()}, eva::int as eva, {berlin("snapshot_timestamp")} as s,
    arrival_planned_time pa, departure_planned_time pd,
    coalesce(pd, pa) p, train_owner owner, train_type type, train_filter_flags flag,
    coalesce(departure_line_number, arrival_line_number) raw_line,
    arrival_planned_platform apl, departure_planned_platform dpl,
    departure_transition prv
from read_parquet(?)
where p is not null and not regexp_matches(type, '(?i)bus')
""",
    [str(plan)],
)
print("Raw fetch time, span, and eligible target count are reported below.", flush=True)
con.execute("""
create temp table outcomes as
select id,
    arg_max(ca, s) ca, arg_max(cd, s) cd,
    max(s) filter (ca is not null) a_seen, max(s) filter (cd is not null) d_seen,
    arg_max(sa, s) = 'c' xa, arg_max(sd, s) = 'c' xd,
    max(s) label_seen
from changes group by id
""")
con.execute(
    f"""
copy (
with known as (
    select b, t, plans.*
    from rounds join plans on plans.s <= t and p between t - interval 4 hours and t + interval 150 minutes
    where t::date in (date '2026-12-24', date '2026-12-26', date '2026-12-27', date '2026-12-28')
    qualify row_number() over (partition by b, id order by s desc, p, eva) = 1
), stops as (
    select *, lead(eva) over route as nxt,
        mode(raw_line) over (partition by b, tid) as line,
        {CATEGORY} as cat,
        first_value(id) over route as first_id
    from known window route as (partition by b, tid order by sn)
), live as (
    select b, id, ca, cd, sa = 'c' xa, sd = 'c' xd
    from rounds join changes on s between start_at and t
    qualify row_number() over (partition by b, id order by s desc) = 1
), events as (
    select stops.*, live.ca, live.cd, coalesce(live.xa, false) as xa, coalesce(live.xd,false) as xd,
        date_diff('minute', p, case when pd is not null then live.cd else live.ca end) f,
        case when coalesce(live.cd, live.ca) <= t and not coalesce(live.xa or live.xd, false)
            then date_diff('minute', p, coalesce(live.cd, live.ca)) end seen
    from stops left join live using (b,id)
), lately as (
    select *, least(greatest(seen, 0), 30) as d from events where seen is not null
), here as (
    select b, eva, nxt, owner, line, avg(d) here, count(*) n_here from lately
    where p >= t - interval 90 minute group by all
), around as (
    select b, eva, avg(d) around, count(*) n_around from lately
    where p >= t - interval 45 minute group by all
), passed as (
    select b, tid, sn, p, seen from lately
    qualify row_number() over (partition by b, tid order by sn desc) = 1
), turn as (
    select o.b, o.id, i.id incoming
    from events o join events i on o.b=i.b and o.eva=i.eva and o.owner=i.owner and o.dpl=i.apl
        and i.pa between o.pd - interval 75 minutes and o.pd - interval 3 minutes
    where o.pa is null and i.pd is null
    qualify row_number() over (partition by o.b, o.id order by i.pa desc, i.id) = 1
        and row_number() over (partition by i.b, i.id order by o.pd, o.id) = 1
), moments as (
    select k.id, k.t, k.p::date as "date", k.eva, k.owner, k.type, k.line,
        k.cat, (k.cat='sbahn')::utinyint sbahn, hour(k.p)::utinyint as "hour",
        greatest(isodow(k.p)-5,0)::utinyint as "day", (hash(k.id,k.t) % 65536)::usmallint u,
        (date_diff('second', k.t, k.p)/60.0)::float lead, k.f::float f, q.seen::float d0,
        date_diff('minute', q.p,k.p)::float run, coalesce(o.p<=k.t,true)::utinyint overdue,
        date_diff('minute',o.p,k.p)::float ride, (k.pd is null)::utinyint arrival,
        date_diff('minute',i.pa,o.p)::float gap,
        (case when not i.xa then date_diff('minute',i.pa,i.ca) end)::float fi,
        coalesce(not i.xa and i.ca<=k.t,false)::utinyint arrived, qi.seen::float di,
        here.here::float here, here.n_here::float n_here, around.around::float around, around.n_around::float n_around,
        coalesce(case when k.pd is null then y.xa else y.xd end,false) cancelled,
        case when k.pd is null and y.a_seen >= y.ca + interval 2 minute then date_diff('minute',k.pa,y.ca)
             when k.pd is not null and y.d_seen >= y.cd + interval 2 minute then date_diff('minute',k.pd,y.cd) end::float y,
        case when k.pd is null then y.ca else y.cd end is not null as has_change,
        y.label_seen,
        coalesce(case when k.pd is null then k.xa else k.xd end,false) as cancelled_asof
    from events k
    left join outcomes y using (id)
    left join passed q on q.b=k.b and q.tid=k.tid and q.sn<k.sn
    left join events o on o.b=k.b and o.id=k.first_id and q.sn is null and o.pa is null
    left join turn w on w.b=o.b and w.id=o.id
    left join events i on i.b=o.b and i.id=coalesce(o.prv,w.incoming)
    left join passed qi on qi.b=i.b and qi.tid=i.tid
    left join here on here.b=k.b and here.eva=k.eva and here.nxt is not distinct from k.nxt
        and here.owner=k.owner and here.line is not distinct from k.line
    left join around on around.b=k.b and around.eva=k.eva
    where k.p between k.t + interval 5 minute and k.t + interval 60 minute
)
select * exclude (line), {LINE} as line from moments
) to ? (format parquet)
""",
    [str(out)],
)


def counts():
    source = f"read_parquet('{out}')"
    print(
        con.execute(f"""
    select r.t, r.t-r.start_at, count(m.id), count(distinct m.eva)
    from rounds r left join {source} m using (t)
    where r.t::date in (date '2026-12-24', date '2026-12-26', date '2026-12-27', date '2026-12-28')
    group by r.t, r.start_at order by r.t
    """).fetchall()
    )
    print(
        con.execute(f"""
    select t::date, count(distinct t), count(*), count(distinct id),
        count(*) filter (cancelled), count(*) filter (cancelled_asof),
        count(*) filter (not cancelled and y is not null),
        count(*) filter (not cancelled and has_change and y is null),
        count(*) filter (not cancelled and not has_change),
        count(*) filter (f is not null)
    from {source} group by 1 order by 1
    """).fetchall()
    )


def score():
    model = json.loads((ROOT / "data/likely-late.json").read_text())
    source = f"read_parquet('{out}')"
    judged = """cat <> 'long' and not cancelled and not cancelled_asof and y between -10 and 240
        and (d0 is null or d0 between -10 and 240)"""
    bins = "case when lead < 15 then 0 when lead < 30 then 1 when lead < 45 then 2 else 3 end"
    levels = "case when f is null then 0 when f <= 0 then 1 when f < 5 then 2 when f < 10 then 3 else 4 end"
    calibrated = dict(
        con.execute(f"""
        select ({bins}, {levels}), (sum((y >= 5)::int) + 1)/(count(*)+2)
        from {source} where t::date = date '2026-12-24' and label_seen < timestamp '2026-12-26'
        and {judged} group by all
    """).fetchall()
    )
    x = network.moments(
        con,
        str(out),
        model,
        f"t::date > date '{model['history'][1]}' and t::date >= date '2026-12-26' and {judged}",
    )
    prob, expected = network.predict(model, x)
    lead, f, y = x["lead"], x["f"], x["y"]
    late = y >= 5
    db = np.nan_to_num(f)
    lead_bucket = np.digitize(lead, [15, 30, 45])
    level = np.where(np.isnan(f), 0, np.digitize(f, [1, 5, 10]) + 1)
    db_prob = np.array([calibrated[b, s] for b, s in zip(lead_bucket, level)])
    for name, mask in [(str(b), lead_bucket == b) for b in range(4)] + [
        ("all", np.ones(len(y), dtype=bool)),
        ("explicit forecast", ~np.isnan(f)),
        ("DB silent", np.isnan(f)),
    ]:
        print(
            name,
            int(mask.sum()),
            *[
                round(np.mean(value[mask]).item(), 5)
                for value in [
                    ~np.isnan(f),
                    np.abs(db - y),
                    np.abs(expected - y),
                    late,
                    db_prob,
                    prob,
                    (db_prob - late) ** 2,
                    (prob - late) ** 2,
                ]
            ],
        )
    _, first = np.unique(x["id"], return_index=True)
    print(
        "first moment per event",
        len(first),
        *[
            round(np.mean(value[first]).item(), 5)
            for value in [
                np.abs(db - y),
                np.abs(expected - y),
                late,
                db_prob,
                prob,
                (db_prob - late) ** 2,
                (prob - late) ** 2,
            ]
        ],
    )
    mask = (prob >= 0.8) & (db < 5)
    print("extra warnings", mask.sum(), late[mask].mean(), prob[mask].mean())
    for name, p in [("DB", db_prob), ("model", prob)]:
        for i in range(5):
            mask = (p >= i / 5) & (p < (i + 1) / 5)
            if mask.any():
                print(name, i, mask.sum(), p[mask].mean(), late[mask].mean())


counts()
score()
