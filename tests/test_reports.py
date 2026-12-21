import csv
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import reports as r  # noqa: E402

NOW = datetime(2026, 12, 21, 9, 10, tzinfo=timezone.utc)  # segunda-feira
RESET = "2026-12-15T08:00:00Z"


def tc(ts, tag, name, old, new):
    return {"ts": ts, "type": "trophies_changed", "tag": tag, "name": name, "old": old, "new": new, "delta": new - old}


def make_state():
    mem = lambda n, role, t: {"name": n, "role": role, "trophies": t}  # noqa: E731
    return {"club_tag": "#CLUB", "club": {"name": "Clube", "trophies": 6000},
            "members": {"#A": mem("Ana", "president", 1000), "#B": mem("Beto", "member", 900),
                        "#C": mem("Caio", "member", 800), "#D": mem("Duda", "member", 700),
                        "#F": mem("Fabi", "senior", 600), "#G": mem("Gabi", "member", 500)}}


def make_events():
    ev = [{"ts": "2026-12-11T10:00:00Z", "type": "baseline", "members": 5}]
    # reset de temporada: 5 quedas na mesma consulta
    for tag, nm in [("#A", "Ana"), ("#B", "Beto"), ("#C", "Caio"), ("#E", "Edu"), ("#F", "Fabi")]:
        ev.append(tc(RESET, tag, nm, 1000, 900))
    ev += [
        tc("2026-12-16T12:00:00Z", "#B", "Beto", 900, 910),
        tc("2026-12-18T12:00:00Z", "#A", "Ana", 900, 920),
        {"ts": "2026-12-19T12:00:00Z", "type": "member_joined", "tag": "#D", "name": "Duda", "role": "member", "trophies": 695},
        tc("2026-12-20T01:00:00Z", "#D", "Duda", 695, 700),
        {"ts": "2026-12-20T10:00:00Z", "type": "role_changed", "tag": "#F", "name": "Fabi", "old": "member", "new": "senior"},
        tc("2026-12-20T12:00:00Z", "#A", "Ana", 920, 950),
        {"ts": "2026-12-20T15:00:00Z", "type": "member_left", "tag": "#E", "name": "Edu", "role": "member", "trophies": 880},
    ]
    return sorted(ev, key=lambda e: e["ts"])


class MetricsTests(unittest.TestCase):
    def setUp(self):
        self.state, self.events = make_state(), make_events()
        self.m = r.compute(self.state, self.events, NOW, 3)
        self.by = {x["tag"]: x for x in self.m["rows"]}

    def test_reset_detected_and_ignored(self):
        self.assertEqual(self.m["resets"], {RESET})
        self.assertEqual(self.by["#A"]["gain_30d"], 50)  # 20 + 30, sem o -100 do reset

    def test_windows(self):
        self.assertEqual(self.by["#A"]["gain_24h"], 30)
        self.assertEqual(self.by["#A"]["gain_7d"], 50)

    def test_status(self):
        self.assertEqual(self.by["#A"]["status"], "Ativo")
        self.assertEqual(self.by["#D"]["status"], "Ativo")
        self.assertTrue(self.by["#B"]["status"].startswith("Inativo"))   # parado ~5 dias
        self.assertTrue(self.by["#C"]["status"].startswith("Inativo"))   # so o reset, sem atividade
        self.assertTrue(self.by["#G"]["status"].startswith("Inativo"))   # nenhum evento

    def test_join_role_left(self):
        self.assertIsNotNone(self.by["#D"]["joined_at"])
        self.assertEqual(self.by["#F"]["role_changes"], 1)
        self.assertEqual([x["tag"] for x in self.m["left"]], ["#E"])

    def test_insufficient_coverage(self):
        m = r.compute(self.state, self.events, datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc), 3)
        self.assertTrue(all(x["status"] == "Sem dados suficientes" for x in m["rows"] if x["last_activity"] is None))

    def test_rejoin_removes_from_left(self):
        ev = self.events + [{"ts": "2026-12-20T16:00:00Z", "type": "member_joined", "tag": "#E", "name": "Edu", "role": "member", "trophies": 880}]
        st = make_state()
        st["members"]["#E"] = {"name": "Edu", "role": "member", "trophies": 880}
        m = r.compute(st, sorted(ev, key=lambda e: e["ts"]), NOW, 3)
        self.assertEqual(m["left"], [])


class ReportTests(unittest.TestCase):
    def test_daily_and_weekly_text(self):
        tz = r.get_tz("America/Sao_Paulo")
        st, ev = make_state(), make_events()
        d = r.build_report("daily", st, ev, NOW, tz, "America/Sao_Paulo", 3)
        self.assertIn("Relatório diário — 2026-12-21", d)
        self.assertIn("Edu", d)       # saiu nas ultimas 24 h
        self.assertIn("Fabi", d)      # mudou de cargo
        self.assertNotIn("Reset de temporada", d)
        w = r.build_report("weekly", st, ev, NOW, tz, "America/Sao_Paulo", 3)
        self.assertIn("Duda", w)      # entrou na semana
        self.assertIn("Reset de temporada detectado", w)
        self.assertIn("+65", w)       # 30 + 20 + 10 + 5, sem o reset
        self.assertIn("Beto", w)      # inativo

    def test_pipe_in_name_is_escaped(self):
        self.assertEqual(r.md_escape("a|b"), "a\\|b")


class RunTests(unittest.TestCase):
    def test_run_writes_files(self):
        from openpyxl import load_workbook
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "events").mkdir()
            (data / "state.json").write_text(json.dumps(make_state()), encoding="utf-8")
            with (data / "events" / "2026-12.jsonl").open("w", encoding="utf-8") as f:
                for e in make_events():
                    f.write(json.dumps(e, ensure_ascii=False) + "\n")
                f.write("linha corrompida\n")
            rc = r.run(data, NOW, "America/Sao_Paulo", 3, None)  # segunda: gera semanal
            self.assertEqual(rc, 0)
            self.assertTrue((data / "reports" / "daily" / "2026-12-21.md").exists())
            self.assertEqual(len(list((data / "reports" / "weekly").glob("*.md"))), 1)
            wb = load_workbook(data / "exports" / "membros.xlsx")
            self.assertEqual(wb.sheetnames, ["Membros", "Ex-membros", "Eventos"])
            self.assertEqual(wb["Membros"].max_row, 7)       # cabecalho + 6
            self.assertEqual(wb["Membros"]["B2"].value, "Ana")  # maior troféus primeiro
            self.assertEqual(wb["Ex-membros"].max_row, 2)
            with (data / "exports" / "membros.csv").open(encoding="utf-8") as f:
                rows = list(csv.reader(f))
            self.assertEqual(len(rows), 7)
            self.assertEqual(rows[0], r.MEMBER_HEADERS)

    def test_no_weekly_on_other_days(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "events").mkdir()
            (data / "state.json").write_text(json.dumps(make_state()), encoding="utf-8")
            (data / "events" / "2026-12.jsonl").write_text(
                "\n".join(json.dumps(e) for e in make_events()) + "\n", encoding="utf-8")
            r.run(data, datetime(2026, 12, 22, 9, 10, tzinfo=timezone.utc), "America/Sao_Paulo", 3, None)  # terca
            self.assertFalse((data / "reports" / "weekly").exists())

    def test_live_updates_exports_but_not_reports(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d)
            (data / "state.json").write_text(json.dumps(make_state()), encoding="utf-8")
            (data / "events").mkdir()
            (data / "events" / "2026-12.jsonl").write_text(
                "\n".join(json.dumps(e) for e in make_events()) + "\n", encoding="utf-8")
            self.assertEqual(r.run(data, NOW, "America/Sao_Paulo", 3, None, live=True), 0)
            self.assertTrue((data / "exports" / "membros.csv").exists())
            self.assertTrue((data / "exports" / "membros.xlsx").exists())
            self.assertTrue((data / "exports" / "ex-membros.json").exists())
            self.assertFalse((data / "reports").exists())

    def test_missing_state(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(r.run(Path(d), NOW, "America/Sao_Paulo", 3, None), 2)


if __name__ == "__main__":
    unittest.main()
