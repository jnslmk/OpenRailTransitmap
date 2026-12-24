"""Tests of the steps on tiny made-up months. See README.md for the command."""

import atexit
import contextlib
import io
import json
import os
import shutil
import tempfile
import unittest
import urllib.error
from datetime import date, datetime
from pathlib import Path
from unittest import mock

CACHE = Path(tempfile.mkdtemp(prefix="delay-test-"))
os.environ["DELAY_CACHE"] = str(CACHE)
atexit.register(shutil.rmtree, CACHE, ignore_errors=True)

import duckdb
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

import connections
import extract
import network
import recent
import refresh
import samples
import turnarounds
from common import DST_DATES, berlin, split_id
from history import LINE

MONTH = "2026-11"


def one(sql: str):
    return duckdb.connect().execute(sql).fetchall()[0]


class Pieces(unittest.TestCase):
    def test_stop_id_with_a_negative_ride(self):
        a, start, sn = one(f"select {split_id()} from (select '-123-2611181005-12' as id)")
        b, *_ = one(f"select {split_id()} from (select '-123-2611181005-1' as id)")
        c, *_ = one(f"select {split_id()} from (select '123-2611181005-1' as id)")
        self.assertEqual((start, sn), (2611181005, 12))
        self.assertEqual(a, b)
        self.assertNotEqual(a, c)

    def test_fetch_times_become_german_time(self):
        winter, summer = one(f"select {berlin('a')}, {berlin('b')} from (select timestamp '2026-11-18 11:38' as a, timestamp '2026-07-18 11:38' as b)")
        self.assertEqual((winter.hour, summer.hour), (12, 13))

    def test_bare_line_numbers_get_their_product(self):
        key = lambda owner, type, line: one(f"select {LINE} from (select '{owner}' as owner, '{type}' as type, {line} as line)")[0]
        self.assertEqual(key("08", "S", "'41'"), "08|S41")
        self.assertEqual(key("08", "S", "'S41'"), "08|S41")
        self.assertEqual(key("80", "ICE", "null"), "80|ICE")

    def test_reads_both_kinds_of_reply(self):
        plan, change = recent.stops(
            '<s id="1-2612150800-1" eva="8000152"><tl f="S" o="0S" c="S" n="5"/><dp pt="2612150800" pp="2" l="S1"/></s>'
            '<s id="1-2612150800-2" eva="8000153"><ar ct="2612150812" cs="c"><m id="x"/></ar></s>')
        self.assertEqual((plan["tl"]["o"], plan["dp"]["pt"], plan["ar"]), ("0S", "2612150800", {}))
        self.assertEqual((change["eva"], change["ar"]["cs"]), ("8000153", "c"))
        self.assertEqual(recent.moment("2612150812"), "2026-12-15 08:12:00")
        self.assertIsNone(recent.moment(""))

    def test_silence_is_its_own_input(self):
        x, _ = made_up(2)
        X = network.inputs({**x, "f": np.array([np.nan, 0], "f4")})
        self.assertEqual(list(X[:, network.INPUTS.index("silent")]), [1, 0])
        self.assertTrue(np.isfinite(X).all())

    def test_shifts_find_the_odd_one_out(self):
        n = 40_000
        own = np.repeat([0, 1, 2, -1], [n, n, 5, n])
        late = np.concatenate([np.arange(n) % 2 == 0, np.arange(n) % 5 == 0, np.ones(5, bool), np.arange(n) % 2 == 0])
        X = np.column_stack([np.ones(len(own)), *[np.zeros(len(own))] * 3])
        found = network.fit_shifts(X, np.full(len(own), np.log(0.25)), late, {"operator": np.full(len(own), -1), "line": own}, np.ones(len(own)))
        shift = dict(zip(found["line"][0].tolist(), found["line"][1][:, 0]))
        self.assertAlmostEqual(shift[0], np.log(4), delta=0.05)  # From one in five to one in two.
        self.assertLess(abs(shift.get(1, 0)), 0.02)
        self.assertLess(shift[2], 0.2)  # Five trains are too few to go by.
        self.assertNotIn(-1, shift)

    def test_a_line_only_gets_what_its_operator_leaves(self):
        n = 60_000
        own, late = np.repeat([0, 1], n), np.concatenate([np.arange(n) % 5 == 0, np.arange(n) % 2 == 0])
        X = np.column_stack([np.ones(2 * n), *[np.zeros(2 * n)] * 3])
        found = network.fit_shifts(X, np.full(2 * n, np.log(0.25)), late, {"operator": own, "line": own}, np.ones(2 * n))
        self.assertAlmostEqual(found["operator"][1][-1][0], np.log(4), delta=0.05)
        self.assertLess(np.abs(found["line"][1]).max(initial=0), 0.05)

    def test_the_archive_is_asked_again_when_it_is_in_trouble(self):
        error = lambda code: urllib.error.HTTPError("", code, "", None, None)
        for replies, asked in (([error(503), error(429), TimeoutError(), io.BytesIO(b"here")], 4), ([error(404)], 1), ([error(500)] * 6, 6)):
            with mock.patch("urllib.request.urlopen", side_effect=replies) as urlopen, mock.patch("time.sleep"):
                if isinstance(replies[-1], Exception):
                    self.assertRaises(urllib.error.HTTPError, recent.ask, "https://example.org")
                else:
                    self.assertEqual(recent.ask("https://example.org"), b"here")
                self.assertEqual(urlopen.call_count, asked)

    def test_a_month_without_replies_is_no_month(self):
        with mock.patch("recent.ask", return_value=b"[]"):
            self.assertFalse(recent.main("2027-01", 1, 2))

    def test_lasting_differences_are_put_at_the_right_level(self):
        rows = [(f"{o}|{l}", 1000, 1000 * q, 1000, 1000 * q) for o, l, q in
                (("a", 1, 0.2), ("a", 1, 0.2), ("a", 2, 0.4), ("a", 2, 0.4), ("b", 1, 0.2), ("b", 1, 0.2), ("b", 2, 0.4), ("b", 2, 0.4))]
        found = connections.shares(rows)
        self.assertAlmostEqual(found["line"], 1)
        self.assertAlmostEqual(found["operator"], 0)


def made_up(n: int = 40_000) -> tuple[dict, dict]:
    """Moments on two lines of one operator. RB2 is late four times as often, whatever DB shows."""
    rng = np.random.default_rng(3)
    x = {k: np.full(n, np.nan, "f4") for k in ("d0", "run", "gap", "fi", "di", "here", "around")}
    x |= {k: np.zeros(n, "f4") for k in ("overdue", "arrived", "arrival", "sbahn", "day", "n_here", "n_around", "f")}
    x |= {"hour": np.full(n, 8), "lead": rng.uniform(5, 60, n).astype("f4"), "ride": np.full(n, 30, "f4"), "operator": np.ones(n, int), "line": rng.integers(1, 3, n)}
    x["usual"] = x["usual_line"] = np.full(n, 20, "f4")
    x["y"] = np.where(rng.random(n) < np.where(x["line"] == 2, 0.4, 0.1), 9, 0).astype("f4")
    x["date"] = np.full(n, np.datetime64("2026-11-20"))
    return x, {"unknown": 20, "lines": {"A|RB1": {"late": 20, "cases": n}, "A|RB2": {"late": 20, "cases": n}}}


class Refresh(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.x, known = made_up()
        cls.model = network.train(cls.x, known, epochs=6, batch=1024)

    def test_the_network_learns_a_line_by_its_name(self):
        p, _ = network.predict(self.model, self.x)
        self.assertAlmostEqual(p[self.x["line"] == 1].mean(), 0.1, delta=0.03)
        self.assertAlmostEqual(p[self.x["line"] == 2].mean(), 0.4, delta=0.03)

    def test_recent_shifts_follow_a_line_that_changed(self):
        model = {**self.model, "lines": {k: dict(v) for k, v in self.model["lines"].items()}, "operators": {k: dict(v) for k, v in self.model["operators"].items()}}
        worse = {**self.x, "y": np.where((self.x["line"] == 1) & (np.arange(len(self.x["y"])) % 2 == 0), 9, self.x["y"])}
        late = (worse["y"] >= 5)[self.x["line"] == 1].mean()
        network.recent_shifts(model, worse, date(2026, 11, 21))
        p, _ = network.predict(model, worse)
        self.assertAlmostEqual(p[self.x["line"] == 1].mean(), late, delta=0.03)
        self.assertAlmostEqual(p[self.x["line"] == 2].mean(), 0.4, delta=0.04)

    def test_whole_numbers_come_close_to_the_weights(self):
        w = np.random.default_rng(1).normal(size=(8, 5)) * [1, 10, 0.1, 3, 0.01]
        layer = network.packed(w, np.zeros(8))
        got = np.frombuffer(network.base64.b64decode(layer["weights"]), "i1").reshape(8, 5) * layer["factors"]
        self.assertTrue((np.abs(got - w).max(0) <= np.abs(w).max(0) / 250).all())

    def test_a_model_on_other_inputs_is_refused(self):
        with self.assertRaises(ValueError):
            network.predict({**self.model, "inputs": ["other"]}, self.x)

    def tables(self, folder: Path) -> tuple[str, str]:
        """Forty days of the made-up trains. In the last week, every one of the first line is late."""
        folder.mkdir(parents=True, exist_ok=True)
        n = len(self.x["y"])
        x = {k: v for k, v in self.x.items() if k not in ("operator", "usual", "usual_line")}
        x["date"] = np.datetime64("2026-10-18") + np.arange(n) % 40
        x["y"] = np.where((x["line"] == 1) & (x["date"] >= np.datetime64("2026-11-20")), 9, x["y"])
        x |= {"line": np.where(x["line"] == 1, "A|RB1", "A|RB2").astype(object), "owner": np.full(n, "A", object), "eva": np.full(n, 8000152, "i4"), "t": x["date"].astype("datetime64[us]"), "u": (np.arange(n) % 65536).astype("u2")}
        files, usual = f"{folder}/moments-*.parquet", f"{folder}/usual-*.parquet"
        pq.write_table(pa.table({k: v.astype("datetime64[D]") if k == "date" else v for k, v in x.items()}), folder / "moments-2026-11.raw.parquet")
        con = duckdb.connect()
        con.execute(f"""copy (select line, 'regional' as cat, eva, date as day, count(*) as n, count(*) filter (y >= 5) as n5 from '{files}' group by all)
            to '{folder}/usual-2026-11.raw.parquet'""")
        # Fetched every six hours, but not on the last day.
        con.execute(f"""copy (select unnest(generate_series(timestamp '2026-10-18', timestamp '2026-11-26', interval 6 hour)) as t) to '{folder}/fetches-2026-11.raw.parquet'""")
        return files, usual

    def test_a_model_can_be_taken_back_to_an_earlier_day(self):
        # Otherwise a published model that has seen the week it is judged on beats every new one.
        start, tomorrow, con = date(2026, 11, 20), date(2026, 11, 27), duckdb.connect()
        files, usual = self.tables(CACHE / "renew")
        fresh = lambda: {**self.model, "lines": {k: dict(v) for k, v in self.model["lines"].items()}, "operators": {k: dict(v) for k, v in self.model["operators"].items()}}
        before, after = fresh(), fresh()
        refresh.renew(con, files, usual, before, start)
        refresh.renew(con, files, usual, after, tomorrow)
        self.assertGreater(after["lines"]["A|RB1"]["late"], before["lines"]["A|RB1"]["late"] + 5)
        refresh.renew(con, files, usual, after, start)
        self.assertEqual(before, after)

    def test_time_between_far_apart_fetches_is_lost(self):
        self.tables(CACHE / "covered")
        share = lambda *days: refresh.coverage(duckdb.connect(), f"{CACHE}/covered/fetches-*.parquet", *days)
        self.assertEqual(share(date(2026, 11, 1), date(2026, 11, 8)), 1)
        con = duckdb.connect()
        con.execute(f"""copy (select timestamp '2026-12-01' + interval 13 hour * i as t from range(6) r(i)) to '{CACHE}/covered/fetches-2026-12.parquet'""")
        self.assertAlmostEqual(share(date(2026, 12, 1), date(2026, 12, 8)), 0.5)

    def test_the_verdict_and_what_is_written(self):
        out, folder = CACHE / "out", CACHE / "judged"
        self.tables(folder)
        published = out / "data" / "likely-late.json"
        verdict = lambda: json.loads((out / "data" / "likely-late-log.jsonl").read_text().splitlines()[-1])
        def run(today, start="2026-11-20", loss=0.3, **more):
            """The steps around the training, with a model that is good or bad on demand."""
            model = {**self.model, "trained": start}
            told = {"loss": loss, "said": 0.5, "miss": 0, "warnings": 0, "right": None}
            with mock.patch.multiple(refresh, TABLES=folder, JUDGE_ROWS=1000, COMPARE_ROWS=1000, fresh_model=lambda *_: (model, 1), measures=lambda p, e, x: {**told, "said": float((x["y"] >= 5).mean()), "rows": len(x["y"])}, **more), contextlib.redirect_stdout(io.StringIO()) as self.said:
                return refresh.model(published, out, today)

        # The archive has stood still for too long.
        self.assertEqual(run(date(2026, 12, 7)), 3)
        self.assertIn("2026-11-26", verdict()["refused"][0])
        # GitHub shows such a line as an error of the run, so the tests must not print it themselves.
        self.assertIn("::error::", self.said.getvalue())
        self.assertFalse(published.exists())
        # A crash on the way leaves nothing to publish.
        with self.assertRaises(ZeroDivisionError):
            run(date(2026, 11, 28), cases=lambda *_: 1 / 0)
        self.assertFalse(published.exists())
        self.assertEqual(run(date(2026, 11, 28)), 0)
        self.assertEqual((verdict()["refused"], verdict()["published"]), ([], None))
        model = json.loads(published.read_text())
        self.assertEqual((model["version"], model["trained"]), ("2026-11-26", "2026-11-20"))
        # The next one is compared on the days the published one was not trained on.
        published.write_text(json.dumps({**model, "trained": "2026-11-24"}))
        self.assertEqual(run(date(2026, 11, 28)), 0)
        self.assertEqual((verdict()["new"]["rows"], verdict()["published"]["rows"]), (7000, 3000))

    def test_a_published_model_with_longer_vectors_still_works(self):
        wider = {**self.model, "lines": {k: {**v, "vector": network.text(np.zeros(12))} for k, v in self.model["lines"].items()}}
        n, m = len(network.INPUTS), network.VECTORS
        first, *rest = wider["layers"]
        weights = np.frombuffer(network.base64.b64decode(first["weights"]), "i1").reshape(len(first["constants"]), -1)
        at = [n + m["operator"] + m["line"]] * 2
        wider["layers"] = [{**first, "weights": network.text(np.insert(weights, at, 0, axis=1)), "factors": np.insert(first["factors"], at, 1).tolist()}, *rest]
        self.assertTrue(np.isfinite(network.predict(wider, self.x)[0]).all())

    def test_a_month_made_of_raw_replies_is_not_finished(self):
        folder, here = CACHE / "months", mock.Mock(side_effect=lambda month: month < "2026-12")
        made, at = [], lambda month, source="": [folder / f"{k}-{month}{source}.parquet" for k in ("moments", "usual", "fetches")]

        def digest(month, source=""):
            made.append(month + source)
            for file in at(month, source):
                file.touch()

        with mock.patch.multiple(refresh, TABLES=folder, MONTHS=2, archived=here, digest=digest), mock.patch("recent.ask"), mock.patch("recent.main", return_value=True) as raw:
            refresh.data(date(2026, 12, 24))
            self.assertEqual(made, ["2026-10", "2026-11", "2026-12.raw"])
            raw.assert_called_with("2026-12", 1, 23)
            # In January the archive is late, the raw replies were lost, and what was made of them was not.
            made.clear()
            refresh.data(date(2027, 1, 2))
            self.assertEqual(made, ["2026-12.raw", "2027-01.raw"])
            raw.assert_any_call("2026-12", 1, 31)
            raw.assert_called_with("2027-01", 1, 1)
            made.clear()
            here.side_effect = lambda month: month < "2027-01"
            refresh.data(date(2027, 1, 6))
            self.assertEqual(made, ["2026-12", "2027-01.raw"])
            self.assertEqual(set(folder.iterdir()), {*at("2026-11"), *at("2026-12"), *at("2027-01", ".raw")})

    def test_objections(self):
        week = {"late": 0.2, "miss of DB": 2.2}
        good = {"loss": 0.31, "said": 0.21, "miss": 1.9, "warnings": 900, "right": 0.85}
        self.assertEqual(refresh.objections(good, week), [])
        self.assertEqual(refresh.objections(good, week, good, {**good, "loss": 0.308}), [])
        for worse in ({"loss": 0.33}, {"said": 0.3}, {"said": 0.1}, {"right": 0.6}, {"miss": 2.3}):
            new = {**good, **worse}
            self.assertEqual(len(refresh.objections(new, week, new, good)), 1, worse)
        self.assertEqual(refresh.objections({**good, "warnings": 20, "right": 0.5}, week), [])

    def test_months_and_clock_changes(self):
        self.assertEqual([refresh.month_before("2026-02", b) for b in (0, 1, 2, 14)], ["2026-02", "2026-01", "2025-12", "2024-12"])
        self.assertTrue({"2025-10-26", "2026-03-29", "2026-10-25", "2027-03-28", "2027-10-31"} <= set(DST_DATES))


class Month(unittest.TestCase):
    """Two trains of one line: the first ends where, and at the platform from which, the second starts."""

    @classmethod
    def setUpClass(cls):
        at = lambda h, m: datetime(2026, 11, 18, h, m)
        con = duckdb.connect()
        # id, eva, arrival, departure, arrival platform, departure platform
        plan = [("7-2611181200-1", 1, None, at(12, 0), None, "1"), ("7-2611181200-2", 2, at(12, 20), at(12, 21), "1", "1"),
                ("7-2611181200-3", 3, at(12, 40), None, "4", None),
                ("-8-2611181250-1", 3, None, at(12, 50), None, "4"), ("-8-2611181250-2", 2, at(13, 10), at(13, 11), "2", "2")]
        # Fetched 12:30 German time: train 7 left stop 2 eight late and is forecast 15 late at
        # its end. Then at 14:00, when all of it is past, except that one stop was never heard of again.
        first, second = datetime(2026, 11, 18, 11, 30), datetime(2026, 11, 18, 13, 0)
        change = [("7-2611181200-2", first, at(12, 29), at(12, 29)), ("7-2611181200-3", first, at(12, 55), None),
                  ("-8-2611181250-1", first, None, at(12, 50)), ("-8-2611181250-2", first, at(13, 10), at(13, 11)),
                  ("7-2611181200-3", second, at(12, 56), None), ("-8-2611181250-1", second, None, at(13, 2))]
        for folder in ("plan", "change", "monthly"):
            (CACHE / folder).mkdir()
        con.execute("""create table p (id varchar, eva int, arrival_planned_time timestamp, departure_planned_time timestamp,
            arrival_planned_platform varchar, departure_planned_platform varchar)""")
        con.executemany("insert into p values (?, ?, ?, ?, ?, ?)", plan)
        con.execute("create table c (id varchar, snapshot_timestamp timestamp, arrival_change_time timestamp, departure_change_time timestamp)")
        con.executemany("insert into c values (?, ?, ?, ?)", change)
        con.execute(f"""copy (select *, 'X2' as train_owner, 'D' as train_filter_flags, 'erx' as train_type, '1' as train_number,
            'RB47' as departure_line_number, 'RB47' as arrival_line_number, null::varchar as arrival_transition,
            null::varchar as departure_transition from p) to '{CACHE}/plan/data-{MONTH}.parquet'""")
        con.execute(f"""copy (select *, null::varchar as arrival_change_status, null::varchar as departure_change_status from c)
            to '{CACHE}/change/data-{MONTH}.parquet'""")
        con.execute(f"""copy (select *, false as arrival_is_canceled, false as departure_is_canceled, false as is_additional_stop,
            true as has_plan_record from p) to '{CACHE}/monthly/data-{MONTH}.parquet'""")
        extract.extract(MONTH)
        turnarounds.pair(MONTH)
        samples.build(MONTH)
        cls.rows = {(r[0], r[1]): r[2:] for r in con.execute(f"""
            select r.start, m.sn, m.f, m.d0, m.y, m.last, m.how, m.gap, m.fi, m.di, m.here
            from '{CACHE}/tables/samples-{MONTH}.*.parquet' m join '{CACHE}/tables/runs-{MONTH}.parquet' r using (tid)
            where hour(m.t) = 12""").fetchall()}

    def test_a_train_under_way(self):
        f, seen, y, last, how, *_ = self.rows[(2611181200, 3)]
        self.assertEqual((f, seen, y, last, how), (15, 8, 16, 16, None))

    def test_the_return_trip_knows_its_incoming_train(self):
        f, seen, y, _, how, gap, incoming, last_seen, _ = self.rows[(2611181250, 1)]
        self.assertEqual((f, seen, y), (0, None, 12))
        self.assertEqual((how, gap, incoming, last_seen), ("line", 10, 15, 8))

    def test_a_forecast_never_confirmed_is_no_outcome(self):
        f, _, y, last, *_ = self.rows[(2611181250, 2)]
        self.assertEqual((f, y, last), (0, None, 0))

    def test_a_missing_forecast_stays_missing(self):
        # Under a name of its own: every train here has too few confirmed stops to be used otherwise.
        con, tables = duckdb.connect(), CACHE / "tables"
        con.execute(f"""copy (select * replace (null::int as f, last as y, false as cancelled) from read_parquet('{tables}/samples-{MONTH}.*.parquet'))
            to '{tables}/samples-2026-10.0.parquet'""")
        settled, network.SETTLED = network.SETTLED, 0
        try:
            network.gather(con, "2026-10", tables / "moments-2026-10.parquet")
        finally:
            network.SETTLED = settled
        rows, shown = one(f"select count(*), count(f) from '{tables}/moments-2026-10.parquet'")
        self.assertGreater(rows, 0)
        self.assertEqual(shown, 0)


if __name__ == "__main__":
    unittest.main()
