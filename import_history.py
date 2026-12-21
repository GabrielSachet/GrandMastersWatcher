#!/usr/bin/env python3
"""Importa o historico das planilhas manuais do clube para <data-dir>/history/history.json.

As planilhas ("Clube brawl stars (DD-MM-AAAA_HHh-MMm).xlsx") tem duas secoes:
membros atuais (linha 2 em diante) e ex-membros (depois do cabecalho "Nome | ID | Saida | ...").
O layout mudou varias vezes ao longo do ano, entao as colunas sao lidas pelo NOME do cabecalho.

NAO sao importados (anotacoes sem utilidade): "Informacoes diversas", "Dias off p/ ser expulso" e "Safe?".

Uso:
    python import_history.py --src "pasta com os .xlsx" --data-dir data [--tz America/Sao_Paulo]

O resultado tem dados pessoais: guarde-o so no repositorio PRIVADO de dados (history/history.json).
O painel o inclui no pacote criptografado.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

SCHEMA = 1
FILE_RE = re.compile(r"\((\d{1,2})-(\d{1,2})-(\d{4})_(\d{1,2})h-?(\d{1,2})m\)", re.I)
TAG_RE = re.compile(r"^\(?\s*(#[0-9A-Za-z]{3,15})\s*\)?$")
DATE_RE = re.compile(r"(\d{1,2})/(\d{1,2})/(\d{4})")
RENAME_RE = re.compile(r'mudou o nome de((?:\s*"[^"]*"\s*(?:para)?)+)', re.I)

ROLE_MAP = {
    "presidente": "president", "vice-presidente": "vicePresident", "vice presidente": "vicePresident",
    "perito": "senior", "senior": "senior", "membro": "member",
}
EXIT_MAP = {"saiu": "left", "sau": "left", "saída": "left", "saida": "left", "expulso": "expelled", "banido": "banned"}
ROMAN = {"": 1, "i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5, "vi": 6}


def norm(s) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower().strip()
    return re.sub(r"\s+", " ", s)


def clean_tag(v) -> str | None:
    m = TAG_RE.match(str(v or "").strip())
    if not m:
        return None
    return "#" + m.group(1)[1:].upper().replace("O", "0")


def snapshot_time(path: Path, tz: ZoneInfo) -> datetime | None:
    m = FILE_RE.search(path.name)
    if not m:
        return None
    d, mo, y, h, mi = map(int, m.groups())
    return datetime(y, mo, d, h, mi, tzinfo=tz).astimezone(timezone.utc)


def parse_trophies_k(v) -> float | None:
    """Trofeus em milhares (K). Aceita '100k', '96,5k', 126.8 e (raro) valores inteiros grandes."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        k = float(v) / 1000 if v > 1000 else float(v)
    else:
        s = str(v).strip().lower().replace(",", ".")
        m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*k?", s)
        if not m:
            return None
        k = float(m.group(1))
        if k > 1000:
            k /= 1000
    return round(k, 1) if k > 0 else None


def parse_date(v) -> tuple[date | None, bool]:
    """-> (data, aproximada). Ignora o '0' e as datas de 1900 usadas como preenchimento."""
    if isinstance(v, datetime):
        d = v.date()
        return (None, False) if d.year < 2000 else (d, False)
    if isinstance(v, date):
        return (None, False) if v.year < 2000 else (v, False)
    s = str(v or "")
    m = DATE_RE.search(s)
    if not m:
        return None, False
    try:
        d = date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
    except ValueError:
        return None, False
    return d, "~" in s


def parse_exit_dates(v) -> dict:
    """Coluna 'Data (ultima)': data unica = saida; 'A - B' = entrada - saida; '~~D' = aproximada."""
    out = {"joined": None, "left": None, "approx": False, "raw": None}
    if v is None or str(v).strip() in ("", "?", "-"):
        return out
    if isinstance(v, (datetime, date)):
        out["left"], _ = parse_date(v)
        return out
    s = str(v)
    out["raw"] = s
    found = DATE_RE.findall(s)
    ds = []
    for dd, mm, yy in found:
        try:
            ds.append(date(int(yy), int(mm), int(dd)))
        except ValueError:
            ds.append(None)
    if len(ds) >= 2:
        out["joined"], out["left"] = ds[0], ds[1]
    elif len(ds) == 1:
        out["left"] = ds[0]
    out["approx"] = "~" in s
    return out


def role_of(v) -> str | None:
    return ROLE_MAP.get(norm(v))


def exit_of(v) -> tuple[str, int]:
    n = norm(v)
    base, _, rest = n.partition(" ")
    return EXIT_MAP.get(base, "unknown"), ROMAN.get(rest.strip(), 1)


def renames(text) -> list[str]:
    """Nomes citados em '(mudou o nome de "A" para "B" ...)', do mais antigo ao mais novo."""
    names: list[str] = []
    for m in RENAME_RE.finditer(str(text or "")):
        for n in re.findall(r'"([^"]*)"', m.group(1)):
            n = n.strip()
            if n and n not in names:
                names.append(n)
    return names


def col_map(header) -> dict:
    """Nome logico -> indice da coluna, pelo texto do cabecalho (varia entre planilhas)."""
    m: dict[str, int] = {}
    for i, h in enumerate(header or []):
        n = norm(h)
        if not n:
            continue
        if n == "nome":
            m.setdefault("name", i)
        elif n == "id":
            m.setdefault("tag", i)
        elif n in ("cargo", "o que e no clube"):
            m.setdefault("role", i)
        elif n.startswith("trofeus"):
            m.setdefault("trophies", i)
        elif n in ("pig", "megapig"):
            m.setdefault("pig", i)
        elif n.startswith("anotac"):
            m.setdefault("notes", i)
        elif n == "discord":
            m.setdefault("discord", i)
        elif n in ("data que entrou", "entrou"):
            m.setdefault("joined", i)
        elif n == "6 meses":
            m.setdefault("six", i)
        elif n == "saida":
            m.setdefault("exit", i)
        elif n.startswith("data"):
            m.setdefault("exit_date", i)
        elif n.startswith("permaban"):
            m.setdefault("permaban", i)
        elif n.startswith("motivo"):
            m.setdefault("reason", i)
        # ignoradas de proposito: "safe?", "dias off p/ ser expulso", "informacoes diversas"
    return m


def cell(row, m, key):
    i = m.get(key)
    return row[i] if i is not None and i < len(row) else None


def text(v) -> str | None:
    s = str(v).strip() if v is not None else ""
    return None if s in ("", "-", "?", "--") else s


def read_snapshot(path: Path) -> dict:
    import openpyxl
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb.worksheets[0]
    rows = [tuple(r) for r in ws.iter_rows(values_only=True)]
    wb.close()
    if not rows:
        return {"members": {}, "exs": {}, "dups": 0}
    ex_i = next((i for i, r in enumerate(rows) if norm(r[0] if r else None) == "nome" and len(r) > 2 and norm(r[2]) == "saida"), len(rows))
    mm, xm = col_map(rows[0]), col_map(rows[ex_i]) if ex_i < len(rows) else {}
    members, exs, dups = {}, {}, 0
    for i, r in enumerate(rows):
        if i == 0 or i == ex_i:
            continue
        sec, cm = ("m", mm) if i < ex_i else ("x", xm)
        tag = clean_tag(cell(r, cm, "tag"))
        if not tag:
            continue
        target = members if sec == "m" else exs
        if tag in target:
            dups += 1
        target[tag] = (r, cm)
    return {"members": members, "exs": exs, "dups": dups}


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build(src: Path, tz_name: str = "America/Sao_Paulo") -> dict:
    tz = ZoneInfo(tz_name)
    files = [(snapshot_time(p, tz), p) for p in src.rglob("*.xlsx") if not p.name.startswith("~$")]
    files = sorted((t, p) for t, p in files if t)
    if not files:
        raise SystemExit(f"Nenhuma planilha 'Clube ... (DD-MM-AAAA_HHh-MMm).xlsx' em {src}")

    players: dict[str, dict] = {}
    snaps, dups, skipped = [], 0, 0

    def pl(tag):
        return players.setdefault(tag, {
            "tag": tag, "names": [], "_seen": [], "discord": None, "notes": [], "reason": None,
            "joinedAt": None, "sixMonthsAt": None, "sixMonthsDone": False, "leftAt": None, "leftApprox": False,
            "leftRaw": None, "exitType": None, "exitCount": 0, "permaban": False,
            "trophiesK": [], "roles": [], "pig": [], "presence": [], "_exit_snap": -1, "_last_snap": -1,
        })

    for idx, (t, path) in enumerate(files):
        try:
            snap = read_snapshot(path)
        except Exception as e:  # arquivo corrompido: segue com os demais
            skipped += 1
            print(f"aviso: nao consegui ler {path.name}: {e}", file=sys.stderr)
            continue
        dups += snap["dups"]
        ms = int(t.timestamp() * 1000)
        today = t.astimezone(tz).date()
        n_idx = len(snaps)
        snaps.append({"ts": iso(t), "members": len(snap["members"]), "exMembers": len(snap["exs"])})

        for tag, (r, cm) in snap["members"].items():
            p = pl(tag)
            p["_last_snap"] = n_idx
            p["presence"].append(n_idx)
            name = text(cell(r, cm, "name"))
            if name and name not in p["_seen"]:
                p["_seen"].append(name)
            k = parse_trophies_k(cell(r, cm, "trophies"))
            if k is not None:
                p["trophiesK"].append([ms, k])
            role = role_of(cell(r, cm, "role"))
            if role and (not p["roles"] or p["roles"][-1][1] != role):
                p["roles"].append([ms, role])
            pig = cell(r, cm, "pig")
            if isinstance(pig, (int, float)) and not isinstance(pig, bool) and (not p["pig"] or p["pig"][-1][1] != int(pig)):
                p["pig"].append([ms, int(pig)])
            d = text(cell(r, cm, "discord"))
            if d:
                p["discord"] = d
            note = text(cell(r, cm, "notes"))
            if note and note not in p["notes"]:
                p["notes"].append(note)
            jraw = cell(r, cm, "joined")
            j, _ = parse_date(jraw)
            if j and j <= today:
                p["joinedAt"] = j.isoformat()
            if "⭐" in str(jraw or ""):
                p["sixMonthsDone"] = True
            sraw = cell(r, cm, "six")
            s, _ = parse_date(sraw)
            if s:
                p["sixMonthsAt"] = s.isoformat()
            if "⭐" in str(sraw or ""):
                p["sixMonthsDone"] = True

        for tag, (r, cm) in snap["exs"].items():
            p = pl(tag)
            name = text(cell(r, cm, "name"))
            if name and name not in p["_seen"]:
                p["_seen"].append(name)
            kind, count = exit_of(cell(r, cm, "exit"))
            dates = parse_exit_dates(cell(r, cm, "exit_date"))
            p["_exit_snap"] = n_idx
            p["exitType"], p["exitCount"] = kind, max(count, p["exitCount"] if p["exitType"] == kind else 0)
            left, joined = dates["left"], dates["joined"]
            p["leftRaw"] = dates["raw"]
            if left and left > today + timedelta(days=1):  # data no futuro = erro de digitacao
                left = None
                p["leftSuspect"] = True
            else:
                p.pop("leftSuspect", None)
            if joined and (joined > today or (left and joined > left)):
                joined = None
            p["leftAt"], p["leftApprox"] = (left.isoformat() if left else None), dates["approx"]
            if joined and not p["joinedAt"]:
                p["joinedAt"] = joined.isoformat()
            p["permaban"] = norm(cell(r, cm, "permaban")).startswith("sim")
            reason = text(cell(r, cm, "reason"))
            if reason:
                p["reason"] = reason
            d = text(cell(r, cm, "discord"))
            if d:
                p["discord"] = d
            pig = cell(r, cm, "pig")
            if isinstance(pig, (int, float)) and not isinstance(pig, bool) and (not p["pig"] or p["pig"][-1][1] != int(pig)):
                p["pig"].append([ms, int(pig)])

    last = len(snaps) - 1
    out = []
    for p in players.values():
        in_latest = p["_last_snap"] == last
        later_exit = p["_exit_snap"] > p["_last_snap"]
        if in_latest:
            status = "member"  # na lista de membros da ultima planilha (mesmo que ja tenha saido antes)
        elif later_exit or (p["_last_snap"] < 0 and p["_exit_snap"] >= 0):
            status = {"left": "left", "expelled": "expelled", "banned": "banned"}.get(p["exitType"], "unknown")
        else:
            status = "left"  # estava como membro e sumiu das listas
        # nomes: citados em renomeacoes (antigos) primeiro, depois os vistos
        names = []
        for src_text in [*p["notes"], p["reason"] or ""]:
            for n in renames(src_text):
                if n not in names:
                    names.append(n)
        for n in p["_seen"]:
            if n in names:
                names.remove(n)
            names.append(n)
        p["names"] = names
        p["name"] = p["_seen"][-1] if p["_seen"] else (names[-1] if names else p["tag"])
        p["status"] = status
        if status == "member":
            if p["exitType"]:  # voltou ao clube: guarda a saida anterior em separado
                p["pastExit"] = {k: p.get(k) for k in ("exitType", "exitCount", "leftAt", "leftApprox", "permaban", "reason")}
            for k in ("exitType", "exitCount", "leftAt", "leftApprox", "leftRaw", "permaban", "reason", "leftSuspect"):
                p.pop(k, None)
            p["role"] = p["roles"][-1][1] if p["roles"] else None
        else:
            p["role"] = p["roles"][-1][1] if p["roles"] else None
        p["firstSeen"] = snaps[p["presence"][0]]["ts"] if p["presence"] else None
        p["lastSeen"] = snaps[p["presence"][-1]]["ts"] if p["presence"] else None
        p["snapshots"] = len(p["presence"])
        for k in ("_seen", "_exit_snap", "_last_snap", "presence"):
            p.pop(k, None)
        out.append(p)

    out.sort(key=lambda p: (p["status"] != "member", -(p["trophiesK"][-1][1] if p["trophiesK"] else 0), p["name"]))
    return {
        "v": SCHEMA,
        "source": "planilhas manuais",
        "generatedAt": iso(datetime.now(timezone.utc)),
        "snapshots": snaps,
        "players": out,
        "stats": {"files": len(files), "skipped": skipped, "duplicateRows": dups},
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, help="pasta com as planilhas .xlsx (busca em subpastas)")
    ap.add_argument("--data-dir", default="data", help="pasta de dados (o resultado vai em history/history.json)")
    ap.add_argument("--tz", default="America/Sao_Paulo", help="fuso das horas nos nomes dos arquivos")
    args = ap.parse_args(argv)
    hist = build(Path(args.src), args.tz)
    dest = Path(args.data_dir) / "history"
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "history.json").write_text(json.dumps(hist, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    by = {}
    for p in hist["players"]:
        by[p["status"]] = by.get(p["status"], 0) + 1
    pts = sum(len(p["trophiesK"]) for p in hist["players"])
    print(f"ok: {len(hist['snapshots'])} planilhas, {len(hist['players'])} jogadores {by}, {pts} pontos de troféus, "
          f"{hist['stats']['duplicateRows']} linhas repetidas, {hist['stats']['skipped']} ilegíveis")
    return 0


if __name__ == "__main__":
    sys.exit(main())
