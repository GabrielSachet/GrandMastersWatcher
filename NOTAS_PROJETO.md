# Notas do projeto (para continuar em outro chat)

Cole este arquivo no início de um novo chat com o Claude.

**Objetivo:** acompanhar um clube de Brawl Stars de graça, 24/7, com relatórios, planilhas, histórico de ex-membros, painel com senha e (falta) chat com IA. Responder sempre em português.

**Arquitetura:** repositório público de código (Actions gratuito) + repositório privado de dados (`brawl-club-data`, ou o nome em `DATA_REPO`). Usuário trabalha só pela interface web do GitHub.
- `collector.py` (API oficial, via proxy RoyaleAPI `BS_API_BASE=https://bsproxy.royaleapi.dev/v1`, chave Supercell com IP `45.79.218.79`): consulta a cada 60 s por ~55 min, rodada por hora. Guarda só diferenças (`state.json`, `events/AAAA-MM.jsonl`). `--profiles` guarda fotos de perfil em `profiles/` (máx. 40 consultas por rodada).
- `scripts/commit_loop.sh`: envia os dados a cada 2 min e pede a publicação do painel (mín. 5 min entre pedidos). `commit_data.sh` faz o commit no repo privado.
- `reports.py` (diário, 06:10 BRT): `exports/membros.xlsx/.csv`, `exports/ex-membros.csv/.json`, relatórios Markdown.
- `site/`: painel no GitHub Pages público; dados criptografados no navegador (AES-256-GCM + PBKDF2), senha em `SITE_PASSWORD` (mín. 12 caracteres). Abas: Resumo, Membros, Ex-membros, Eventos, Relatórios. Cloudflare foi abandonado.
- Secrets: `BS_API_TOKEN`, `BS_CLUB_TAG`, `DATA_REPO_TOKEN`, `SITE_PASSWORD`. Vars: `DATA_REPO`, `BS_API_BASE`. Nunca colocar chaves em arquivos nem enviá-las ao Claude. Logs públicos só com contagens.
- Mensagens do chat do clube não podem ser salvas (a API não oferece). Aceito pelo usuário.

**Pendente: etapa 4 parte B** (aba de chat com Gemini no painel). O usuário tem chave do Google AI Studio. Decisão em aberto: guardar a chave criptografada no pacote (simples, mas quem tem a senha extrai a chave) ou cada pessoa colar a própria chave no navegador (mais seguro). Exige `connect-src https://generativelanguage.googleapis.com` na CSP e um prompt com os dados do clube. Avisar sobre limites e privacidade do plano gratuito.

**Testes:** `python3 -I -m unittest discover -s tests` (Python) e `cd site && node --test` (Node 22).
