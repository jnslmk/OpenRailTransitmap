"""Step 1. One month of the dataset to three compact tables.

    runs-M    one row per train run: operator, category, line, number
    stops-M   one row per train per station: planned times, last recorded times,
              and whether each recorded time was still there after it had passed
    snaps-M   what DB said about each stop at each fetch, for stops near that moment

Usage: extract.py YYYY-MM [...]
"""

import sys
import time

from common import CACHE, DST_DATES, REPO, VERIFY_MARGIN_MIN, berlin, connect, split_id

SLICES = 6


FOLDERS = {
    "monthly": "monthly_processed_data",
    "change": "monthly_processed_data_change",
    "plan": "monthly_processed_data_plan",
}


def remote(kind: str, month: str) -> str:
    return f"{REPO}/{FOLDERS[kind]}/data-{month}.parquet"


def source(kind: str, month: str) -> str:
    """The local copy if there is one, else the file on Hugging Face."""
    local = CACHE / kind / f"data-{month}.parquet"
    return str(local) if local.exists() else remote(kind, month)


def extract(month: str) -> None:
    out = CACHE / "tables"
    out.mkdir(parents=True, exist_ok=True)
    con = connect("1500MB", 4)
    started = time.time()

    con.execute(f"""copy (
        select tid, any_value(start) as start, any_value(train_owner) as owner,
            any_value(train_filter_flags) as flag, any_value(train_type) as type,
            any_value(train_number) as number,
            mode(coalesce(departure_line_number, arrival_line_number)) as line
        from (select {split_id()}, train_owner, train_filter_flags, train_type, train_number,
                departure_line_number, arrival_line_number
              from read_parquet('{source("plan", month)}'))
        group by tid
    ) to '{out}/runs-{month}.parquet' (compression zstd)""")

    # One slice of the trains at a time, so that nothing has to spill to disk.
    nights = ", ".join(f"date '{d}'" for d in DST_DATES)
    margin = f"interval {VERIFY_MARGIN_MIN} minute"
    for part in range(SLICES):
        con.execute(f"""create or replace temp table change as
            select * from (select {split_id()}, {berlin("snapshot_timestamp")} as s,
                arrival_change_time::timestamp as ca, departure_change_time::timestamp as cd,
                arrival_change_status = 'c' as xa, departure_change_status = 'c' as xd
                from read_parquet('{source("change", month)}'))
            where tid % {SLICES} = {part} and not (s::date in ({nights}) and hour(s) < 4)""")
        con.execute(f"""create or replace temp table planned as
            select * from (select {split_id()}, eva::int as eva, arrival_planned_time::timestamp as pa,
                departure_planned_time::timestamp as pd, arrival_is_canceled as xa,
                departure_is_canceled as xd, is_additional_stop as extra, has_plan_record as planned
                from read_parquet('{source("monthly", month)}')) where tid % {SLICES} = {part}""")
        con.execute(f"""copy (
            select p.*, l.ca, l.cd,
                coalesce(l.lsa >= l.ca + {margin}, false) as va,
                coalesce(l.lsd >= l.cd + {margin}, false) as vd
            from planned p left join (
                select tid, sn,
                    arg_max(ca, s) filter (ca is not null) as ca, max(s) filter (ca is not null) as lsa,
                    arg_max(cd, s) filter (cd is not null) as cd, max(s) filter (cd is not null) as lsd
                from change group by tid, sn) l using (tid, sn)
        ) to '{out}/stops-{month}.{part}.parquet' (compression zstd)""")
        con.execute(f"""copy (
            select c.* from change c join planned p using (tid, sn)
            where coalesce(c.ca, c.cd, p.pa, p.pd) between c.s - interval 4 hour and c.s + interval 2 hour
               or coalesce(p.pd, p.pa) between c.s and c.s + interval 90 minute
        ) to '{out}/snaps-{month}.{part}.parquet' (compression zstd)""")
    counts = [
        con.execute(f"select count(*) from '{out}/{t}-{month}*.parquet'").fetchall()[0][0]
        for t in ("runs", "stops", "snaps")
    ]
    print(month, "runs, stops, snapshot rows:", counts, f"{time.time() - started:.0f} s", flush=True)


if __name__ == "__main__":
    for month in sys.argv[1:]:
        extract(month)
