"""Shared settings for the delay-propagation analysis (see docs/research/)."""

import datetime as dt
import os
from pathlib import Path

import duckdb

REPO = "https://huggingface.co/datasets/piebro/deutsche-bahn-data/resolve/main"
CACHE = Path(
    os.environ.get("DELAY_CACHE", Path.home() / ".cache" / "delay-propagation")
)

# A stored time counts as an outcome only if DB was asked again this long after it.
VERIFY_MARGIN_MIN = 2


def last_sunday(year: int, month: int) -> dt.date:
    end = dt.date(year, month, 31)
    return end - dt.timedelta(end.isoweekday() % 7)


# Clocks repeat or skip an hour on these nights, so a fetch time is ambiguous.
DST_DATES = [f"{last_sunday(year, month)}" for year in range(2025, 2041) for month in (3, 10)]


def connect(memory: str = "2200MB", threads: int = 5) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    tmp = CACHE / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    con.execute(f"set memory_limit='{memory}'")
    con.execute(f"set threads={threads}")
    con.execute(f"set temp_directory='{tmp}'")
    con.execute("set enable_progress_bar=false")
    con.execute("set preserve_insertion_order=false")
    return con


def files(kind: str, months: list[str]) -> str:
    """SQL for the tables of a kind that a step wrote in slices."""
    return "read_parquet([" + ", ".join(f"'{CACHE}/tables/{kind}-{m}.*.parquet'" for m in months) + "])"


def split_id(column: str = "id") -> str:
    """SQL for the parts of a stop id, `<ride>-<YYMMDDHHmm of the start>-<stop number>`.

    `tid` names one run of one train: the ride number alone repeats every day it runs.
    """
    start = f"split_part({column}, '-', -2)"
    number = f"split_part({column}, '-', -1)"
    ride = f"left({column}, length({column}) - length({start}) - length({number}) - 2)"
    return (
        f"hash({ride} || '-' || {start}) as tid, "
        f"{start}::bigint as start, {number}::smallint as sn"
    )


def berlin(column: str) -> str:
    """SQL for a UTC fetch time as the German wall clock the timetable uses."""
    return f"({column} at time zone 'UTC' at time zone 'Europe/Berlin')::timestamp"
