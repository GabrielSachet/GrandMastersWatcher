# Painel do clube (site privado no Cloudflare)

Site com membros, eventos, relatórios e downloads. Roda num Cloudflare Worker, lê os dados do repositório **privado** do GitHub e só deixa entrar quem estiver na lista do Cloudflare Access.

```
Navegador ──> Cloudflare Access (login por e-mail, lista de permitidos)
                 └─> Worker ── confere de novo o token do Access
                        └─> GitHub (repositório privado, token só de leitura)
```

O token do GitHub fica só no Worker. Nada de dados fica no repositório público.

## Passo a passo

Os nomes dos menus do Cloudflare mudam de vez em quando. Se algum estiver diferente, procure o equivalente.

### 1. Token do GitHub só de leitura

GitHub > Settings > Developer settings > Personal access tokens > **Fine-grained tokens** > Generate new token.
- Nome: `site-leitura`.
- Repository access: **Only select repositories** > só o repositório de dados (`brawl-club-data`).
- Permissions > Repository permissions > **Contents: Read-only**. Nenhuma outra.
- Copie o token. É um token **diferente** do que o coletor usa para escrever.

### 2. Publicar o site

No painel do Cloudflare: **Workers & Pages > Create** e escolha importar um repositório do GitHub (Connect to Git).
- Autorize o GitHub e escolha o repositório **público do código**.
- Nome do projeto: `brawl-club-site` (precisa ser igual ao `name` em `site/wrangler.jsonc`).
- **Root directory:** `site`
- **Build command:** deixe vazio.
- **Deploy command:** `npx wrangler deploy` (o padrão).
- Salve e faça o deploy.

Neste ponto o site já existe, mas **ninguém consegue ver dados** (o Worker recusa tudo enquanto o acesso não estiver configurado).

### 3. Proteger com o Cloudflare Access

- Abra o Worker > **Settings > Domains & Routes**. Na linha do `workers.dev`, clique em **Enable Cloudflare Access** e depois em **Manage Cloudflare Access**.
- Se for a primeira vez no Zero Trust, o Cloudflare pede um nome de equipe e um plano. Escolha o **Free** (até 50 usuários).
- Na política do aplicativo: Action **Allow**; Include > **Emails** > coloque o e-mail de cada pessoa que pode entrar (inclusive o seu).
- Em métodos de login, deixe **One-time PIN** (a pessoa recebe um código por e-mail).
- Anote dois valores:
  - **Application Audience (AUD) Tag**: na página do aplicativo no Access (aba Overview).
  - **Team domain**: algo como `suaequipe.cloudflareaccess.com` (em Zero Trust > Settings).

### 4. Configurar o Worker

Worker > **Settings > Variables and Secrets > Add**. Crie cada item com o tipo **Secret**:

| Nome | Valor |
|---|---|
| `DATA_GITHUB_TOKEN` | o token do passo 1 |
| `DATA_OWNER` | seu usuário do GitHub (o dono do repositório de dados) |
| `TEAM_DOMAIN` | o team domain do passo 3 |
| `POLICY_AUD` | o AUD tag do passo 3 |
| `DATA_REPO` | só se o nome não for `brawl-club-data` |
| `DATA_BRANCH` | só se a branch não for a padrão |

Salve. O Cloudflare publica uma nova versão com os valores.

### 5. Testar

1. Abra `https://brawl-club-site.SEU-SUBDOMINIO.workers.dev`.
2. Informe seu e-mail e digite o código recebido.
3. O painel deve abrir com os dados do clube.
4. **Teste de segurança:** abra o mesmo endereço numa janela anônima. Deve pedir login. Um e-mail que não está na lista não deve conseguir entrar.

## Problemas comuns

| Mensagem | Causa |
|---|---|
| "Autenticação não configurada" | faltam `TEAM_DOMAIN` e/ou `POLICY_AUD` |
| "Acesso negado" depois de logar | `POLICY_AUD` ou `TEAM_DOMAIN` incorretos |
| "Dados não configurados" | faltam `DATA_OWNER` e/ou `DATA_GITHUB_TOKEN` |
| "O token do GitHub é inválido, venceu…" | token expirado, sem a permissão Contents: Read, ou repositório errado |
| "Ainda não há dados coletados" | o coletor ainda não gravou `state.json` |
| Aba Membros sem ganhos/status | o primeiro relatório diário ainda não rodou |

## Segurança

- O Worker valida a assinatura, o público (aud), o emissor e a validade do token do Access em toda chamada. Sem `TEAM_DOMAIN` e `POLICY_AUD` ele recusa tudo.
- Só são lidos caminhos conhecidos (`state.json`, `events/`, `reports/`, `exports/membros.*`). Nomes vindos da URL são validados.
- Conteúdo dos dados (nomes de jogadores) é sempre escapado na tela e a página usa política de segurança (CSP) restrita.
- O endereço de pré-visualização do Cloudflare está desativado (`preview_urls: false`).
- Para remover alguém, tire o e-mail da política do Access.

## Testes

```bash
cd site
npm test     # Node 20+; não precisa instalar nada
```
