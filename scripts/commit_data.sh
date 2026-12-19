#!/usr/bin/env bash
# Commita e envia a pasta data/ se houver mudancas.
set -euo pipefail

git config user.name "club-tracker-bot"
git config user.email "club-tracker-bot@users.noreply.github.com"

git add data
if git diff --cached --quiet; then
  echo "Sem mudancas para commitar."
  exit 0
fi

git commit -m "dados: atualizacao $(date -u +%Y-%m-%dT%H:%MZ)"

for i in 1 2 3; do
  if git pull --rebase --autostash origin "${GITHUB_REF_NAME:-main}" && git push origin "HEAD:${GITHUB_REF_NAME:-main}"; then
    exit 0
  fi
  sleep 5
done
echo "Falha ao enviar os dados." >&2
exit 1
