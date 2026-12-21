# Brawl Club Tracker (modelo híbrido)

Consulta o clube na API oficial do Brawl Stars a cada 60 s, registra só o que mudou e gera planilha e relatórios.

- **Este repositório (público):** só o código e os workflows. O Actions é gratuito e ilimitado.
- **Repositório de dados (privado):** recebe todos os dados, a planilha e os relatórios. Ninguém vê nomes, tags ou troféus.

## O que é salvo (no repositório privado)
(Além do que está listado abaixo, `history/history.json` guarda o histórico importado das planilhas manuais; veja “Importar planilhas antigas”.)

| Caminho | Conteúdo |
|---|---|
| `state.json` | foto mais recente do clube |
| `events/AAAA-MM.jsonl` | um evento por linha: entradas, saídas, cargo, nome, troféus (com delta), dados do clube |
| `exports/membros.xlsx` | abas **Membros**, **Ex-membros** e **Eventos** |
| `exports/membros.csv` | tabela de membros atuais |
| `exports/ex-membros.csv` / `.json` | histórico de quem saiu do clube (23 colunas, veja abaixo) |
| `profiles/<TAG>.json` | fotos do perfil de cada jogador (recorde, nível, vitórias, brawlers, clube atual) |
| `reports/daily/AAAA-MM-DD.md` | relatório das últimas 24 h |
| `reports/weekly/AAAA-Www.md` | relatório dos últimos 7 dias (gerado às segundas) |

### Colunas da planilha (aba Membros)
Tag, Nome, Cargo, Troféus, Ganho 24h/7d/30d, Última mudança de troféus, Dias sem mudança, Status (Ativo / Inativo / Sem dados suficientes), Entrada registrada, Mudanças de cargo.

### Ex-membros
Cada pessoa que sai do clube **depois do início da coleta** ganha uma linha em `exports/ex-membros.csv`, na aba **Ex-membros** da planilha e na aba de mesmo nome do painel: nomes usados, cargo (último e mais alto), quando entrou e saiu, dias no clube, quantas vezes passou pelo clube, troféus ao sair, pico e ganho no clube, última atividade e dados do perfil (recorde, nível, vitórias 3v3/solo/dupla, brawlers, brawler principal, clube atual).

- Quem saiu e voltou não é ex-membro (volta a ser membro, e as passagens contam em "Passagens").
- Quem já estava no clube antes da coleta aparece com "Já estava antes da coleta = Sim" e os dias no clube são um **mínimo** (no painel, "≥").
- Quem saiu **antes** da coleta começar não é conhecido (a API não guarda esse histórico).
- Os dados de perfil vêm de fotos tiradas pelo coletor (`--profiles`): na primeira vez que vê o membro, logo depois que ele sai (para registrar o clube novo) e a cada 7 dias para membros atuais. Cada rodada faz no máximo 40 consultas de perfil; na primeira rodada o coletor faz cerca de uma por membro. Se o jogador não for encontrado, a foto guarda só o erro e é ignorada nas planilhas.
- Cada arquivo de perfil guarda no máximo 40 fotos (a primeira e as mais recentes).

### Como as métricas funcionam
- **Atividade = mudança de troféus.** Modos que não alteram troféus (ranqueada, amistosos) não contam.
- **Inativo:** sem mudança de troféus há `INACTIVE_DAYS` dias (padrão 3). Só é avaliado depois que a coleta tem esse tempo de histórico.
- **Reset de temporada:** quando a maioria dos membros perde troféus na mesma consulta, as quedas são ignoradas nos ganhos e perdas e o relatório avisa.
- **Entrada registrada:** só aparece para quem entrou depois do início da coleta. Quem já estava no clube fica em branco.

## Workflows

| Arquivo | Quando roda | O que faz |
|---|---|---|
| `collect.yml` | encadeada: cada rodada (~57 min, consulta a cada 60 s) dispara a próxima ao terminar, **mesmo que tenha falhado por motivo passageiro** (só não encadeia se a chave/IP/clube estiverem errados) | coleta e grava eventos |
| `watchdog.yml` | a cada ~10 min | **vigia**: mantém os workflows ativados (o GitHub desativa agendamentos de repositório público após 60 dias sem atividade) e, se não houver coleta rodando nem na fila, inicia uma |
| `reports.yml` | todo dia às 06:10 (Brasília) | gera planilha e relatórios |
| `publish-site.yml` | pedido pela coleta após cada envio de dados (no máximo a cada 2 min) e, de reserva, a cada 30 min | recalcula planilha, ganhos e inatividade (`reports.py --live`) e publica o painel (dados criptografados) no GitHub Pages |

Nenhum precisa ser executado à mão: a coleta se mantém sozinha. Se quiser, dá para rodar qualquer um em Actions > nome do workflow > Run workflow.

## Configuração (uma vez)

**1. Repositório privado de dados**
- Crie um repositório **privado** chamado `brawl-club-data` (ou outro nome), marcando "Add a README file".

**2. Token de acesso aos dados**
- GitHub > Settings > Developer settings > Personal access tokens > **Fine-grained tokens** > Generate new token.
- Repository access: **Only select repositories** > só o repositório de dados.
- Permissions > Repository permissions > **Contents: Read and write**.

**3. Repositório público de código**
- Settings > Secrets and variables > Actions:
  - Secrets: `BS_API_TOKEN`, `BS_CLUB_TAG`, `DATA_REPO_TOKEN`.
  - Variables (opcionais): `DATA_REPO` (só o nome do repositório de dados, se não for `brawl-club-data`), `BS_API_BASE` (`https://bsproxy.royaleapi.dev/v1` se usar o proxy), `REPORT_TZ` (padrão `America/Sao_Paulo`), `INACTIVE_DAYS` (padrão `3`).

**4. Teste**
- Actions > "Coletar dados do clube" > Run workflow.
- Depois de ao menos uma coleta: Actions > "Gerar planilha e relatorios" > Run workflow. Confira `exports/` e `reports/` no repositório privado. O workflow `collect.yml` passou a usar `--profiles` para guardar os perfis.

## Coleta sem intervenção (auto-recuperação)
- **Falhas passageiras não derrubam a coleta.** Erro 403 isolado do proxy, manutenção da Supercell, rede instável ou limite de consultas (429) só geram novas tentativas, com espera crescente (até 4 min), até o fim da rodada. Só 5 erros 401/403 seguidos (chave/IP) ou 3 erros 404 seguidos (tag do clube) são tratados como fatais.
- **A corrente se mantém.** Cada rodada inicia a próxima, também quando falha por motivo passageiro, e tenta de novo (5×) se o GitHub recusar o disparo.
- **Vigia (`watchdog.yml`)** a cada ~10 min: religa a coleta se ela estiver parada e mantém os workflows ativados.
- **Envio dos dados** tenta 5× com espera e desfaz um rebase travado antes de repetir.
- **Saúde no painel:** a aba Resumo mostra se a coleta está ativa, quantas das últimas rodadas falharam e avisa se estiver parada. (A informação é atualizada a cada publicação do painel.)
- **O que continua exigindo você:** chave/IP da Supercell inválidos ou `BS_CLUB_TAG` errado (o workflow fica vermelho e o GitHub avisa por e-mail) e a **expiração do `DATA_REPO_TOKEN`** (tokens do GitHub têm validade; anote a data e crie outro antes de vencer, senão toda a coleta e a publicação falham).

## Velocidade de atualização (tudo automático)
1. **Coleta:** a API é consultada a cada 60 s. As rodadas se encadeiam sozinhas (uma dispara a próxima), então quase não há intervalo sem coleta. Se a corrente quebrar por qualquer motivo, o vigia religa em até ~10 min.
2. **Envio:** `scripts/commit_loop.sh` envia os dados novos ao repositório privado a cada 60 s (`COMMIT_INTERVAL`).
3. **Publicação:** quando há envio, o painel é republicado, no máximo a cada 2 min (`PUBLISH_MIN_GAP`). A cada publicação, ganhos 24h/7d/30d, inatividade, ex-membros e a planilha são recalculados (`reports.py --live`). Só os relatórios em texto continuam diários.
4. **Navegador:** com o painel aberto, ele confere a cada 60 s se há versão nova e atualiza sozinho (sem perder a aba; não interrompe quem está digitando numa busca). O ponto verde ao lado de "Dados de…" mostra que a verificação está funcionando.

Resultado típico: uma mudança no jogo aparece no painel aberto em cerca de 2 a 4 min.

## Pontos de atenção

**IP da chave.** A chave da Supercell só funciona no IP cadastrado. Com o proxy da RoyaleAPI, crie a chave com o IP `45.79.218.79` e use `BS_API_BASE=https://bsproxy.royaleapi.dev/v1`. O proxy vê sua chave e não é um serviço oficial.

**Frequência.** O agendador do GitHub atrasa e pode deixar pequenos intervalos entre rodadas. As mudanças do intervalo entram na consulta seguinte, e os deltas são somados.

**O que fica público.** Só o código e os logs do Actions, que mostram contagens e nunca nomes.

## Importar planilhas antigas (histórico manual)
As planilhas que você anotou à mão (`Clube brawl stars (DD-MM-AAAA_HHh-MMm).xlsx`) viram o **histórico** de cada pessoa no painel: troféus ao longo do ano (aproximados, em milhares), cargos, nomes antigos, data de entrada, saída/expulsão/banimento, banimento permanente e motivo.

- **Não** são importados: "Informações diversas", "Dias off p/ ser expulso", "Safe?", "Pig", "Discord" e "6 Meses".
- **Nada fica de fora:** quem só tem o nome anotado (ID "?" e quase nenhum outro dado) também é importado, só para ficar salvo. Essas pessoas aparecem como "sem ID".
- As colunas são lidas pelo **nome do cabeçalho**, então os layouts diferentes ao longo do ano funcionam juntos.
- Quem está na lista de membros da última planilha é "Membro" (mesmo que já tenha sido expulso antes: a saída anterior fica registrada).
- Datas de saída no futuro (erro de digitação) não são usadas; a pessoa fica com "data inválida".

Como gerar (precisa de Python e `pip install openpyxl`):

```
python import_history.py --src "pasta com os .xlsx" --data-dir data
```

Isso cria `data/history/history.json`. **Envie esse arquivo para o repositório privado de dados** (pasta `history/`, pela interface web: Add file → Upload files). O painel o inclui no pacote criptografado na próxima publicação; o arquivo nunca vai para o repositório público. Para atualizar o histórico, rode de novo com as planilhas novas e substitua o arquivo.

No painel: todos os que saíram (da coleta e das planilhas) ficam na aba **Ex-membros**, com busca (inclusive por nome antigo) e filtro por tipo de saída. Clicar num nome (em Membros, Ex-membros ou Eventos) abre uma **aba só daquela pessoa**, com ficha, gráfico de troféus (planilha aproximada + coleta exata) e linha do tempo.

## Rodar localmente

```bash
export BS_API_TOKEN="sua_chave"
export BS_CLUB_TAG="#XXXXXXX"
python3 collector.py --duration 600       # coleta por 10 min, 1 consulta por minuto
pip install openpyxl
python3 reports.py --weekly               # gera planilha, relatório diário e semanal
python3 -m unittest discover -s tests     # testes
```
A pasta `data/` está no `.gitignore` do repositório de código.

## Painel com senha (GitHub Pages)

A pasta `site/` tem o painel (membros, eventos, relatórios e downloads). Os dados são criptografados com uma senha antes de publicar, então o site pode ficar no GitHub Pages sem expor nada. Precisa só do secret `SITE_PASSWORD`. Guia completo em [`site/README.md`](site/README.md).
