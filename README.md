# Brawl Club Tracker (Etapa 1)

Consulta o clube na API oficial do Brawl Stars a cada 60 s, compara com o estado anterior e registra só o que mudou.

## O que é salvo

- `data/state.json`: foto mais recente do clube (membros com nome, cargo e troféus).
- `data/events/AAAA-MM.jsonl`: uma linha JSON por evento, com data/hora UTC.

Tipos de evento: `baseline`, `member_joined`, `member_left`, `role_changed`, `name_changed`, `trophies_changed` (com `delta`) e `club_changed`.

Se nada mudou, nada é gravado e nenhum commit é feito.

## Configuração no GitHub

1. Crie um repositório e envie estes arquivos.
2. Em **Settings > Secrets and variables > Actions**:
   - Secrets: `BS_API_TOKEN` (sua chave) e `BS_CLUB_TAG` (tag do clube).
   - Variables (opcional): `BS_API_BASE` (URL do proxy, veja abaixo).
3. Em **Settings > Actions > General > Workflow permissions**, marque "Read and write permissions".
4. Aba **Actions > Coletar dados do clube > Run workflow** para o primeiro teste.

Nunca coloque a chave dentro dos arquivos do repositório.

## Pontos de atenção

**IP da chave.** A chave da Supercell só funciona no IP cadastrado, e os servidores do GitHub mudam de IP. Opções:
- usar um proxy da comunidade (RoyaleAPI mantém um para Brawl Stars): crie a chave no portal com o IP do proxy e defina `BS_API_BASE` com a URL dele. Confira URL e IP na documentação do proxy;
- rodar o script num PC/servidor com IP fixo (então o GitHub Actions nem é necessário).

**Frequência.** O agendador do GitHub aceita no mínimo 5 minutos entre disparos e atrasa em horários de pico. Por isso o workflow dispara a cada hora e o script consulta a cada 60 s durante ~55 min dentro da rodada. Pode haver pequenos intervalos sem coleta entre rodadas; as mudanças desse período entram na consulta seguinte, e os deltas de troféus são somados.

**Custo.** Repositório público: Actions gratuito e ilimitado, mas os dados ficam públicos. Repositório privado: o plano grátis dá 2.000 min/mês, e este modelo usa ~43.000. Em repositório privado, rode em servidor próprio.

## Rodar localmente

```bash
export BS_API_TOKEN="sua_chave"
export BS_CLUB_TAG="#XXXXXXX"
python3 collector.py                      # uma consulta
python3 collector.py --duration 600       # 10 min, 1 consulta por minuto
python3 -m unittest discover -s tests     # testes
```
