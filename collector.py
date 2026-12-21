#!/usr/bin/env python3
"""Coletor do clube de Brawl Stars.

A cada consulta ele busca o clube na API oficial, compara com o ultimo estado
salvo (data/state.json) e registra apenas as MUDANCAS em
data/events/AAAA-MM.jsonl (uma linha JSON por evento).

Sem dependencias externas (so biblioteca padrao do Python 3.9+).

Variaveis de ambiente:
  BS_API_TOKEN  chave da API (obrigatoria)
  BS_CLUB_TAG   tag do clube, com ou sem '#' (obrigatoria)
  BS_API_BASE   URL base da API (opcional; padrao: API oficial).
                Use para apontar para um proxy quando o IP e dinamico.
  BS_DATA_DIR   pasta de dados (opcional; padrao: ./data)

Exemplos:
  python3 collector.py                         # uma consulta so
  python3 collector.py --duration 3300         # consulta a cada 60s por 55 min
  python3 collector.py --duration 600 --interval 30
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DEFAULT_BASE = "https://api.brawlstars.com/v1"

# Campos do clube que geram evento quando mudam.
# (O total de trofeus do clube fica de fora: ele muda sempre que qualquer
# membro muda, entao so geraria evento duplicado.)
CLUB_EVENT_FIELDS = ("name", "description", "type", "requiredTrophies", "badgeId")
CLUB_SNAPSHOT_FIELDS = CLUB_EVENT_FIELDS + ("trophies",)

# Falhas passageiras (manutencao da Supercell, proxy instavel, rede) NUNCA encerram a rodada:
# o coletor segue tentando, com espera crescente, ate o fim do tempo. So chave/IP/clube
# realmente errados (erros 401/403/404 varias vezes seguidas) sao tratados como fatais.
AUTH_FATAL_AFTER = 5        # 401/403 seguidos (um 403 isolado do proxy e comum)
NOT_FOUND_FATAL_AFTER = 3   # 404 seguidos (tag do clube errada)
MAX_BACKOFF = 240.0         # espera extra maxima entre tentativas durante uma falha (s)


class ApiError(Exception):
    def __init__(self, status: int, reason: str = "", message: str = "", retry_after: str | None = None):
        super().__init__(f"HTTP {status} {reason} {message}".strip())
        self.status = status
        self.reason = reason
        self.message = message
        self.retry_after = retry_after


# --------------------------------------------------------------------------
# API
# --------------------------------------------------------------------------

def normalize_tag(tag: str) -> str:
    t = urllib.parse.unquote(tag).strip().upper().replace("O", "0")
    if not t.startswith("#"):
        t = "#" + t
    return t


def fetch_club(base: str, token: str, tag: str, timeout: int = 20) -> dict:
    url = f"{base.rstrip('/')}/clubs/{urllib.parse.quote(tag, safe='')}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "brawl-club-tracker/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(body)
        except ValueError:
            j = {}
        raise ApiError(
            e.code,
            str(j.get("reason", "")),
            str(j.get("message", body[:200])),
            e.headers.get("Retry-After") if e.headers else None,
        ) from None


# --------------------------------------------------------------------------
# Snapshot e diff
# --------------------------------------------------------------------------

def build_snapshot(raw: dict) -> dict:
    if "members" not in raw or "tag" not in raw:
        raise ValueError("Resposta da API sem 'tag'/'members'")
    return {
        "club_tag": raw["tag"],
        "club": {k: raw.get(k) for k in CLUB_SNAPSHOT_FIELDS},
        "members": {
            m["tag"]: {
                "name": m.get("name"),
                "role": m.get("role"),
                "trophies": m.get("trophies"),
            }
            for m in raw["members"]
        },
    }


def diff_snapshots(old: dict | None, new: dict, ts: str) -> list[dict]:
    """Compara dois snapshots e devolve a lista de eventos."""
    if old is None:
        return [{"ts": ts, "type": "baseline", "members": len(new["members"])}]

    events: list[dict] = []

    for field in CLUB_EVENT_FIELDS:
        a, b = old["club"].get(field), new["club"].get(field)
        if a != b:
            events.append({"ts": ts, "type": "club_changed", "field": field, "old": a, "new": b})

    old_m, new_m = old["members"], new["members"]

    for tag in sorted(set(new_m) - set(old_m)):
        events.append({"ts": ts, "type": "member_joined", "tag": tag, **new_m[tag]})

    for tag in sorted(set(old_m) - set(new_m)):
        # guarda o ultimo estado conhecido de quem saiu
        events.append({"ts": ts, "type": "member_left", "tag": tag, **old_m[tag]})

    for tag in sorted(set(old_m) & set(new_m)):
        a, b = old_m[tag], new_m[tag]
        if a["name"] != b["name"]:
            events.append({"ts": ts, "type": "name_changed", "tag": tag, "old": a["name"], "new": b["name"]})
        if a["role"] != b["role"]:
            events.append({"ts": ts, "type": "role_changed", "tag": tag, "name": b["name"], "old": a["role"], "new": b["role"]})
        if a["trophies"] != b["trophies"]:
            delta = (b["trophies"] or 0) - (a["trophies"] or 0)
            events.append({
                "ts": ts, "type": "trophies_changed", "tag": tag, "name": b["name"],
                "old": a["trophies"], "new": b["trophies"], "delta": delta,
            })

    return events


# --------------------------------------------------------------------------
# Armazenamento
# --------------------------------------------------------------------------

def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def load_state(path: Path) -> dict | None:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def save_state(path: Path, snap: dict) -> None:
    atomic_write(path, json.dumps(snap, ensure_ascii=False, indent=2, sort_keys=True) + "\n")


def append_events(data_dir: Path, events: list[dict]) -> None:
    by_month: dict[str, list[dict]] = {}
    for ev in events:
        by_month.setdefault(ev["ts"][:7], []).append(ev)
    for month, evs in by_month.items():
        path = data_dir / "events" / f"{month}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            for ev in evs:
                f.write(json.dumps(ev, ensure_ascii=False, sort_keys=True) + "\n")


# --------------------------------------------------------------------------
# Uma consulta
# --------------------------------------------------------------------------

def poll_once(base: str, token: str, tag: str, data_dir: Path, fetch=fetch_club) -> tuple[int, list[dict]]:
    """Consulta o clube, compara com o estado salvo e grava o que mudou."""
    state_path = data_dir / "state.json"
    new = build_snapshot(fetch(base, token, tag))
    old = load_state(state_path)
    events = diff_snapshots(old, new, now_iso())
    if events:
        append_events(data_dir, events)
    if old != new:
        save_state(state_path, new)
    return len(new["members"]), events


def log(msg: str) -> None:
    print(f"[{now_iso()}] {msg}", flush=True)


# --------------------------------------------------------------------------
# Loop
# --------------------------------------------------------------------------

def run(base: str, token: str, tag: str, data_dir: Path, duration: float, interval: float,
        fetch=fetch_club, sleep=time.sleep, clock=time.monotonic) -> int:
    """Retorna 0 (coletou), 1 (a rodada inteira falhou por motivo passageiro) ou 2 (configuracao errada)."""
    start = clock()
    deadline = start + duration
    errors = auth_errors = not_found = successes = 0

    while True:
        tick = clock()
        extra_wait = 0.0
        try:
            n, events = poll_once(base, token, tag, data_dir, fetch)
            errors = auth_errors = not_found = 0
            successes += 1
            kinds = {}
            for ev in events:
                kinds[ev["type"]] = kinds.get(ev["type"], 0) + 1
            resumo = ", ".join(f"{k}={v}" for k, v in sorted(kinds.items())) or "sem mudancas"
            log(f"ok: {n} membros, {resumo}")
        except ApiError as e:
            errors += 1
            if e.status in (401, 403):
                auth_errors += 1
                log(f"erro de autorizacao ({auth_errors}/{AUTH_FATAL_AFTER}): {e}")
                if auth_errors >= AUTH_FATAL_AFTER:
                    log("ERRO FATAL: chave invalida ou IP nao autorizado para esta chave.")
                    return 2
            elif e.status == 404:
                not_found += 1
                log(f"clube nao encontrado ({not_found}/{NOT_FOUND_FATAL_AFTER}): {e}")
                if not_found >= NOT_FOUND_FATAL_AFTER:
                    log("ERRO FATAL: confira BS_CLUB_TAG.")
                    return 2
            elif e.status == 429:
                try:
                    extra_wait = float(e.retry_after or 30)
                except ValueError:
                    extra_wait = 30.0
                log(f"limite de consultas (429); esperando {extra_wait:.0f}s: {e}")
            else:
                log(f"erro da API ({errors} seguidos): {e}")
        except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError, OSError) as e:
            errors += 1
            log(f"erro de rede/dados ({errors} seguidos): {e!r}")

        if errors > 1:  # falha persistente: espera cada vez mais, sem desistir
            extra_wait = max(extra_wait, min(30.0 * (errors - 1), MAX_BACKOFF))

        next_tick = tick + interval + extra_wait
        if next_tick >= deadline:
            if successes == 0 and errors:
                log("Nenhuma consulta funcionou nesta rodada.")
                return 1
            return 0
        sleep(max(0.0, next_tick - clock()))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Coletor do clube de Brawl Stars")
    p.add_argument("--duration", type=float, default=0,
                   help="segundos consultando em loop (0 = uma consulta so)")
    p.add_argument("--interval", type=float, default=60, help="segundos entre consultas (padrao 60)")
    p.add_argument("--data-dir", default=os.environ.get("BS_DATA_DIR") or "data")
    p.add_argument("--profiles", action="store_true",
                   help="ao final, atualiza os perfis dos jogadores (membros e ex-membros)")
    args = p.parse_args(argv)

    token = (os.environ.get("BS_API_TOKEN") or "").strip()
    tag_raw = (os.environ.get("BS_CLUB_TAG") or "").strip()
    base = (os.environ.get("BS_API_BASE") or "").strip() or DEFAULT_BASE
    if not token or not tag_raw:
        print("Defina BS_API_TOKEN e BS_CLUB_TAG.", file=sys.stderr)
        return 2

    try:
        rc = run(base, token, normalize_tag(tag_raw), Path(args.data_dir), args.duration, args.interval)
    except KeyboardInterrupt:
        log("interrompido")
        return 0

    if args.profiles and rc != 2:
        try:
            import profiles  # import tardio: profiles.py importa este modulo
            profiles.sync_profiles(base, token, Path(args.data_dir))
        except Exception as e:  # perfis sao um extra: nunca derrubam a coleta
            log(f"perfis: falhou ({type(e).__name__})")
    return rc


if __name__ == "__main__":
    sys.exit(main())
