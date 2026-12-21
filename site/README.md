# Painel do clube (GitHub Pages + senha)

Site com membros, eventos, relatórios e downloads, hospedado de graça no GitHub Pages e protegido por senha.

## Como funciona

O Pages é público, então uma tela de senha comum não protegeria os dados. Em vez disso, os dados são **criptografados antes de publicar**:

```
repositório privado de dados
        │  (workflow lê com o token que você já tem)
        ▼
build-bundle.mjs ── junta estado, eventos, relatórios e planilha
        │            └─ criptografa com a senha (AES-256 + PBKDF2, 600 mil iterações)
        ▼
GitHub Pages  ──►  data.enc.json (só embaralhado) + a página
        │
        ▼
navegador: você digita a senha, os dados são abertos ali mesmo
```

Quem abrir o endereço sem a senha vê só a tela de login e um arquivo ilegível. A senha nunca sai do navegador.

## Configuração (uma vez)

### 1. Escolha a senha

Ela é a única proteção do site, então importa:
- mínimo de 12 caracteres (o gerador se recusa a publicar com menos);
- o ideal é **4 palavras aleatórias** (`cavalo bateria grampo azul`) ou mais de 16 caracteres;
- evite nomes, datas, o nome do clube ou algo que um amigo adivinhe.

O arquivo cifrado fica público, então alguém pode tentar adivinhar a senha no próprio computador, sem limite de tentativas. Uma senha longa e aleatória resolve isso. Uma senha curta não.

### 2. Cadastre a senha como secret

No repositório **público**: Settings > Secrets and variables > Actions > New repository secret.
- Nome: `SITE_PASSWORD`
- Valor: a senha escolhida.

Os secrets `DATA_REPO_TOKEN` e a variável `DATA_REPO` (se usar) são os mesmos do coletor. Não precisa criar token novo.

### 3. Ative o GitHub Pages

Settings > **Pages** > em "Build and deployment", Source: **GitHub Actions**.

### 4. Publique

Aba **Actions** > **Publicar painel** > Run workflow. Em um ou dois minutos o endereço aparece no final da execução (job "deploy") e em Settings > Pages:

`https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`

Depois disso, o painel é republicado logo depois de cada envio de dados (em geral 3 a 8 min após a mudança), com uma publicação de reserva a cada 30 min. O botão **Atualizar** na tela baixa a versão mais recente sem precisar fechar.

## Usando

- **Entrar:** digite a senha. "Lembrar neste aparelho" guarda a senha no navegador, então use só em aparelho seu.
- **Abas:** Resumo, Membros, Ex-membros (busca, ordenação e CSV), Eventos, Relatórios e Chat IA.
- **Sair:** apaga a senha lembrada.
- **Trocar a senha:** altere o secret `SITE_PASSWORD` e rode o workflow. Quem estiver com a antiga perde o acesso aos dados novos.

## Chat IA (Gemini)

A aba **Chat IA** responde perguntas sobre o clube ("quem está inativo?", "quem saiu esta semana?"). Tudo acontece no navegador: o painel monta um resumo dos dados (membros, ex-membros, eventos dos últimos 30 dias, último relatório diário e semanal) e envia direto ao Google junto com a pergunta.

**Cada pessoa usa a própria chave**, grátis no Google AI Studio (aistudio.google.com/apikey):
1. Gere a chave e cole em *Configurações da IA* na aba.
2. Opcional: marque "Lembrar a chave neste aparelho". Sem isso, ela vale só até fechar a aba. **Sair** apaga a chave guardada.
3. O modelo padrão é `gemini-2.5-flash`. Se o Google aposentar o nome, troque o modelo no campo (ele sugere alguns).

Por que não embutir uma chave no pacote: qualquer pessoa com a senha do painel poderia extraí-la e gastar a cota (ou a conta) do dono.

Cuidados:
- **Privacidade:** nomes, tags e troféus vão para o Google. No plano gratuito o Google pode usar esses dados para treinar modelos (exceto Reino Unido, Suíça e Espaço Econômico Europeu). Avise o clube.
- **Limites:** o plano gratuito tem limite por minuto e por dia; o painel mostra uma mensagem quando atinge.
- **O que a IA não sabe:** mensagens do chat do clube, partidas, vitórias e brawlers não são coletados. "Inativo" significa troféus parados.
- A conversa fica só na memória da aba (some ao recarregar a página). A IA pode errar contas: confira números importantes na aba Membros.
- A política de segurança da página (CSP) libera somente `generativelanguage.googleapis.com` além do próprio site.

## O que é público e o que não é

| Público | Privado |
|---|---|
| o código e a tela de login | nomes, tags, troféus, cargos |
| que o site existe | eventos, relatórios, planilha |
| o tamanho do arquivo cifrado e quando ele é atualizado | |

Ao usar o Chat IA, os dados da pergunta saem do painel para o Google (veja a seção acima).

Limitações a conhecer:
- Todos usam a **mesma senha**. Não dá para remover uma pessoa só, só trocar a senha para todos.
- Quem souber a senha pode repassá-la ou salvar os dados que viu.
- O site mostra os últimos 90 dias de eventos. O histórico completo continua no repositório privado.

## Problemas comuns

| Sintoma | Causa |
|---|---|
| Workflow falha com "SITE_PASSWORD precisa ter pelo menos 12 caracteres" | secret ausente, vazio ou curto |
| Página 404 | Pages não ativado, ou o primeiro deploy ainda não terminou |
| "Os dados ainda não foram publicados" | o arquivo `data.enc.json` não existe: rode o workflow |
| "Senha incorreta" com a senha certa | a senha foi trocada no secret, mas o site ainda não foi republicado |
| Painel abre mas "Ainda não há dados coletados" | o coletor ainda não gravou `state.json` |
| Falha no checkout dos dados | `DATA_REPO_TOKEN` vencido ou sem acesso ao repositório de dados |

## Testes

```bash
cd site
npm test     # Node 20+; não precisa instalar nada
```
