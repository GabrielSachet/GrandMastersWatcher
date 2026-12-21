import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import collector as c  # noqa: E402


def raw_club(members, **club):
    base = {"tag": "#CLUB", "name": "Meu Clube", "description": "d", "type": "inviteOnly",
            "requiredTrophies": 1000, "badgeId": 1, "trophies": sum(m["trophies"] for m in members),
            "members": members}
    base.update(club)
    return base


def m(tag, name, trophies, role="member"):
    return {"tag": tag, "name": name, "trophies": trophies, "role": role}


class DiffTests(unittest.TestCase):
    def snap(self, *members, **club):
        return c.build_snapshot(raw_club(list(members), **club))

    def test_baseline(self):
        ev = c.diff_snapshots(None, self.snap(m("#A", "A", 10)), "t")
        self.assertEqual([e["type"] for e in ev], ["baseline"])

    def test_no_change(self):
        s = self.snap(m("#A", "A", 10))
        self.assertEqual(c.diff_snapshots(s, s, "t"), [])

    def test_join_leave_role_name_trophies(self):
        old = self.snap(m("#A", "A", 10), m("#B", "B", 20), m("#C", "C", 30))
        new = self.snap(m("#A", "A2", 15, "senior"), m("#B", "B", 20), m("#D", "D", 5))
        ev = c.diff_snapshots(old, new, "t")
        tipos = sorted(e["type"] for e in ev)
        self.assertEqual(tipos, ["member_joined", "member_left", "name_changed",
                                 "role_changed", "trophies_changed"])
        troph = next(e for e in ev if e["type"] == "trophies_changed")
        self.assertEqual(troph["delta"], 5)
        left = next(e for e in ev if e["type"] == "member_left")
        self.assertEqual(left["tag"], "#C")
        self.assertEqual(left["trophies"], 30)

    def test_club_total_trophies_alone_is_not_an_event(self):
        old = self.snap(m("#A", "A", 10))
        new = self.snap(m("#A", "A", 10), trophies=999)
        self.assertEqual(c.diff_snapshots(old, new, "t"), [])

    def test_club_field_change(self):
        old = self.snap(m("#A", "A", 10))
        new = self.snap(m("#A", "A", 10), name="Novo Nome")
        ev = c.diff_snapshots(old, new, "t")
        self.assertEqual(ev[0]["type"], "club_changed")
        self.assertEqual(ev[0]["field"], "name")


class PollTests(unittest.TestCase):
    def test_poll_writes_only_changes(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            responses = [
                raw_club([m("#A", "A", 10)]),
                raw_club([m("#A", "A", 10)]),                    # igual
                raw_club([m("#A", "A", 13), m("#B", "B", 1)]),   # muda
            ]
            it = iter(responses)
            fetch = lambda *a, **k: next(it)  # noqa: E731

            n, ev = c.poll_once("b", "t", "#CLUB", data, fetch)
            self.assertEqual((n, [e["type"] for e in ev]), (1, ["baseline"]))
            n, ev = c.poll_once("b", "t", "#CLUB", data, fetch)
            self.assertEqual(ev, [])
            n, ev = c.poll_once("b", "t", "#CLUB", data, fetch)
            self.assertEqual(sorted(e["type"] for e in ev), ["member_joined", "trophies_changed"])

            files = list((data / "events").glob("*.jsonl"))
            self.assertEqual(len(files), 1)
            lines = files[0].read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(lines), 3)  # baseline + 2
            self.assertEqual(json.loads((data / "state.json").read_text())["members"]["#A"]["trophies"], 13)

    def test_loop_fatal_on_403(self):
        def fetch(*a, **k):
            raise c.ApiError(403, "accessDenied.invalidIp", "bad ip")
        with tempfile.TemporaryDirectory() as d:
            rc = c.run("b", "t", "#CLUB", Path(d), 100, 1, fetch=fetch, sleep=lambda s: None)
        self.assertEqual(rc, 2)

    def test_loop_runs_until_deadline_and_recovers_from_errors(self):
        calls = {"n": 0}
        t = {"now": 0.0}

        def fetch(*a, **k):
            calls["n"] += 1
            if calls["n"] == 2:
                raise c.ApiError(503, "unknown", "oops")
            return raw_club([m("#A", "A", calls["n"])])

        def sleep(s):
            t["now"] += s

        with tempfile.TemporaryDirectory() as d:
            rc = c.run("b", "t", "#CLUB", Path(d), 5, 1, fetch=fetch, sleep=sleep, clock=lambda: t["now"])
        self.assertEqual(rc, 0)
        self.assertEqual(calls["n"], 5)

    def _run_fake(self, fetch, duration=3000, interval=60):
        t = {"now": 0.0}

        def sleep(sec):
            t["now"] += sec

        with tempfile.TemporaryDirectory() as d:
            rc = c.run("b", "t", "#CLUB", Path(d), duration, interval, fetch=fetch, sleep=sleep, clock=lambda: t["now"])
        return rc

    def test_isolated_403_does_not_abort(self):
        calls = {"n": 0}

        def fetch(*a, **k):
            calls["n"] += 1
            if calls["n"] in (3, 4):
                raise c.ApiError(403, "accessDenied.invalidIp", "momentaneo")
            return raw_club([m("#A", "A", calls["n"])])
        self.assertEqual(self._run_fake(fetch), 0)
        self.assertGreater(calls["n"], 10)

    def test_long_outage_never_aborts_and_recovers(self):
        calls = {"n": 0}

        def fetch(*a, **k):
            calls["n"] += 1
            if 5 <= calls["n"] <= 16:  # 12 falhas seguidas (manutencao): antes abortava com 10
                raise c.ApiError(503, "unknown", "manutencao")
            return raw_club([m("#A", "A", calls["n"])])
        self.assertEqual(self._run_fake(fetch, duration=6000), 0)
        self.assertGreater(calls["n"], 16)

    def test_round_with_no_success_returns_1_not_fatal(self):
        def fetch(*a, **k):
            raise c.ApiError(500, "unknown", "fora do ar")
        self.assertEqual(self._run_fake(fetch), 1)

    def test_wrong_club_tag_is_fatal_after_repeats(self):
        def fetch(*a, **k):
            raise c.ApiError(404, "notFound", "sem clube")
        self.assertEqual(self._run_fake(fetch), 2)

    def test_backoff_grows_but_is_capped(self):
        t = {"now": 0.0}
        gaps = []

        def fetch(*a, **k):
            gaps.append(t["now"])
            raise c.ApiError(500, "unknown", "x")

        def sleep(sec):
            t["now"] += sec

        with tempfile.TemporaryDirectory() as d:
            c.run("b", "t", "#CLUB", Path(d), 3000, 60, fetch=fetch, sleep=sleep, clock=lambda: t["now"])
        diffs = [b - a for a, b in zip(gaps, gaps[1:])]
        self.assertEqual(diffs[0], 60)
        self.assertGreater(diffs[3], diffs[1])
        self.assertLessEqual(max(diffs), 60 + c.MAX_BACKOFF)

    def test_normalize_tag(self):
        self.assertEqual(c.normalize_tag("2yo0abc"), "#2Y00ABC")
        self.assertEqual(c.normalize_tag("%232ABC"), "#2ABC")
        self.assertEqual(c.normalize_tag(" #2abc "), "#2ABC")


if __name__ == "__main__":
    unittest.main()
