import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import collector as c  # noqa: E402
import profiles as p  # noqa: E402

NOW = "2026-12-21T09:00:00Z"


def make_data(tmp: Path, members=("#A", "#B"), events=()):
    (tmp / "events").mkdir(parents=True, exist_ok=True)
    (tmp / "state.json").write_text(json.dumps({
        "club_tag": "#CLUB", "club": {"name": "Clube"},
        "members": {t: {"name": "Nome " + t, "role": "member", "trophies": 100} for t in members},
    }))
    (tmp / "events" / "2026-12.jsonl").write_text("\n".join(json.dumps(e) for e in events) + "\n")


def left(tag, ts):
    return {"ts": ts, "type": "member_left", "tag": tag, "name": "Nome " + tag, "role": "member", "trophies": 50}


def joined(tag, ts):
    return {"ts": ts, "type": "member_joined", "tag": tag, "name": "Nome " + tag, "role": "member", "trophies": 50}


def snap(ts, reason="first"):
    return {"ts": ts, "reason": reason, "name": "x", "trophies": 1}


def put_profile(tmp, tag, *snaps):
    path = p.profile_path(tmp, tag)
    c.atomic_write(path, json.dumps({"tag": tag, "snapshots": list(snaps)}))


RAW = {"tag": "#A", "name": "Ana", "trophies": 30000, "highestTrophies": 31000, "expLevel": 150,
       "3vs3Victories": 5000, "soloVictories": 900, "duoVictories": 400,
       "club": {"tag": "#OUTRO", "name": "Outro Clube"},
       "brawlers": [{"name": "SHELLY", "trophies": 800}, {"name": "COLT", "trophies": 1000}, {"name": "BO", "trophies": 20}]}


class SnapshotTests(unittest.TestCase):
    def test_fields(self):
        s = p.snapshot_from_player(RAW, "first", NOW)
        self.assertEqual((s["highestTrophies"], s["expLevel"], s["victories3v3"], s["soloVictories"], s["duoVictories"]),
                         (31000, 150, 5000, 900, 400))
        self.assertEqual(s["brawlers"], 3)
        self.assertEqual(s["topBrawler"], {"name": "COLT", "trophies": 1000})
        self.assertEqual(s["club"], {"tag": "#OUTRO", "name": "Outro Clube"})

    def test_missing_fields_become_none(self):
        s = p.snapshot_from_player({"name": "Sem nada"}, "first", NOW)
        self.assertIsNone(s["highestTrophies"])
        self.assertIsNone(s["brawlers"])
        self.assertIsNone(s["topBrawler"])
        self.assertIsNone(s["club"])  # jogador sem clube

    def test_no_club_key_or_empty_club(self):
        self.assertIsNone(p.snapshot_from_player({"club": {}}, "x", NOW)["club"])
        self.assertIsNone(p.snapshot_from_player({"club": None}, "x", NOW)["club"])


class StorageTests(unittest.TestCase):
    def test_profile_path_rejects_strange_tags(self):
        tmp = Path("/tmp/x")
        for bad in ["../x", "#../x", "#ab c", "", None, "#A/B", "A", "#a", "#" + "A" * 40]:
            self.assertIsNone(p.profile_path(tmp, bad), bad)
        self.assertEqual(p.profile_path(tmp, "#2YO0ABC"), tmp / "profiles" / "2YO0ABC.json")

    def test_snapshot_cap_keeps_first_and_latest(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            for i in range(p.MAX_SNAPSHOTS + 10):
                p.add_snapshot(tmp, "#A", snap(f"2026-12-{1 + i // 24:02d}T{i % 24:02d}:00:00Z", reason=str(i)))
            prof = p.load_profile(tmp, "#A")
            self.assertEqual(len(prof["snapshots"]), p.MAX_SNAPSHOTS)
            self.assertEqual(prof["snapshots"][0]["reason"], "0")
            self.assertEqual(prof["snapshots"][-1]["reason"], str(p.MAX_SNAPSHOTS + 9))

    def test_corrupt_profile_is_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            (tmp / "profiles").mkdir()
            (tmp / "profiles" / "A.json").write_text("{nao e json")
            self.assertIsNone(p.load_profile(tmp, "#A"))
            self.assertEqual(p.load_all_profiles(tmp), {})

    def test_ex_members(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, events=[
                left("#E", "2026-12-10T10:00:00Z"),
                left("#R", "2026-12-11T10:00:00Z"), joined("#R", "2026-12-12T10:00:00Z"),   # voltou
                joined("#N", "2026-12-13T10:00:00Z"), left("#N", "2026-12-14T10:00:00Z"), # entrou e saiu
                left("#E", "2026-12-15T10:00:00Z"),  # E: saiu de novo (a ultima saida vale)
            ])
            self.assertEqual(p.ex_members(tmp), {"#E": "2026-12-15T10:00:00Z", "#N": "2026-12-14T10:00:00Z"})


class PlanTests(unittest.TestCase):
    def test_priority_and_refresh(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=("#A", "#B", "#C"), events=[
                left("#E", "2026-12-20T10:00:00Z"),   # saiu, foto so de antes
                left("#F", "2026-12-18T10:00:00Z"),   # saiu, ja tem foto depois
                left("#G", "2026-12-01T10:00:00Z"),   # saiu faz tempo, foto velha (14 dias)
            ])
            put_profile(tmp, "#A", snap("2026-12-20T00:00:00Z"))   # fresca
            put_profile(tmp, "#C", snap("2026-12-05T00:00:00Z"))   # 16 dias: refresh
            put_profile(tmp, "#E", snap("2026-12-19T00:00:00Z"))   # antes de sair
            put_profile(tmp, "#F", snap("2026-12-19T00:00:00Z"))
            put_profile(tmp, "#G", snap("2026-12-07T00:00:00Z"))   # 14 dias, mas depois da saida
            # #B nao tem perfil nenhum
            self.assertEqual(p.plan(tmp, NOW), [("#E", "after_leaving"), ("#B", "first"), ("#C", "refresh"), ("#G", "refresh")])

    def test_nothing_to_do_without_state(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(p.plan(Path(d), NOW), [])

    def test_member_who_rejoined_is_not_ex(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=("#A",), events=[left("#A", "2026-12-10T10:00:00Z"), joined("#A", "2026-12-11T10:00:00Z")])
            put_profile(tmp, "#A", snap("2026-12-20T00:00:00Z"))
            self.assertEqual(p.plan(tmp, NOW), [])


class SyncTests(unittest.TestCase):
    def run_sync(self, tmp, fetch, **kw):
        buf = io.StringIO()
        logs = []
        counts = p.sync_profiles("base", "tok", tmp, fetch=fetch, now_fn=lambda: NOW, sleep=lambda s: None,
                                 log=logs.append, **kw)
        return counts, logs

    def test_saves_snapshots_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=("#A",), events=[left("#E", "2026-12-20T10:00:00Z")])
            calls = []
            def fetch(base, token, tag):
                calls.append(tag)
                return {**RAW, "tag": tag}
            counts, _ = self.run_sync(tmp, fetch)
            self.assertEqual(sorted(calls), ["#A", "#E"])
            self.assertEqual(counts["saved"], 2)
            self.assertEqual(p.load_profile(tmp, "#E")["snapshots"][0]["reason"], "after_leaving")
            self.assertEqual(p.load_profile(tmp, "#A")["snapshots"][0]["reason"], "first")
            calls.clear()
            counts, _ = self.run_sync(tmp, fetch)       # segunda rodada: nada a fazer
            self.assertEqual((calls, counts["planned"]), ([], 0))

    def test_404_is_recorded_and_not_retried(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=("#A",))
            def fetch(*a):
                raise c.ApiError(404, "notFound", "x")
            counts, _ = self.run_sync(tmp, fetch)
            self.assertEqual(counts["not_found"], 1)
            self.assertEqual(p.load_profile(tmp, "#A")["snapshots"][0]["error"], "not_found")
            self.assertEqual(p.plan(tmp, NOW), [])

    def test_auth_and_rate_limit_abort(self):
        for status, texto in [(403, "chave"), (401, "chave"), (429, "limite")]:
            with tempfile.TemporaryDirectory() as d:
                tmp = Path(d)
                make_data(tmp, members=("#A", "#B", "#C"))
                calls = []
                def fetch(b, t, tag, status=status):
                    calls.append(tag)
                    raise c.ApiError(status, "r", "m")
                counts, logs = self.run_sync(tmp, fetch)
                self.assertEqual(len(calls), 1, status)
                self.assertIn(texto, counts["aborted"])
                self.assertIn("interrompido", logs[-1])

    def test_network_errors_are_counted_and_stop_after_five(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=tuple(f"#M{i}" for i in range(9)))
            calls = []
            def fetch(b, t, tag):
                calls.append(tag)
                raise TimeoutError()
            counts, _ = self.run_sync(tmp, fetch)
            self.assertEqual((len(calls), counts["errors"]), (5, 5))
            self.assertEqual(counts["aborted"], "erros seguidos")

    def test_error_then_success_resets_the_streak(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=tuple(f"#M{i}" for i in range(8)))
            n = {"i": 0}
            def fetch(b, t, tag):
                n["i"] += 1
                if n["i"] % 2:
                    raise c.ApiError(500, "x", "y")
                return RAW
            counts, _ = self.run_sync(tmp, fetch)
            self.assertEqual((counts["saved"], counts["errors"], counts["aborted"]), (4, 4, ""))

    def test_max_calls(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=tuple(f"#M{i}" for i in range(10)))
            calls = []
            counts, _ = self.run_sync(tmp, lambda b, t, tag: calls.append(tag) or RAW, max_calls=3)
            self.assertEqual((len(calls), counts["planned"]), (3, 3))

    def test_log_never_shows_names_or_tags(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            make_data(tmp, members=("#SECRETTAG",))
            _, logs = self.run_sync(tmp, lambda *a: RAW)
            text = " ".join(logs)
            for secret in ("SECRETTAG", "Ana", "Outro Clube"):
                self.assertNotIn(secret, text)


class MainHookTests(unittest.TestCase):
    ENV = {"BS_API_TOKEN": "t", "BS_CLUB_TAG": "#X"}

    def call_main(self, rc, flag=True, boom=False):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, self.ENV), \
                mock.patch.object(c, "run", return_value=rc), \
                mock.patch.object(p, "sync_profiles", side_effect=RuntimeError("x") if boom else None) as sync, \
                contextlib.redirect_stdout(io.StringIO()):
            argv = ["--data-dir", d] + (["--profiles"] if flag else [])
            return c.main(argv), sync

    def test_runs_when_flag_set(self):
        rc, sync = self.call_main(0)
        self.assertEqual(rc, 0)
        sync.assert_called_once()

    def test_not_without_flag_or_after_fatal(self):
        self.assertEqual(self.call_main(0, flag=False)[1].call_count, 0)
        rc, sync = self.call_main(2)
        self.assertEqual((rc, sync.call_count), (2, 0))

    def test_failure_does_not_change_exit_code(self):
        rc, sync = self.call_main(1, boom=True)
        self.assertEqual(rc, 1)
        self.assertEqual(sync.call_count, 1)


if __name__ == "__main__":
    unittest.main()
