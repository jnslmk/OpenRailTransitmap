"""Raw replies of the current month, in the shape of the monthly files.

The monthly files appear a few days after a month ends; the raw replies are there the
next day. This writes `monthly/`, `change/` and `plan/` files with just the columns the
other steps read, so that they can treat the month like any other. What was read from
each raw file stays in `raw-parts/`, so that a later run fetches only what is new.

Usage: recent.py 2026-12 14 22
"""

import http.client
import json
import re
import socket
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from common import CACHE, REPO, connect

# Without one, a server that stops answering holds the run until it is cancelled.
socket.setdefaulttimeout(60)

STOP = re.compile(r'<s id="([^"]+)" eva="(\d+)"[^>]*>(.*?)</s>|<s id="([^"]+)"[^>]*>(.*?)</s>', re.DOTALL)
TAG = re.compile(r"<(tl|ar|dp)\b([^>]*)>")
ATTRIBUTE = re.compile(r'([\w-]+)="([^"]*)"')


def ask(url: str, target: Path | None = None, method: str = "GET") -> bytes | None:
    """A reply, or a file on disk. Waits when the server asks for patience."""
    for attempt in range(6):
        try:
            if target:
                urllib.request.urlretrieve(url, target)
                return None
            with urllib.request.urlopen(urllib.request.Request(url, method=method)) as reply:
                return reply.read()
        except (OSError, http.client.HTTPException) as error:  # Refusals, a server in trouble and dropped connections alike.
            refused = error.code if isinstance(error, urllib.error.HTTPError) else None
            if attempt == 5 or (refused and refused != 429 and refused < 500):
                raise
            time.sleep(20 * (attempt + 1) if refused else 3)
    return None


def moment(text: str | None) -> str | None:
    """DB's `YYMMDDHHmm` as a timestamp DuckDB reads."""
    if not text or len(text) != 10:
        return None
    return f"20{text[:2]}-{text[2:4]}-{text[4:6]} {text[6:8]}:{text[8:]}:00"


def stops(xml: str) -> list[dict]:
    """Every stop in a reply with its train label, arrival and departure attributes."""
    found = []
    for m in STOP.finditer(xml):
        parts = {t: dict(ATTRIBUTE.findall(a)) for t, a in reversed(TAG.findall(m[3] or m[5] or ""))}
        found.append({"id": m[1] or m[4], "eva": m[2], **{k: parts.get(k, {}) for k in ("tl", "ar", "dp")}})
    return found


TEXT = ["id", "eva", "train_type", "train_number", "train_owner", "train_filter_flags"] + [
    f"{side}_{x}" for side in ("arrival", "departure")
    for x in ("planned_time", "change_time", "change_status", "line_number", "planned_platform", "transition")]
SCHEMA = pa.schema([("snapshot_timestamp", pa.timestamp("us")), *((f, pa.string()) for f in TEXT)])


def parts_of(raw: Path) -> dict[str, Path]:
    """What `convert` makes of a raw file: `raw/2026-12/x.parquet` to `raw-parts/2026-12/change-x.parquet`."""
    return {k: CACHE / "raw-parts" / raw.parent.name / f"{k}-{raw.stem}.parquet" for k in ("plan", "change")}


def convert(path: str) -> None:
    """One raw file, a few hundred replies at a time: whole files fill the memory."""
    columns = ["timestamp", "url", "api_name", "response_data", "status_code"]
    parts = parts_of(Path(path))
    writers = {k: pq.ParquetWriter(p.with_suffix(".part"), SCHEMA, compression="zstd") for k, p in parts.items()}
    for batch in pq.ParquetFile(path).iter_batches(batch_size=500, columns=columns):
        for kind, found in parse(batch.to_pylist()).items():
            if found:
                writers[kind].write_table(pa.Table.from_pylist(found, SCHEMA))
    for kind, writer in writers.items():
        writer.close()
        parts[kind].with_suffix(".part").rename(parts[kind])
    Path(path).unlink()


def parse(replies: list[dict]) -> dict[str, list[dict]]:
    rows: dict[str, list[dict]] = {"plan": [], "change": []}
    for r in replies:
        api = r["api_name"].rsplit("/", 1)[-1]
        if r["status_code"] != "200" or api not in ("plan", "fchg"):
            continue
        asked = re.search(r"/(?:plan|fchg)/(\d+)", r["url"])
        for s in stops(r["response_data"] or ""):
            tl, ar, dp = s["tl"], s["ar"], s["dp"]
            rows["plan" if api == "plan" else "change"].append({
                "id": s["id"], "eva": s["eva"] or (asked and asked[1].lstrip("0")), "snapshot_timestamp": r["timestamp"],
                "train_type": tl.get("c"), "train_number": tl.get("n"), "train_owner": tl.get("o"),
                "train_filter_flags": tl.get("f"),
                "arrival_planned_time": moment(ar.get("pt")), "departure_planned_time": moment(dp.get("pt")),
                "arrival_change_time": moment(ar.get("ct")), "departure_change_time": moment(dp.get("ct")),
                "arrival_change_status": ar.get("cs"), "departure_change_status": dp.get("cs"),
                "arrival_line_number": ar.get("l"), "departure_line_number": dp.get("l"),
                "arrival_planned_platform": ar.get("pp"), "departure_planned_platform": dp.get("pp"),
                "arrival_transition": ar.get("tra"), "departure_transition": dp.get("tra"),
            })
    return rows


def main(month: str, first: int, last: int) -> bool:
    """Whether the archive has anything from these days."""
    year, number = month.split("-")
    folder = CACHE / "raw" / month
    folder.mkdir(parents=True, exist_ok=True)
    (CACHE / "raw-parts" / month).mkdir(parents=True, exist_ok=True)
    api = REPO.replace("/datasets/", "/api/datasets/").replace("/resolve/main", "/tree/main")

    def files(day: int) -> list[str]:
        try:
            listing = ask(f"{api}/raw_data/year={year}/month={int(number)}/day={day}")
        except urllib.error.HTTPError as error:
            if error.code == 404:  # Nothing was collected that day.
                return []
            raise
        return [f["path"] for f in json.loads(listing or b"[]")]

    def download(job: tuple[str, str]) -> Path | None:
        path, name = job
        target = folder / name
        if all(p.exists() for p in parts_of(target).values()):
            return None
        if not target.exists():
            part = target.with_suffix(".part")
            ask(f"{REPO}/{path}", part)
            part.rename(target)
        return target

    # A file can sit under two days with the same name.
    wanted: dict[str, str] = {}
    for path in (f for d in range(first, last + 1) for f in files(d)):
        name = Path(path).name
        wanted["again-" + name if name in wanted else name] = path
    with ThreadPoolExecutor(2) as pool:
        paths = [p for p in pool.map(download, [(path, name) for name, path in wanted.items()]) if p]
    print(f"{len(wanted)} files, {len(paths)} of them new", flush=True)
    with ProcessPoolExecutor(3) as pool:
        list(pool.map(convert, map(str, paths)))

    parts = CACHE / "raw-parts" / month
    if not any(parts.glob("change-*.parquet")):
        return False
    con = connect("1800MB", 4)
    con.execute("set timezone='UTC'")
    cast = ", ".join(f"{side}_{x}_time::timestamp as {side}_{x}_time" for side in ("arrival", "departure") for x in ("planned", "change"))
    for kind in ("plan", "change"):
        (CACHE / kind).mkdir(exist_ok=True)
        (CACHE / "monthly").mkdir(exist_ok=True)
        con.execute(f"""copy (select * replace ({cast}) from read_parquet('{parts}/{kind}-*.parquet'))
            to '{CACHE}/{kind}/data-{month}.parquet' (compression zstd)""")
    con.execute(f"""copy (
        with latest as (select id, arg_max(coalesce(arrival_change_status, ''), snapshot_timestamp) = 'c' as xa,
                arg_max(coalesce(departure_change_status, ''), snapshot_timestamp) = 'c' as xd
            from '{CACHE}/change/data-{month}.parquet' group by id),
        plan as (select id, any_value(eva) as eva, any_value(arrival_planned_time) as pa,
                any_value(departure_planned_time) as pd from '{CACHE}/plan/data-{month}.parquet' group by id)
        select p.id, p.eva, p.pa as arrival_planned_time, p.pd as departure_planned_time,
            coalesce(l.xa, false) as arrival_is_canceled, coalesce(l.xd, false) as departure_is_canceled,
            false as is_additional_stop, true as has_plan_record
        from plan p left join latest l using (id)
    ) to '{CACHE}/monthly/data-{month}.parquet' (compression zstd)""")
    print(month, con.execute(f"select count(*), min(departure_planned_time), max(departure_planned_time) from '{CACHE}/monthly/data-{month}.parquet'").fetchall())
    return True


if __name__ == "__main__":
    main(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
