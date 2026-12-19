# Brawl Club Tracker (modelo híbrido)

Consulta o clube na API oficial do Brawl Stars a cada 60 s, compara com o estado anterior e registra só o que mudou.

- **Este repositório (público):** só o código e o workflow. O Actions é gratuito e ilimitado.
- **Repositório de dados (privado):** recebe `state.json` e os eventos. Ninguém vê nomes, tags ou troféus.

## O que é salvo (no repositório privado)

- `state.json`: foto mais recente do clube (membros com nome, cargo e troféus).
- `events/AAAA-MM.jsonl`: uma linha JSON por evento, com data/hora UTC.

Tipos de evento: `baseline`, `member_joined`, `member_left`, `role_changed`, `name_changed`, `trophies_changed` (com `delta`) e `club_changed`. Se nada mudou, nada é gravado.

## Configuração (uma vez)

**1. Repositório privado de dados**
- Crie um repositório **privado** chamado `brawl-club-data` (ou outro nome), marcando "Add a README file". Ele precisa ter ao menos um commit.

**2. Token de acesso aos dados**
- GitHub > Settings > Developer settings > Personal access tokens > **Fine-grained tokens** > Generate new token.
- Repository access: **Only select repositories** > escolha só o repositório de dados.
- Permissions > Repository permissions > **Contents: Read and write**.
- Copie o token (aparece uma vez só).

**3. Repositório público de código**
- Envie estes arquivos para um repositório **público**.
- Settings > Secrets and variables > Actions:
  - Secrets: `BS_API_TOKEN` (chave da Supercell), `BS_CLUB_TAG` (tag do clube), `DATA_REPO_TOKEN` (token do passo 2).
  - Variables (opcionais): `DATA_REPO` (nome do repositório de dados, se não for `brawl-club-data`) e `BS_API_BASE` (URL do proxy, veja abaixo).

**4. Teste**
- Aba Actions > "Coletar dados do clube" > Run workflow.
- Depois de alguns minutos, confira se `state.json` apareceu no repositório privado.

O repositório de dados precisa estar na mesma conta (ou organização) do repositório de código.

## Pontos de atenção

**IP da chave.** A chave da Supercell só funciona no IP cadastrado, e os servidores do GitHub mudam de IP. Opções:
- proxy da comunidade (a RoyaleAPI mantém um para Brawl Stars): crie a chave com o IP do proxy e defina `BS_API_BASE` com a URL dele. Confira URL e IP na documentação do proxy;
- rodar o script num PC/servidor com IP fixo.

**Frequência.** O agendador do GitHub aceita no mínimo 5 minutos entre disparos e atrasa em horários de pico. Por isso o workflow dispara a cada hora e o script consulta a cada 60 s por ~55 min dentro da rodada. Pode haver pequenos intervalos entre rodadas; as mudanças desse período entram na consulta seguinte, e os deltas de troféus são somados.

**O que fica público.** O log das execuções do Actions mostra apenas contagens ("23 membros, trophies_changed=2"), sem nomes. O workflow e o código também são públicos; as chaves ficam só nos Secrets.

## Rodar localmente

```bash
export BS_API_TOKEN="sua_chave"
export BS_CLUB_TAG="#XXXXXXX"
python3 collector.py                      # uma consulta (grava em ./data)
python3 collector.py --duration 600       # 10 min, 1 consulta por minuto
python3 -m unittest discover -s tests     # testes
```
A pasta `data/` está no `.gitignore` do repositório de código, então nada vaza por engano.
