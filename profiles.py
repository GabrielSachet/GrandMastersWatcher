#!/usr/bin/env python3
"""Perfis dos jogadores: guarda 'fotos' do perfil de membros e ex-membros.

Para cada jogador (atual ou que ja saiu do clube) mantem data/profiles/<TAG>.json
com uma lista de fotos: recorde de troféus, nivel, vitorias, quantidade de brawlers,
brawler principal e o clube em que o jogador esta (para saber para onde um ex-membro foi).

Quando consulta (a cada rodada do coletor, no final):
  1. ex-membros que ainda nao tem foto DEPOIS de sair   -> 'after_leaving'
  2. membros atuais sem nenhuma foto                    -> 'first'
  3. qualquer jogador com foto mais antiga que 7 dias   -> 'refresh'
No maximo 40 consultas por rodada. Erros nunca derrubam o coletor.

Nao imprime nomes (o log do Actions e publico).
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

import collector as c

MAX_SNAPSHOTS = 40
REFRESH_DAYS = 7
MAX_CALLS = 40
PAUSE_SECONDS = 0.3
MAX_CONSECUTIVE_ERRORS = 5
TAG_RE = re.compile(r"^#[0-9A-Z]{1,20}$")


# --------------------------------------------------------------------------
# API
# --------------------------------------------------------------------------

def fetch_player(base: str, token: str, tag: str, timeout: int = 20) -> dict:
    url = f"{base.rstrip('/')}/players/{urllib.parse.quote(tag, safe='')}"
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token}", "Accept": "application/json", "User-Agent": "brawl-club-tracker/1.0",
    })
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(body)
        except ValueError:
            j = {}
        raise c.ApiError(e.code, str(j.get("reason", "")), str(j.get("message", body[:200])),
                         e.headers.get("Retry-After") if e.headers else None) from None


def snapshot_from_player(raw: dict, reason: str, ts: str) -> dict:
    brawlers = [b for b in (raw.get("brawlers") or []) if isinstance(b, dict)]
    top = max(brawlers, key=lambda b: b.get("trophies") or 0, default=None)
    club = raw.get("club") or None
    return {
        "ts": ts,
        "reason": reason,
        "name": raw.get("name"),
        "trophies": raw.get("trophies"),
        "highestTrophies": raw.get("highestTrophies"),
        "expLevel": raw.get("expLevel"),
        "victories3v3": raw.get("3vs3Victories"),
        "soloVictories": raw.get("soloVictories"),
        "duoVictories": raw.get("duoVictories"),
        "brawlers": len(brawlers) if brawlers else None,
        "topBrawler": {"name": top.get("name"), "trophies": top.get("trophies")} if top else None,
        "club": {"tag": club.get("tag"), "name": club.get("name")} if isinstance(club, dict) and club.get("tag") else None,
    }


# --------------------------------------------------------------------------
# Armazenamento
# --------------------------------------------------------------------------

def profile_path(data_dir: Path, tag: str) -> Path | None:
    if not TAG_RE.match(tag or ""):
        return None  # nunca monta caminho a partir de texto estranho
    return data_dir / "profiles" / f"{tag[1:]}.json"


def load_profile(data_dir: Path, tag: str) -> dict | None:
    p = profile_path(data_dir, tag)
    if p is None or not p.exists():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except ValueError:
        return None
    return data if isinstance(data, dict) and isinstance(data.get("snapshots"), list) else None


def add_snapshot(data_dir: Path, tag: str, snap: dict) -> None:
    p = profile_path(data_dir, tag)
    if p is None:
        return
    prof = load_profile(data_dir, tag) or {"tag": tag, "snapshots": []}
    prof["snapshots"].append(snap)
    if len(prof["snapshots"]) > MAX_SNAPSHOTS:
        prof["snapshots"] = prof["snapshots"][:1] + prof["snapshots"][-(MAX_SNAPSHOTS - 1):]
    c.atomic_write(p, json.dumps(prof, ensure_ascii=False, indent=1, sort_keys=True) + "\n")


def load_all_profiles(data_dir: Path) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for p in sorted((data_dir / "profiles").glob("*.json")):
        tag = "#" + p.stem
        prof = load_profile(data_dir, tag)
        if prof:
            out[tag] = prof
    return out


def ex_members(data_dir: Path) -> dict[str, str]:
    """tag -> data/hora (UTC) da ultima saida, para quem saiu e nao voltou."""
    status: dict[str, tuple[str, str]] = {}
    for p in sorted((data_dir / "events").glob("*.jsonl")):
        for line in p.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if ev.get("type") in ("member_joined", "member_left") and ev.get("tag") and ev.get("ts"):
                status[ev["tag"]] = (ev["type"], ev["ts"])
    return {t: ts for t, (typ, ts) in status.items() if typ == "member_left"}


# --------------------------------------------------------------------------
# Sincronizacao
# --------------------------------------------------------------------------

def _age_days(ts: str, now: str) -> float:
    a = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    b = datetime.fromisoformat(now.replace("Z", "+00:00"))
    return (b - a).total_seconds() / 86400


def plan(data_dir: Path, now: str, refresh_days: float = REFRESH_DAYS) -> list[tuple[str, str]]:
    state = c.load_state(data_dir / "state.json")
    if not state:
        return []
    current = sorted(state.get("members", {}))
    ex = ex_members(data_dir)
    ex = {t: ts for t, ts in ex.items() if t not in state.get("members", {})}

    after_leaving, first, stale = [], [], []
    for tag, left_ts in sorted(ex.items()):
        prof = load_profile(data_dir, tag)
        if not prof or not prof["snapshots"] or prof["snapshots"][-1]["ts"] < left_ts:
            after_leaving.append((tag, "after_leaving"))
    for tag in current:
        if load_profile(data_dir, tag) is None:
            first.append((tag, "first"))
    planned = {t for t, _ in after_leaving + first}
    for tag in current + sorted(ex):
        if tag in planned:
            continue
        prof = load_profile(data_dir, tag)
        if prof and prof["snapshots"]:
            age = _age_days(prof["snapshots"][-1]["ts"], now)
            if age >= refresh_days:
                stale.append((age, tag))
    stale.sort(reverse=True)
    return after_leaving + first + [(t, "refresh") for _, t in stale]


def sync_profiles(base: str, token: str, data_dir: Path, fetch=fetch_player, now_fn=c.now_iso,
                  sleep=time.sleep, max_calls: int = MAX_CALLS, refresh_days: float = REFRESH_DAYS,
                  log=c.log) -> dict:
    counts = {"planned": 0, "saved": 0, "not_found": 0, "errors": 0, "aborted": ""}
    todo = plan(data_dir, now_fn(), refresh_days)[:max_calls]
    counts["planned"] = len(todo)
    consecutive = 0
    for i, (tag, reason) in enumerate(todo):
        if i:
            sleep(PAUSE_SECONDS)
        try:
            raw = fetch(base, token, tag)
            add_snapshot(data_dir, tag, snapshot_from_player(raw, reason, now_fn()))
            counts["saved"] += 1
            consecutive = 0
        except c.ApiError as e:
            if e.status == 404:
                add_snapshot(data_dir, tag, {"ts": now_fn(), "reason": reason, "error": "not_found"})
                counts["not_found"] += 1
                consecutive = 0
            elif e.status in (401, 403):
                counts["aborted"] = "chave/IP recusados"
                break
            elif e.status == 429:
                counts["aborted"] = "limite de requisições"
                break
            else:
                counts["errors"] += 1
                consecutive += 1
        except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError, OSError):
            counts["errors"] += 1
            consecutive += 1
        if consecutive >= MAX_CONSECUTIVE_ERRORS:
            counts["aborted"] = "erros seguidos"
            break
    msg = (f"perfis: {counts['planned']} planejados, {counts['saved']} salvos, "
           f"{counts['not_found']} não encontrados, {counts['errors']} erros")
    if counts["aborted"]:
        msg += f"; interrompido ({counts['aborted']})"
    log(msg)
    return counts
