#!/usr/bin/env bash
# Roda em segundo plano durante a coleta: a cada COMMIT_INTERVAL segundos envia os
# dados novos ao repositorio privado e, se houve envio, pede a publicacao do painel
# (no maximo uma vez a cada PUBLISH_MIN_GAP segundos; o pedido fica pendente ate la).
# Termina quando for morto (kill).
#
# Variaveis: COMMIT_INTERVAL (padrao 120), PUBLISH_MIN_GAP (padrao 300),
#            PUBLISH_CMD (padrao: gh workflow run publish-site.yml), DATA_DIR.
set -uo pipefail

INTERVAL="${COMMIT_INTERVAL:-120}"
MIN_GAP="${PUBLISH_MIN_GAP:-300}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export PUSH_MARKER="$(mktemp -u)"   # commit_data.sh cria este arquivo quando faz um envio novo
trap 'rm -f "$PUSH_MARKER"' EXIT

publish() {
  if [ -n "${PUBLISH_CMD:-}" ]; then bash -c "$PUBLISH_CMD"; else gh workflow run publish-site.yml; fi
}

last_publish=0
pending=0
while true; do
  sleep "$INTERVAL"
  bash "$HERE/commit_data.sh" || true
  if [ -e "$PUSH_MARKER" ]; then rm -f "$PUSH_MARKER"; pending=1; fi
  now="$(date +%s)"
  if [ "$pending" = 1 ] && [ $((now - last_publish)) -ge "$MIN_GAP" ]; then
    if publish; then pending=0; last_publish="$now"; else echo "Aviso: nao foi possivel pedir a publicacao do painel." >&2; fi
  fi
done
