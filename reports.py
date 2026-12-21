#!/usr/bin/env python3
"""Gera planilha (XLSX + CSV) e relatorios (Markdown) a partir dos dados coletados.

Le (na pasta de dados):
  state.json            foto atual do clube
  events/*.jsonl        eventos registrados pelo collector.py

Escreve (na mesma pasta):
  exports/membros.xlsx  abas: Membros, Ex-membros, Eventos
  exports/ex-membros.csv / .json   historico de quem saiu (com dados de perfil)
  exports/membros.csv   tabela de membros atuais
  reports/daily/AAAA-MM-DD.md       relatorio das ultimas 24 h
  reports/weekly/AAAA-Www.md        relatorio dos ultimos 7 dias (segundas, ou --weekly)

Variaveis de ambiente (opcionais):
  BS_DATA_DIR    pasta de dados (padrao: ./data)
  REPORT_TZ      fuso horario dos relatorios (padrao: America/Sao_Paulo)
  INACTIVE_DAYS  dias sem mudanca de troféus para marcar inativo (padrao: 3)

Observacao: "atividade" aqui significa mudanca de troféus. Modos de jogo que nao
alteram troféus (ranqueada, amistosos) nao contam.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from datetime import datetime, timedelta, timezone, tzinfo
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover
    ZoneInfo = None  # type: ignore

ROLE_PT = {"member": "Membro", "senior": "Sênior", "vicePresident": "Vice-presidente", "president": "Presidente"}
EVENT_PT = {
    "baseline": "Início da coleta",
    "member_joined": "Entrou",
    "member_left": "Saiu",
    "role_changed": "Mudou de cargo",
    "name_changed": "Mudou de nome",
    "trophies_changed": "Troféus",
    "club_changed": "Clube alterado",
}
MAX_EVENT_ROWS = 5000


# --------------------------------------------------------------------------
# Utilidades
# --------------------------------------------------------------------------

def parse_ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def get_tz(name: str) -> tzinfo:
    if ZoneInfo is not None:
        try:
            return ZoneInfo(name)
        except Exception:
            pass
    return timezone(timedelta(hours=-3)) if "Sao_Paulo" in name else timezone.utc


def fmt_local(dt: datetime, tz: tzinfo) -> str:
    return dt.astimezone(tz).strftime("%Y-%m-%d %H:%M")


def role_pt(r: str | None) -> str:
    return ROLE_PT.get(r or "", r or "")


def md_escape(s) -> str:
    return str(s if s is not None else "").replace("|", "\\|")


def load_events(data_dir: Path) -> list[dict]:
    events: list[dict] = []
    for p in sorted((data_dir / "events").glob("*.jsonl")):
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                events.append(json.loads(line))
            except ValueError:
                continue  # linha corrompida: ignora
    events.sort(key=lambda e: e["ts"])
    return events


def load_profiles(data_dir: Path) -> dict[str, dict]:
    """tag -> perfil salvo pelo coletor (profiles/*.json). Arquivos ruins sao ignorados."""
    out: dict[str, dict] = {}
    for p in sorted((data_dir / "profiles").glob("*.json")):
        try:
            prof = json.loads(p.read_text(encoding="utf-8"))
        except ValueError:
            continue
        if isinstance(prof, dict) and isinstance(prof.get("snapshots"), list):
            out["#" + p.stem] = prof
    return out


def detect_resets(events: list[dict], n_members: int, ratio: float = 0.5) -> set[str]:
    """Reset de temporada: na mesma consulta, a maioria dos membros PERDE troféus."""
    neg: dict[str, int] = {}
    for ev in events:
        if ev["type"] == "trophies_changed" and ev["delta"] < 0:
            neg[ev["ts"]] = neg.get(ev["ts"], 0) + 1
    limit = max(5, math.ceil(ratio * n_members))
    return {ts for ts, n in neg.items() if n >= limit}


# --------------------------------------------------------------------------
# Metricas
# --------------------------------------------------------------------------

def compute(state: dict, events: list[dict], now: datetime, inactive_days: int = 3) -> dict:
    members = state["members"]
    resets = detect_resets(events, len(members))
    first_ts = parse_ts(events[0]["ts"]) if events else None
    coverage_days = (now - first_ts).total_seconds() / 86400 if first_ts else 0.0

    gains = {tag: {1: 0, 7: 0, 30: 0} for tag in members}
    last_activity: dict[str, datetime] = {}
    joined_at: dict[str, datetime] = {}
    role_changes: dict[str, int] = {}
    left_events: dict[str, dict] = {}

    for ev in events:
        dt = parse_ts(ev["ts"])
        if dt > now:
            continue
        t, tag = ev["type"], ev.get("tag")
        if t == "trophies_changed" and ev["ts"] not in resets:
            last_activity[tag] = dt
            if tag in gains:
                for w in (1, 7, 30):
                    if now - dt <= timedelta(days=w):
                        gains[tag][w] += ev["delta"]
        elif t == "member_joined":
            joined_at[tag] = dt
            left_events.pop(tag, None)
        elif t == "member_left":
            left_events[tag] = {**ev, "_dt": dt}
        elif t == "role_changed":
            role_changes[tag] = role_changes.get(tag, 0) + 1

    rows = []
    for tag, m in members.items():
        la = last_activity.get(tag)
        if la is not None:
            days_idle = (now - la).total_seconds() / 86400
        elif first_ts is not None and coverage_days >= inactive_days:
            days_idle = coverage_days  # sem nenhuma atividade desde o inicio da coleta
        else:
            days_idle = None
        if days_idle is None:
            status = "Sem dados suficientes"
        elif days_idle >= inactive_days:
            status = f"Inativo (≥{inactive_days} d)"
        else:
            status = "Ativo"
        rows.append({
            "tag": tag, "name": m["name"], "role": m["role"], "trophies": m["trophies"],
            "gain_24h": gains[tag][1], "gain_7d": gains[tag][7], "gain_30d": gains[tag][30],
            "last_activity": la, "days_idle": days_idle, "status": status,
            "joined_at": joined_at.get(tag), "role_changes": role_changes.get(tag, 0),
        })
    rows.sort(key=lambda r: -(r["trophies"] or 0))

    left_rows = sorted(
        ({"tag": t, "name": e["name"], "role": e["role"], "trophies": e["trophies"], "left_at": e["_dt"]}
         for t, e in left_events.items() if t not in members),
        key=lambda r: r["left_at"], reverse=True,
    )
    return {"rows": rows, "left": left_rows, "resets": resets, "first_ts": first_ts,
            "coverage_days": coverage_days, "inactive_days": inactive_days}


def period_summary(events: list[dict], now: datetime, start: datetime, resets: set[str]) -> dict:
    out = {"joined": [], "left": [], "roles": [], "gains": {}, "net": 0, "resets": []}
    for ev in events:
        dt = parse_ts(ev["ts"])
        if dt <= start or dt > now:
            continue
        t = ev["type"]
        if t == "member_joined":
            out["joined"].append((dt, ev))
        elif t == "member_left":
            out["left"].append((dt, ev))
        elif t == "role_changed":
            out["roles"].append((dt, ev))
        elif t == "trophies_changed":
            if ev["ts"] in resets:
                if dt not in out["resets"]:
                    out["resets"].append(dt)
                continue
            g = out["gains"].setdefault(ev["tag"], {"name": ev["name"], "delta": 0})
            g["delta"] += ev["delta"]
            out["net"] += ev["delta"]
    return out


# --------------------------------------------------------------------------
# Relatorios (Markdown)
# --------------------------------------------------------------------------

def table(headers: list[str], rows: list[list]) -> str:
    lines = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    for r in rows:
        lines.append("| " + " | ".join(md_escape(c) for c in r) + " |")
    return "\n".join(lines)


def build_report(kind: str, state: dict, events: list[dict], now: datetime, tz: tzinfo,
                 tz_name: str, inactive_days: int) -> str:
    days = 1 if kind == "daily" else 7
    start = now - timedelta(days=days)
    metrics = compute(state, events, now, inactive_days)
    summ = period_summary(events, now, start, metrics["resets"])
    first_ts = metrics["first_ts"]

    local_now = now.astimezone(tz)
    if kind == "daily":
        title = f"# Relatório diário — {local_now:%Y-%m-%d}"
    else:
        title = f"# Relatório semanal — {start.astimezone(tz):%Y-%m-%d} a {local_now:%Y-%m-%d}"

    L = [title, "",
         f"Período: {fmt_local(start, tz)} → {fmt_local(now, tz)} ({tz_name})", ""]
    if first_ts is None or first_ts > start:
        inicio = fmt_local(first_ts, tz) if first_ts else "—"
        L += [f"> Atenção: a coleta começou em {inicio}, depois do início deste período. Os números são parciais.", ""]

    L += ["## Resumo", "",
          f"- Membros atuais: {len(state['members'])}",
          f"- Troféus do clube: {state['club'].get('trophies')}",
          f"- Entradas: {len(summ['joined'])} · Saídas: {len(summ['left'])}",
          f"- Variação líquida de troféus (soma dos membros): {summ['net']:+d}", ""]

    if summ["resets"]:
        quando = ", ".join(fmt_local(d, tz) for d in summ["resets"])
        L += [f"> Reset de temporada detectado ({quando}). As quedas desse momento foram ignoradas nos ganhos e perdas.", ""]

    L += ["## Entradas e saídas", ""]
    if summ["joined"] or summ["left"]:
        rows = [[fmt_local(dt, tz), "Entrou", e["name"], e["tag"], role_pt(e["role"]), e["trophies"]] for dt, e in summ["joined"]]
        rows += [[fmt_local(dt, tz), "Saiu", e["name"], e["tag"], role_pt(e["role"]), e["trophies"]] for dt, e in summ["left"]]
        rows.sort(key=lambda r: r[0])
        L += [table(["Quando", "Evento", "Jogador", "Tag", "Cargo", "Troféus"], rows)]
    else:
        L += ["Nenhuma entrada ou saída no período."]
    L += [""]

    L += ["## Mudanças de cargo", ""]
    if summ["roles"]:
        L += [table(["Quando", "Jogador", "Tag", "De", "Para"],
                    [[fmt_local(dt, tz), e["name"], e["tag"], role_pt(e["old"]), role_pt(e["new"])] for dt, e in summ["roles"]])]
    else:
        L += ["Nenhuma mudança de cargo no período."]
    L += [""]

    ganhos = sorted((g for g in summ["gains"].items() if g[1]["delta"] > 0), key=lambda kv: -kv[1]["delta"])[:5]
    perdas = sorted((g for g in summ["gains"].items() if g[1]["delta"] < 0), key=lambda kv: kv[1]["delta"])[:5]
    L += ["## Maiores ganhos de troféus", ""]
    L += [table(["Jogador", "Tag", "Variação"], [[g["name"], tag, f"{g['delta']:+d}"] for tag, g in ganhos])] if ganhos else ["Sem ganhos no período."]
    L += ["", "## Maiores perdas de troféus", ""]
    L += [table(["Jogador", "Tag", "Variação"], [[g["name"], tag, f"{g['delta']:+d}"] for tag, g in perdas])] if perdas else ["Sem perdas no período."]
    L += [""]

    L += [f"## Inativos (sem mudança de troféus há {inactive_days} dias ou mais)", ""]
    if metrics["coverage_days"] < inactive_days:
        L += [f"Ainda sem dados suficientes: a coleta tem {metrics['coverage_days']:.1f} dia(s)."]
    else:
        inativos = sorted((r for r in metrics["rows"] if r["status"].startswith("Inativo")),
                          key=lambda r: -(r["days_idle"] or 0))
        if inativos:
            L += [table(["Jogador", "Tag", "Cargo", "Dias parado", "Troféus"],
                        [[r["name"], r["tag"], role_pt(r["role"]), f"{r['days_idle']:.1f}", r["trophies"]] for r in inativos])]
        else:
            L += ["Nenhum membro inativo."]
    L += ["", "---",
          "Atividade = mudança de troféus. Modos que não alteram troféus não são contados.", ""]
    return "\n".join(L)


# --------------------------------------------------------------------------
# Planilha
# --------------------------------------------------------------------------

def event_player(ev: dict) -> str:
    if ev["type"] == "name_changed":
        return ev.get("new") or ""
    return ev.get("name") or ""


def event_detail(ev: dict) -> str:
    t = ev["type"]
    if t == "baseline":
        return f"{ev['members']} membros no início"
    if t in ("member_joined", "member_left"):
        return f"{role_pt(ev.get('role'))}, {ev.get('trophies')} troféus"
    if t == "role_changed":
        return f"{role_pt(ev['old'])} → {role_pt(ev['new'])}"
    if t == "name_changed":
        return f"{ev['old']} → {ev['new']}"
    if t == "trophies_changed":
        return f"{ev['old']} → {ev['new']} ({ev['delta']:+d})"
    if t == "club_changed":
        return f"{ev['field']}: {ev['old']} → {ev['new']}"
    return ""


MEMBER_HEADERS = ["Tag", "Nome", "Cargo", "Troféus", "Ganho 24h", "Ganho 7d", "Ganho 30d",
                  "Última mudança de troféus", "Dias sem mudança", "Status", "Entrada registrada", "Mudanças de cargo"]


def member_table(metrics: dict, tz: tzinfo) -> list[list]:
    out = []
    for r in metrics["rows"]:
        out.append([
            r["tag"], r["name"], role_pt(r["role"]), r["trophies"], r["gain_24h"], r["gain_7d"], r["gain_30d"],
            fmt_local(r["last_activity"], tz) if r["last_activity"] else "",
            round(r["days_idle"], 1) if r["days_idle"] is not None else "",
            r["status"],
            fmt_local(r["joined_at"], tz) if r["joined_at"] else "",
            r["role_changes"],
        ])
    return out


# --------------------------------------------------------------------------
# Ex-membros
# --------------------------------------------------------------------------

ROLE_RANK = {"member": 0, "senior": 1, "vicePresident": 2, "president": 3}
EX_HEADERS = [
    "Tag", "Nome (último)", "Outros nomes", "Último cargo", "Cargo mais alto", "Entrou em",
    "Já estava antes da coleta", "Saiu em", "Dias no clube", "Passagens pelo clube",
    "Última mudança de troféus", "Troféus ao sair", "Pico no clube", "Ganho no clube",
    "Recorde (perfil)", "Nível (perfil)", "Vitórias 3v3 (perfil)", "Vitórias solo (perfil)",
    "Vitórias dupla (perfil)", "Brawlers (perfil)", "Brawler principal (perfil)", "Clube atual (perfil)",
    "Perfil atualizado em",
]


def iso_z(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if dt else None


def latest_profile(profs: dict, tag: str) -> dict | None:
    snaps = [s for s in (profs.get(tag) or {}).get("snapshots", []) if isinstance(s, dict) and "error" not in s]
    return snaps[-1] if snaps else None


def build_ex_members(state: dict, events: list[dict], profs: dict, now: datetime) -> list[dict]:
    """Uma linha por jogador que saiu do clube (e nao voltou), mais recentes primeiro."""
    current = set(state["members"])
    resets = detect_resets(events, len(current))
    first_ts = parse_ts(events[0]["ts"]) if events else None
    by_tag: dict[str, list[dict]] = {}
    for ev in events:
        if ev.get("tag"):
            by_tag.setdefault(ev["tag"], []).append(ev)

    out = []
    for tag, evs in by_tag.items():
        if tag in current or not any(e["type"] == "member_left" for e in evs):
            continue
        in_club, start = False, None
        intervals: list[tuple[datetime, datetime, bool]] = []
        joins = 0
        first_join = left_at = last_act = None
        names: list[str] = []
        roles: list[str] = []
        cur_name = last_role = trophies_exit = None
        peak = None
        gain = 0

        def see_name(n):
            nonlocal cur_name
            if n:
                cur_name = n
                if n not in names:
                    names.append(n)

        def see_trophies(v):
            nonlocal peak
            if isinstance(v, (int, float)) and (peak is None or v > peak):
                peak = v

        for ev in evs:
            dt, t = parse_ts(ev["ts"]), ev["type"]
            if t == "member_joined":
                in_club, start, joins = True, dt, joins + 1
                first_join = first_join or dt
                see_name(ev.get("name"))
                roles.append(ev.get("role"))
                see_trophies(ev.get("trophies"))
            elif t == "member_left":
                if in_club:
                    intervals.append((start, dt, False))
                elif not intervals and joins == 0 and first_ts:
                    intervals.append((first_ts, dt, True))  # ja estava no clube quando a coleta comecou
                in_club, left_at = False, dt
                see_name(ev.get("name"))
                last_role, trophies_exit = ev.get("role"), ev.get("trophies")
                roles.append(last_role)
                see_trophies(trophies_exit)
            elif t == "trophies_changed":
                see_name(ev.get("name"))
                see_trophies(ev.get("old"))
                see_trophies(ev.get("new"))
                if ev["ts"] not in resets:
                    gain += ev.get("delta") or 0
                    last_act = dt
            elif t == "role_changed":
                see_name(ev.get("name"))
                roles += [ev.get("old"), ev.get("new")]
            elif t == "name_changed":
                see_name(ev.get("old"))
                see_name(ev.get("new"))

        days = sum((e - s).total_seconds() for s, e, _ in intervals) / 86400
        partial = any(p for _, _, p in intervals)
        known_roles = [r for r in roles if r in ROLE_RANK]
        prof = latest_profile(profs, tag)
        out.append({
            "tag": tag,
            "name": cur_name,
            "names": names,
            "last_role": last_role,
            "highest_role": max(known_roles, key=ROLE_RANK.get) if known_roles else last_role,
            "first_joined_at": iso_z(first_join),
            "was_member_before_collection": partial or (joins == 0),
            "left_at": iso_z(left_at),
            "days_in_club": round(days, 1),
            "times_joined": joins + (1 if (partial or joins == 0) else 0),
            "last_activity": iso_z(last_act),
            "trophies_at_exit": trophies_exit,
            "peak_in_club": peak,
            "gain_in_club": gain,
            "profile": prof,
        })
    out.sort(key=lambda r: r["left_at"] or "", reverse=True)
    return out


def ex_member_rows(ex: list[dict], tz: tzinfo) -> list[list]:
    def local(iso):
        return fmt_local(parse_ts(iso), tz) if iso else ""

    rows = []
    for r in ex:
        p = r["profile"] or {}
        club = p.get("club")
        if not r["profile"]:
            club_txt = ""
        elif club:
            club_txt = f"{club.get('name')} ({club.get('tag')})"
        else:
            club_txt = "Sem clube"
        top = p.get("topBrawler") or {}
        rows.append([
            r["tag"], r["name"], " / ".join(n for n in r["names"] if n != r["name"]),
            role_pt(r["last_role"]), role_pt(r["highest_role"]), local(r["first_joined_at"]),
            "Sim" if r["was_member_before_collection"] else "Não", local(r["left_at"]),
            r["days_in_club"], r["times_joined"], local(r["last_activity"]), r["trophies_at_exit"],
            r["peak_in_club"], r["gain_in_club"], p.get("highestTrophies"), p.get("expLevel"),
            p.get("victories3v3"), p.get("soloVictories"), p.get("duoVictories"), p.get("brawlers"),
            f"{top.get('name')} ({top.get('trophies')})" if top.get("name") else "", club_txt,
            local(p.get("ts")),
        ])
    return rows


def write_exports(data_dir: Path, state: dict, events: list[dict], metrics: dict, tz: tzinfo,
                  ex_members: list[dict] | None = None) -> None:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    out_dir = data_dir / "exports"
    out_dir.mkdir(parents=True, exist_ok=True)
    rows = member_table(metrics, tz)

    with (out_dir / "membros.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(MEMBER_HEADERS)
        w.writerows(rows)

    wb = Workbook()
    ws = wb.active
    ws.title = "Membros"
    ws.append(MEMBER_HEADERS)
    for r in rows:
        ws.append(r)

    ex_members = ex_members or []
    ex_rows = ex_member_rows(ex_members, tz)
    with (out_dir / "ex-membros.csv").open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(EX_HEADERS)
        w.writerows(ex_rows)
    (out_dir / "ex-membros.json").write_text(json.dumps(ex_members, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    ws2 = wb.create_sheet("Ex-membros")
    ws2.append(EX_HEADERS)
    for r in ex_rows:
        ws2.append(r)

    ws3 = wb.create_sheet("Eventos")
    ws3.append(["Data/hora", "Tipo", "Jogador", "Tag", "Detalhe"])
    for ev in reversed(events[-MAX_EVENT_ROWS:]):
        ws3.append([fmt_local(parse_ts(ev["ts"]), tz), EVENT_PT.get(ev["type"], ev["type"]),
                    event_player(ev), ev.get("tag", ""), event_detail(ev)])

    head_fill = PatternFill("solid", fgColor="DDE6F3")
    for sheet in (ws, ws2, ws3):
        for c in sheet[1]:
            c.font = Font(bold=True)
            c.fill = head_fill
            c.alignment = Alignment(wrap_text=True, vertical="center")
        sheet.freeze_panes = "A2"
        if sheet.max_row >= 1:
            sheet.auto_filter.ref = sheet.dimensions
        for i, col in enumerate(sheet.columns, start=1):
            width = max((len(str(c.value)) for c in col if c.value is not None), default=8)
            sheet.column_dimensions[get_column_letter(i)].width = min(max(width + 2, 10), 40)
    wb.save(out_dir / "membros.xlsx")


# --------------------------------------------------------------------------
# Principal
# --------------------------------------------------------------------------

def log(msg: str) -> None:
    print(msg, flush=True)  # nunca imprimir nomes: o log do Actions e publico


def run(data_dir: Path, now: datetime, tz_name: str, inactive_days: int, weekly: bool | None,
        live: bool = False) -> int:
    state_path = data_dir / "state.json"
    if not state_path.exists():
        log("state.json nao encontrado: rode o coletor primeiro.")
        return 2
    state = json.loads(state_path.read_text(encoding="utf-8"))
    events = load_events(data_dir)
    tz = get_tz(tz_name)

    metrics = compute(state, events, now, inactive_days)
    ex_members = build_ex_members(state, events, load_profiles(data_dir), now)
    write_exports(data_dir, state, events, metrics, tz, ex_members)

    if live:
        # Modo "ao vivo": so atualiza planilha/CSVs (ganhos, inatividade, ex-membros).
        # Os relatorios diarios/semanais continuam sendo gerados uma vez por dia.
        log(f"ok (ao vivo): {len(state['members'])} membros, {len(ex_members)} ex-membros, {len(events)} eventos; gerado: planilha")
        return 0

    daily = build_report("daily", state, events, now, tz, tz_name, inactive_days)
    p = data_dir / "reports" / "daily" / f"{now.astimezone(tz):%Y-%m-%d}.md"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(daily, encoding="utf-8")
    made = ["planilha", "relatorio diario"]

    if weekly is None:
        weekly = now.astimezone(tz).weekday() == 0  # segunda-feira
    if weekly:
        iso = now.astimezone(tz).isocalendar()
        wk = build_report("weekly", state, events, now, tz, tz_name, inactive_days)
        p = data_dir / "reports" / "weekly" / f"{iso[0]}-W{iso[1]:02d}.md"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(wk, encoding="utf-8")
        made.append("relatorio semanal")

    log(f"ok: {len(state['members'])} membros, {len(ex_members)} ex-membros, {len(events)} eventos; gerado: {', '.join(made)}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Gera planilha e relatorios do clube")
    p.add_argument("--data-dir", default=os.environ.get("BS_DATA_DIR") or "data")
    p.add_argument("--weekly", action=argparse.BooleanOptionalAction, default=None,
                   help="forca (ou impede) o relatorio semanal; padrao: so nas segundas")
    p.add_argument("--now", help="data/hora UTC ISO (para testes)")
    p.add_argument("--live", action="store_true",
                   help="so atualiza planilha e CSVs (sem relatorios); usado na publicacao do painel")
    args = p.parse_args(argv)

    now = parse_ts(args.now) if args.now else datetime.now(timezone.utc)
    tz_name = os.environ.get("REPORT_TZ") or "America/Sao_Paulo"
    try:
        inactive = int(os.environ.get("INACTIVE_DAYS") or 3)
    except ValueError:
        inactive = 3
    return run(Path(args.data_dir), now, tz_name, inactive, args.weekly, args.live)


if __name__ == "__main__":
    sys.exit(main())
