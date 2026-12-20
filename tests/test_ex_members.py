import csv
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import reports as r  # noqa: E402

NOW = datetime(2026, 12, 21, 9, 10, tzinfo=timezone.utc)
FIRST = "2026-12-11T10:00:00Z"
RESET = "2026-12-15T08:00:00Z"


def tc(ts, tag, name, old, new):
    return {"ts": ts, "type": "trophies_changed", "tag": tag, "name": name, "old": old, "new": new, "delta": new - old}


def joined(ts, tag, name, role="member", t=100):
    return {"ts": ts, "type": "member_joined", "tag": tag, "name": name, "role": role, "trophies": t}


def left(ts, tag, name, role="member", t=100):
    return {"ts": ts, "type": "member_left", "tag": tag, "name": name, "role": role, "trophies": t}


def state():
    mem = lambda n: {"name": n, "role": "member", "trophies": 100}  # noqa: E731
    return {"club_tag": "#CLUB", "club": {"name": "Clube", "trophies": 300},
            "members": {"#A": mem("Ana"), "#B": mem("Beto"), "#R": mem("Rita")}}


def events():
    ev = [{"ts": FIRST, "type": "baseline", "members": 5}]
    # reset de temporada: 5 quedas na mesma consulta
    for tag, nm in [("#A", "Ana"), ("#B", "Beto"), ("#C", "Caio"), ("#E", "Edu"), ("#N", "Nina")]:
        ev.append(tc(RESET, tag, nm, 1000, 900))
    ev += [
        # E: ja estava no clube antes da coleta
        tc("2026-12-13T10:00:00Z", "#E", "Edu", 880, 900),
        {"ts": "2026-12-16T10:00:00Z", "type": "role_changed", "tag": "#E", "name": "Edu", "old": "member", "new": "senior"},
        {"ts": "2026-12-17T10:00:00Z", "type": "name_changed", "tag": "#E", "old": "Edu", "new": "Eduardo"},
        left("2026-12-20T10:00:00Z", "#E", "Eduardo", "senior", 950),
        # N: entrou e saiu uma vez
        joined("2026-12-14T00:00:00Z", "#N", "Nina", t=800),
        tc("2026-12-14T12:00:00Z", "#N", "Nina", 800, 830),
        left("2026-12-16T12:00:00Z", "#N", "Nina", "member", 830),
        # M: duas passagens (1 dia + 1 dia)
        joined("2026-12-12T10:00:00Z", "#M", "Mika"),
        left("2026-12-13T10:00:00Z", "#M", "Mika"),
        joined("2026-12-17T10:00:00Z", "#M", "Mika"),
        left("2026-12-18T10:00:00Z", "#M", "Mika"),
        # R: saiu e voltou (esta no estado atual: nao e ex-membro)
        joined("2026-12-12T00:00:00Z", "#R", "Rita"), left("2026-12-13T00:00:00Z", "#R", "Rita"),
        joined("2026-12-14T00:00:00Z", "#R", "Rita"),
    ]
    return sorted(ev, key=lambda e: e["ts"])


PROFILES = {
    "#N": {"tag": "#N", "snapshots": [
        {"ts": "2026-12-17T00:00:00Z", "reason": "after_leaving", "highestTrophies": 5000, "expLevel": 100,
         "victories3v3": 10, "soloVictories": 3, "duoVictories": 4, "brawlers": 20,
         "topBrawler": {"name": "COLT", "trophies": 900}, "club": {"tag": "#OUTRO", "name": "Outro Clube"}},
        {"ts": "2026-12-19T00:00:00Z", "reason": "refresh", "error": "not_found"},
    ]},
    "#M": {"tag": "#M", "snapshots": [
        {"ts": "2026-12-19T00:00:00Z", "reason": "refresh", "highestTrophies": 100, "club": None},
    ]},
}


class ExMembersTests(unittest.TestCase):
    def setUp(self):
        self.ex = r.build_ex_members(state(), events(), PROFILES, NOW)
        self.by = {x["tag"]: x for x in self.ex}

    def test_who_is_listed_and_order(self):
        self.assertEqual([x["tag"] for x in self.ex], ["#E", "#M", "#N"])  # saida mais recente primeiro
        self.assertNotIn("#R", self.by)   # voltou
        self.assertNotIn("#A", self.by)   # nunca saiu
        self.assertNotIn("#C", self.by)   # so tem evento do reset, sem saida registrada

    def test_member_before_collection(self):
        e = self.by["#E"]
        self.assertTrue(e["was_member_before_collection"])
        self.assertIsNone(e["first_joined_at"])
        self.assertEqual(e["times_joined"], 1)
        self.assertEqual(e["days_in_club"], 9.0)  # de 11/12 10:00 ate 20/12 10:00 (minimo)
        self.assertEqual(e["highest_role"], "senior")
        self.assertEqual(e["last_role"], "senior")
        self.assertEqual(e["name"], "Eduardo")
        self.assertEqual(e["names"], ["Edu", "Eduardo"])
        self.assertEqual(e["trophies_at_exit"], 950)

    def test_reset_is_ignored_in_gain_and_activity(self):
        e = self.by["#E"]
        self.assertEqual(e["gain_in_club"], 20)  # so o +20 do dia 13; o -100 do reset nao conta
        self.assertEqual(e["last_activity"], "2026-12-13T10:00:00Z")
        self.assertEqual(e["peak_in_club"], 1000)  # troféus antes do reset (old)

    def test_single_stay(self):
        n = self.by["#N"]
        self.assertFalse(n["was_member_before_collection"])
        self.assertEqual(n["first_joined_at"], "2026-12-14T00:00:00Z")
        self.assertEqual(n["days_in_club"], 2.5)
        self.assertEqual(n["gain_in_club"], 30)
        self.assertEqual(n["times_joined"], 1)
        self.assertEqual(n["left_at"], "2026-12-16T12:00:00Z")

    def test_two_stays(self):
        m = self.by["#M"]
        self.assertEqual((m["times_joined"], m["days_in_club"], m["was_member_before_collection"]), (2, 2.0, False))
        self.assertEqual(m["first_joined_at"], "2026-12-12T10:00:00Z")
        self.assertEqual(m["left_at"], "2026-12-18T10:00:00Z")

    def test_profile_uses_latest_snapshot_without_error(self):
        self.assertEqual(self.by["#N"]["profile"]["club"]["name"], "Outro Clube")  # ignora a foto com erro
        self.assertIsNone(self.by["#E"]["profile"])
        self.assertEqual(self.by["#M"]["profile"]["highestTrophies"], 100)

    def test_no_events_no_ex_members(self):
        self.assertEqual(r.build_ex_members(state(), [], {}, NOW), [])


class ExportTests(unittest.TestCase):
    def make_dir(self, tmp):
        (tmp / "events").mkdir()
        (tmp / "profiles").mkdir()
        (tmp / "state.json").write_text(json.dumps(state()), encoding="utf-8")
        (tmp / "events" / "2026-12.jsonl").write_text("\n".join(json.dumps(e) for e in events()) + "\n", encoding="utf-8")
        for tag, prof in PROFILES.items():
            (tmp / "profiles" / f"{tag[1:]}.json").write_text(json.dumps(prof), encoding="utf-8")
        (tmp / "profiles" / "LIXO.json").write_text("{nao e json", encoding="utf-8")

    def test_files_and_columns(self):
        from openpyxl import load_workbook
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_dir(tmp)
            self.assertEqual(r.run(tmp, NOW, "America/Sao_Paulo", 3, False), 0)

            with (tmp / "exports" / "ex-membros.csv").open(encoding="utf-8") as f:
                rows = list(csv.reader(f))
            self.assertEqual(rows[0], r.EX_HEADERS)
            self.assertEqual(len(rows), 4)
            col = {h: i for i, h in enumerate(r.EX_HEADERS)}
            by_tag = {row[0]: row for row in rows[1:]}
            self.assertEqual(by_tag["#N"][col["Clube atual (perfil)"]], "Outro Clube (#OUTRO)")
            self.assertEqual(by_tag["#N"][col["Brawler principal (perfil)"]], "COLT (900)")
            self.assertEqual(by_tag["#M"][col["Clube atual (perfil)"]], "Sem clube")
            self.assertEqual(by_tag["#E"][col["Clube atual (perfil)"]], "")          # sem perfil ainda
            self.assertEqual(by_tag["#E"][col["Já estava antes da coleta"]], "Sim")
            self.assertEqual(by_tag["#E"][col["Outros nomes"]], "Edu")
            self.assertEqual(by_tag["#N"][col["Recorde (perfil)"]], "5000")

            data = json.loads((tmp / "exports" / "ex-membros.json").read_text(encoding="utf-8"))
            self.assertEqual([x["tag"] for x in data], ["#E", "#M", "#N"])

            wb = load_workbook(tmp / "exports" / "membros.xlsx")
            self.assertEqual(wb["Ex-membros"].max_row, 4)
            self.assertEqual([c.value for c in wb["Ex-membros"][1]], r.EX_HEADERS)

    def test_run_without_ex_members_still_writes_empty_files(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            (tmp / "events").mkdir()
            (tmp / "state.json").write_text(json.dumps(state()), encoding="utf-8")
            (tmp / "events" / "2026-12.jsonl").write_text(json.dumps({"ts": FIRST, "type": "baseline", "members": 3}) + "\n")
            self.assertEqual(r.run(tmp, NOW, "America/Sao_Paulo", 3, False), 0)
            self.assertEqual(json.loads((tmp / "exports" / "ex-membros.json").read_text()), [])
            self.assertEqual(len(list(csv.reader((tmp / "exports" / "ex-membros.csv").open(encoding="utf-8")))), 1)

    def test_load_profiles_skips_bad_files(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            self.make_dir(tmp)
            self.assertEqual(sorted(r.load_profiles(tmp)), ["#M", "#N"])


if __name__ == "__main__":
    unittest.main()
