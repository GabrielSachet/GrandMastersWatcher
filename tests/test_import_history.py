import json
import sys
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path

import openpyxl

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import import_history as ih  # noqa: E402

EX_HDR_OLD = ["Nome", "ID", "Saída", "Data (última)", "Permaban?", "Motivo da expulsão"]
EX_HDR_NEW = ["Nome", "ID", "Saída", "Data (última)", "Pig", "Permaban?", "Motivo da expulsão", "Discord"]


def make_sheet(path: Path, header, members, ex_header, exs):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(header)
    for r in members:
        ws.append(r)
    ws.append([None, "Bom dia"])  # lixo no meio (anotações soltas)
    for _ in range(6):
        ws.append([" "])  # linhas em branco entre as seções
    ws.append(ex_header)
    for r in exs:
        ws.append(r)
    wb.save(path)


class ImportHistoryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.src = Path(self.tmp.name)
        # planilha 1: layout antigo ("100k", "O que é no clube", "Safe?")
        make_sheet(self.src / "Clube brawl stars (20-01-2026_16h-04m).xlsx",
                   ["Nome", "ID", "O que é no clube", "Safe?", "Troféus", "Anotações", "Informações diversas"],
                   [["Ana", "(#AAA111)", "Perito", "Sim", "100k", None, "lixo"],
                    ["Beto", "(#BBB222)", "Membro", "-", "96,5k", None, None]],
                   EX_HDR_OLD, [["Xavi", "(#XXX333)", "Saiu", datetime(2025, 11, 14), "-", "-"]])
        # planilha 2: layout novo ("Cargo", Pig, "Troféus" em K)
        make_sheet(self.src / "Clube brawl stars (20-12-2026_21h-30m).xlsx",
                   ["Nome", "ID", "Cargo", "Dias off p/ ser expulso", "Pig", "Troféus", "Anotações", "Discord", "Entrou", "6 Meses"],
                   [["Ana 👑", "(#AAA111)", "Vice-presidente", "3d", 21.0, 126.8, '(mudou o nome de "Ana" para "Ana 👑")', "ana_d", datetime(2025, 4, 7), "⭐"],
                    ["Xavi", "(#XXX333)", "Membro", "-", 0.0, 10.0, "-", "-", datetime(2026, 12, 7), datetime(2027, 6, 7)],
                    [None, "--", "Membro", "3d", 0.0, 0.0, "-", "-", 0.0, datetime(1900, 6, 30)]],
                   EX_HDR_NEW, [
                       ["Beto", "(#BBB222)", "Expulso II", "30/12/2025 - 29/10/2026", 11.0, "Sim", '3 dias off (mudou o nome de "B1" para "Beto")', "bb"],
                       ["Luca", "(#LLL444)", "Saiu", "22/10/2026 - 02/11/2029", 0.0, "-", "-", "-"],
                       ["Xavi", "(#XXX333)", "Expulso", "~~01/05/2025", 6.0, "-", "3 dias off (Data aproximada)", "-"],
                       ["Sem Id", "?", "Expulso", "?", "?", "-", "3 dias off", "-"],
                   ])
        self.h = ih.build(self.src)
        self.by = {p["tag"]: p for p in self.h["players"]}

    def tearDown(self):
        self.tmp.cleanup()

    def test_parsers(self):
        self.assertEqual(ih.parse_trophies_k("96,5k"), 96.5)
        self.assertEqual(ih.parse_trophies_k("100k"), 100.0)
        self.assertEqual(ih.parse_trophies_k(126.8), 126.8)
        self.assertEqual(ih.parse_trophies_k(98321), 98.3)
        self.assertIsNone(ih.parse_trophies_k("?"))
        self.assertIsNone(ih.parse_trophies_k(0.0))
        self.assertEqual(ih.clean_tag("(#8jq0gyp8o)"), "#8JQ0GYP80")  # O vira 0, como na API
        self.assertIsNone(ih.clean_tag("--"))
        self.assertEqual(ih.renames('x (mudou o nome de "A" para "B" para "C")'), ["A", "B", "C"])
        self.assertEqual(ih.exit_of("Expulso IV"), ("expelled", 4))
        self.assertEqual(ih.parse_date(datetime(1900, 6, 30)), (None, False))
        self.assertEqual(ih.parse_date("~~01/05/2025"), (date(2025, 5, 1), True))

    def test_snapshots_in_order_with_utc_time(self):
        self.assertEqual([s["ts"] for s in self.h["snapshots"]], ["2026-01-20T19:04:00Z", "2026-12-21T00:30:00Z"])

    def test_member_history_across_layouts(self):
        a = self.by["#AAA111"]
        self.assertEqual(a["status"], "member")
        self.assertEqual([k for _, k in a["trophiesK"]], [100.0, 126.8])
        self.assertEqual([r for _, r in a["roles"]], ["senior", "vicePresident"])
        self.assertEqual(a["names"], ["Ana", "Ana 👑"])
        self.assertEqual(a["name"], "Ana 👑")
        self.assertEqual(a["joinedAt"], "2025-04-07")
        for ignored in ("discord", "pig", "sixMonthsDone", "sixMonthsAt"):
            self.assertNotIn(ignored, a)

    def test_rejoined_member_keeps_past_exit(self):
        x = self.by["#XXX333"]
        self.assertEqual(x["status"], "member")  # está na lista de membros da última planilha
        self.assertEqual(x["pastExit"]["exitType"], "expelled")
        self.assertTrue(x["pastExit"]["leftApprox"])
        self.assertNotIn("exitType", x)

    def test_ex_member_details(self):
        b = self.by["#BBB222"]
        self.assertEqual((b["status"], b["exitType"], b["exitCount"]), ("expelled", "expelled", 2))
        self.assertTrue(b["permaban"])
        self.assertEqual((b["joinedAt"], b["leftAt"]), ("2025-12-30", "2026-10-29"))
        self.assertIn("B1", b["names"])
        self.assertEqual([k for _, k in b["trophiesK"]], [96.5])  # visto como membro na planilha antiga

    def test_future_left_date_is_flagged_not_trusted(self):
        l = self.by["#LLL444"]
        self.assertIsNone(l["leftAt"])
        self.assertTrue(l["leftSuspect"])
        self.assertEqual(l["leftRaw"], "22/10/2026 - 02/11/2029")

    def test_ex_member_without_id_is_kept(self):
        n = self.by["sem-id:sem id"]
        self.assertTrue(n["noTag"])
        self.assertEqual((n["name"], n["status"], n["exitType"], n["reason"]), ("Sem Id", "expelled", "expelled", "3 dias off"))
        self.assertIsNone(n["leftAt"])
        self.assertEqual(n["trophiesK"], [])

    def test_ignored_columns_are_not_imported(self):
        blob = json.dumps(self.h, ensure_ascii=False)
        for junk in ("lixo", "Bom dia", "3d", "ana_d", "gm_gc001"):
            self.assertNotIn(junk, blob)

    def test_cli_writes_file(self):
        out = Path(self.tmp.name) / "data"
        self.assertEqual(ih.main(["--src", str(self.src), "--data-dir", str(out)]), 0)
        j = json.loads((out / "history" / "history.json").read_text(encoding="utf-8"))
        self.assertEqual(len(j["players"]), 5)


if __name__ == "__main__":
    unittest.main()
