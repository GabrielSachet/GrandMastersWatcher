#!/usr/bin/env bash
# Commita e envia o conteudo de data/ (que e um clone do repositorio PRIVADO
# de dados) se houver mudancas. Nao mexe no repositorio de codigo.
set -euo pipefail

cd "${DATA_DIR:-data}"

git config user.name "club-tracker-bot"
git config user.email "club-tracker-bot@users.noreply.github.com"

git add -A .
if git diff --cached --quiet; then
  echo "Sem mudancas para commitar."
  exit 0
fi

git commit -q -m "dados: atualizacao $(date -u +%Y-%m-%dT%H:%MZ)"

BRANCH="$(git rev-parse --abbrev-ref HEAD)"
for i in 1 2 3 4 5; do
  if git pull -q --rebase --autostash origin "$BRANCH" && git push -q origin "HEAD:$BRANCH"; then
    echo "Dados enviados."
    # Sinaliza para quem chamou que houve envio novo (usado para disparar a publicacao do painel).
    if [ -n "${PUSH_MARKER:-}" ]; then : > "$PUSH_MARKER"; fi
    exit 0
  fi
  # Um "pull --rebase" que falha no meio deixaria o repositorio travado: desfaz antes de tentar de novo.
  git rebase --abort >/dev/null 2>&1 || true
  sleep $((i * 5))
done
echo "Falha ao enviar os dados." >&2
exit 1
