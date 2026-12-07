# Migração do Painel de Campanhas para infraestrutura própria

Roteiro para o time de tech levar o painel da versão de teste (Netlify + Apps Script + planilha) para um sistema próprio em VPS, com banco de dados, login, envio de arquivos e WhatsApp pela API oficial.

A ordem das etapas é a ordem recomendada de execução. Cada etapa termina com um critério de pronto.

## 0. O que existe hoje

Leia o `README.md` antes. Em resumo:

- **Regra de negócio:** função `fluxoCore(db, env, acao, p)` em JavaScript puro, sem dependência do Google. Recebe o banco inteiro em memória (`db`), a ação e os parâmetros, altera `db` e devolve a resposta. É o ativo mais valioso do projeto: todos os fluxos validados com o time estão ali.
- **Camada Google:** `doPost` lê todas as abas, chama `fluxoCore`, sincroniza o ClickUp e regrava as abas que mudaram, tudo sob um `LockService`.
- **Front:** `index.html`, uma página, sem build. Fala com a API só pelas funções `adm()` e `cli()`.

### Modelo de dados atual (abas da planilha)

| Aba | Colunas |
| --- | --- |
| `clientes` | id, nome, token, criado, briefing |
| `campanhas` | id, cliente_id, mes, tema, oferta, pratica, ini, fim, prazo, canais, status, sug_oferta, sug_pratica, clickup_id, cond, sug_cond |
| `historico` | campanha_id, data, autor, texto |
| `criativos` | id, campanha_id, titulo, link, status, obs, criado, versoes |
| `pedidos` | id, cliente_id, titulo, detalhe, tipo, prazo, status, criado, clickup_id |
| `posts` | id, cliente_id, data, formato, titulo, legenda, midia, status, obs, criado, clickup_id, versoes |
| `modelos` | id, nome, dados |

Pontos que não são óbvios:

- `historico.campanha_id` guarda o id de **qualquer** entidade (campanha, pedido ou post). É um log polimórfico.
- `clientes.briefing` é um JSON com várias coisas misturadas: a ficha da unidade (`contexto`, `contas`, `planos`, `diferenciais`, `endereco`, `grade`, `demanda`, `bio`, `destaques`, `fixos`), a demanda contratada (`q_posts`, `q_pedidos`, `q_campanhas`), a reunião (`r_data`, `r_hora`, `r_link`, `r_obs`, `r_status`, `r_quem`, `r_hist`) e marcadores (`_novo`, `_arq`, `_resp`, `_em`).
- `campanhas.cond` e `sug_cond` são JSON com os valores da condição comercial (plano, mensalidades, matrícula, bônus, regras).
- `criativos.versoes` e `posts.versoes` são JSON com as versões anteriores.
- `posts.midia` é uma lista de links separados por quebra de linha.

### Status

- Campanha: `condicao`, `aprovar`, `criativos`, `aprovada`, `no_ar`, `ajuste`, `revisar`. O front ainda deriva `atrasada`, `encerrada`, `cri_fluxo` e `cri_cliente`.
- Criativo: `pendente`, `aprovado`, `ajuste`.
- Pedido: `aberto`, `andamento`, `cliente`, `concluido`.
- Post: `pendente`, `ajuste`, `aprovado`, `publicado`.
- Reunião (`r_status`): `fluxo` (aguarda o cliente), `cliente` (aguarda a Fluxo), `ok`.

### Ações da API

- **Cliente:** `cliente.ver`, `cliente.condicao`, `cliente.aprovar`, `cliente.ajuste`, `cliente.alterar`, `cliente.criarCampanha`, `cliente.criativoAprovar`, `cliente.criativoAjuste`, `cliente.criativosAprovarTodos`, `cliente.postAprovar`, `cliente.postAjuste`, `cliente.postsAprovarTodos`, `cliente.pedidoNovo`, `cliente.pedidoMsg`, `cliente.ficha`, `cliente.reuniao`.
- **Fluxo:** `admin.tudo`, `admin.criarCliente`, `admin.clienteEditar`, `admin.jornadaFim`, `admin.ficha`, `admin.criarCampanha`, `admin.editarCampanha`, `admin.confirmar`, `admin.noAr`, `admin.excluirCampanha`, `admin.criarCriativo`, `admin.editarCriativo`, `admin.excluirCriativo`, `admin.postSalvar`, `admin.postPublicado`, `admin.postExcluir`, `admin.pedidoNovo`, `admin.pedidoMsg`, `admin.pedidoExcluir`, `admin.reuniao`, `admin.modeloSalvar`, `admin.modeloExcluir`, `admin.clickupListas`, `admin.clickupSalvar`, `admin.clickupDesconectar`.

## 1. Arquitetura alvo

| Camada | Recomendação | Observação |
| --- | --- | --- |
| Banco | PostgreSQL 16 ou superior | Um banco só, com backup diário |
| API | Node.js 22 com Fastify (ou NestJS, se o time preferir) | Reaproveita o `fluxoCore` na primeira fase |
| Front | Manter o `index.html` na fase 1; reescrever em React ou Vue só depois | Trocar a URL da API já basta para funcionar |
| Arquivos | Armazenamento compatível com S3 (Cloudflare R2, Backblaze B2 ou MinIO na VPS) | Vídeo não deve passar pelo servidor da API |
| Fila | BullMQ com Redis, ou `pg-boss` para não subir Redis | Para WhatsApp, ClickUp e lembretes |
| Proxy | Caddy (TLS automático) ou Nginx com Certbot | |
| Empacotamento | Docker Compose | api, banco, proxy, fila e armazenamento |

Domínio sugerido: `painel.fluxodigitaltech.com.br`.

## 2. Etapa 1: banco de dados

### 2.1 Esquema

Separar o que hoje está espremido em JSON. Esquema mínimo:

```sql
create table usuarios (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  email text unique,
  telefone text,
  senha_hash text,
  papel text not null check (papel in ('admin','equipe','cliente')),
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table clientes (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  responsavel_id uuid references usuarios(id),
  arquivado_em timestamptz,
  jornada_entrada boolean not null default false,
  q_posts int, q_pedidos int, q_campanhas int,
  criado_em timestamptz not null default now()
);

create table cliente_usuarios (
  cliente_id uuid references clientes(id) on delete cascade,
  usuario_id uuid references usuarios(id) on delete cascade,
  pode_aprovar boolean not null default true,
  primary key (cliente_id, usuario_id)
);

create table ficha (
  cliente_id uuid primary key references clientes(id) on delete cascade,
  contexto text, contas text, planos text, diferenciais text, endereco text, grade text,
  demanda text, bio text, destaques text, fixos text,
  atualizado_em timestamptz
);

create table campanhas (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  mes date not null,
  tema text, oferta text, pratica text, canais text,
  inicio date, fim date, prazo date,
  status text not null,
  cond jsonb, sug_oferta text, sug_pratica text, sug_cond jsonb,
  clickup_id text,
  criado_em timestamptz not null default now(),
  check (inicio is null or fim is null or inicio <= fim)
);

create table arquivos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  chave text not null,
  nome_original text, mime text, bytes bigint,
  largura int, altura int, duracao_s numeric,
  miniatura_chave text,
  status text not null default 'enviando',
  enviado_por uuid references usuarios(id),
  criado_em timestamptz not null default now()
);

create table criativos (
  id uuid primary key default gen_random_uuid(),
  campanha_id uuid not null references campanhas(id) on delete cascade,
  titulo text, status text not null, obs text,
  criado_em timestamptz not null default now()
);

create table posts (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  data date not null, formato text, titulo text, legenda text,
  status text not null, obs text, clickup_id text,
  criado_em timestamptz not null default now()
);

-- Cada reenvio vira uma versão. A versão atual é a de maior numero.
create table versoes (
  id uuid primary key default gen_random_uuid(),
  criativo_id uuid references criativos(id) on delete cascade,
  post_id uuid references posts(id) on delete cascade,
  numero int not null,
  legenda text, link_externo text, ajuste_pedido text,
  criado_em timestamptz not null default now(),
  check ((criativo_id is null) <> (post_id is null))
);

create table versao_arquivos (
  versao_id uuid references versoes(id) on delete cascade,
  arquivo_id uuid references arquivos(id),
  ordem int not null,
  primary key (versao_id, arquivo_id)
);

create table pedidos (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  titulo text not null, detalhe text, tipo text, prazo date,
  status text not null, aberto_por text not null,
  clickup_id text,
  criado_em timestamptz not null default now(),
  concluido_em timestamptz
);

create table reunioes (
  id uuid primary key default gen_random_uuid(),
  cliente_id uuid not null references clientes(id) on delete cascade,
  quando timestamptz not null, link text, pauta text, combinados text,
  status text not null,
  criado_em timestamptz not null default now()
);

create table modelos (
  id uuid primary key default gen_random_uuid(),
  nome text not null, dados jsonb not null
);

-- Substitui a aba historico. Guarda hora e quem fez de verdade.
create table eventos (
  id bigserial primary key,
  cliente_id uuid not null references clientes(id) on delete cascade,
  entidade text not null,
  entidade_id uuid not null,
  usuario_id uuid references usuarios(id),
  autor text not null,
  texto text not null,
  criado_em timestamptz not null default now()
);
create index on eventos (cliente_id, criado_em desc);
create index on eventos (entidade, entidade_id);
```

Usar uma ferramenta de migração desde o primeiro dia (Prisma Migrate, Drizzle ou Knex).

### 2.2 Importar os dados da planilha

1. Na planilha, Arquivo > Fazer download > CSV, uma vez por aba.
2. Escrever um script `scripts/importar.js` que:
   - cria os clientes mantendo o `id` antigo em uma coluna `id_legado` (ajuda nos redirecionamentos de link);
   - abre o JSON de `briefing` e distribui em `ficha`, nas colunas `q_*` de `clientes`, em `reunioes` (a reunião atual e o `r_hist`) e nos marcadores `arquivado_em` e `jornada_entrada`;
   - converte `mes` de `AAAA-MM` para o primeiro dia do mês;
   - transforma cada link de `criativos.link` e cada linha de `posts.midia` em uma `versao` com `link_externo`, mais as versões antigas do campo `versoes`;
   - leva `historico` para `eventos`, descobrindo a entidade pelo id (campanha, pedido ou post). O autor `Cliente (Nome)` vira `autor = 'Nome'` sem `usuario_id`. Como a planilha só tem data, gravar ao meio-dia.
3. Rodar em um banco de homologação e comparar contagens por tabela com a planilha.

**Pronto quando:** as contagens batem e uma campanha escolhida ao acaso aparece igual no painel antigo e no novo.

## 3. Etapa 2: API própria

### 3.1 Caminho rápido (recomendado para a primeira entrega)

Manter o contrato atual (`POST /api` com `{acao, dados}`) e o `fluxoCore` sem alteração:

1. Criar `core/fluxoCore.js` exportando a função copiada do `Code.gs`.
2. No handler: abrir transação, carregar do banco só o que a ação precisa (para ações de cliente, apenas os dados daquele cliente), montar o objeto `db` no formato antigo, chamar `fluxoCore`, comparar o antes e o depois e gravar as diferenças.
3. Trocar `window.FLUXO_API_URL` no `config.js` para a nova URL.

Isso entrega banco e servidor próprios em poucos dias, com o front intacto.

### 3.2 Caminho definitivo

Depois de estável, quebrar o `fluxoCore` em serviços por entidade e trocar o contrato por REST:

- `GET /clientes`, `POST /clientes`, `PATCH /clientes/:id`
- `GET /clientes/:id/campanhas`, `POST /campanhas`, `PATCH /campanhas/:id`, `POST /campanhas/:id/aprovar`
- `POST /posts`, `POST /posts/:id/aprovar`, `POST /posts/:id/ajuste`
- `POST /pedidos`, `POST /pedidos/:id/mensagens`
- `POST /arquivos/presign`, `POST /arquivos/:id/concluir`
- `POST /reunioes`, `POST /reunioes/:id/confirmar`

### 3.3 O que corrigir ao portar

- **Regras duplicadas:** o front valida algumas coisas que a API não valida (prazo no passado, campanha duplicada no mês, valores negativos na condição). Levar tudo para a API.
- **Concorrência:** hoje um `LockService` global serializa tudo. No Postgres, usar transação por requisição e `select ... for update` na entidade alterada.
- **Hora dos eventos:** gravar `timestamptz`. A linha do tempo e os tempos médios do Resumo do mês passam a ser exatos.
- **ClickUp:** hoje a sincronização roda dentro da requisição e atrasa a resposta. Mover para a fila (etapa 6).
- **Testes:** o `fluxoCore` é puro, então dá para cobrir os fluxos com testes de unidade simples. Cobrir no mínimo: condição enviada, aprovação de criativos fechando a campanha, pedido aberto pela Fluxo, reunião nos três estados.

**Pronto quando:** o front atual funciona apontando para a nova API e os testes dos fluxos principais passam.

## 4. Etapa 3: login

### 4.1 Time da Fluxo

- E-mail e senha, com hash `argon2id`. Alternativa mais simples de manter: "Entrar com Google" restrito ao domínio da agência.
- Sessão em cookie `HttpOnly`, `Secure`, `SameSite=Lax`, com validade de 30 dias e renovação. Não guardar token em `localStorage`.
- Papéis: `admin` (gerencia usuários, integrações e arquivamento) e `equipe`.
- Limite de tentativas por IP e por e-mail.
- Com login, o campo "Responsável" vira `clientes.responsavel_id` e a tela inicial ganha o filtro "Minhas tarefas" de verdade.

### 4.2 Cliente

O cliente de academia tem resistência a senha, e isso foi o motivo de sair do Trello. Recomendação:

- **Link mágico:** o cliente informa o WhatsApp ou o e-mail cadastrado e recebe um link de uso único, válido por 15 minutos. A sessão criada dura 60 dias no aparelho.
- **Vários usuários por cliente** (`cliente_usuarios`): dono, gerente, recepção, cada um com seu acesso e com `pode_aprovar` próprio. Resolve de vez o registro de quem aprovou.
- Guardar só o **hash** do token do link, nunca o token.
- Manter por um tempo a rota antiga `?c=<token>`: ela identifica o cliente e redireciona para a tela de entrada, para não quebrar links já enviados.

### 4.3 Autorização

Toda consulta de cliente filtra por `cliente_id` vindo da **sessão**, nunca de parâmetro enviado pelo navegador. Vale ativar Row Level Security no Postgres como segunda barreira.

**Pronto quando:** não existe mais senha compartilhada, cada evento tem `usuario_id` e um cliente não consegue ler dados de outro trocando ids na requisição.

## 5. Etapa 4: envio de imagens e vídeos para aprovação

Hoje a Fluxo cola link do Drive, e a prévia depende de o arquivo estar público. O alvo é envio direto, com prévia fiel.

### 5.1 Fluxo de envio

1. O front pede `POST /arquivos/presign` com nome, tipo e tamanho.
2. A API valida (tipo permitido e limite) e devolve uma URL pré-assinada do armazenamento.
3. O navegador envia o arquivo **direto para o armazenamento**. Para vídeo, usar envio em partes (multipart) com retomada.
4. O front chama `POST /arquivos/:id/concluir`. A API confirma o objeto e enfileira o processamento.
5. Um worker gera miniatura (`sharp` para imagem, `ffmpeg` para vídeo), lê dimensões e duração e marca `status = 'pronto'`.

### 5.2 Limites sugeridos

| Tipo | Formatos | Limite |
| --- | --- | --- |
| Imagem | JPG, PNG, WEBP | 15 MB |
| Vídeo | MP4, MOV | 500 MB |
| Documento (pedidos) | PDF | 20 MB |

Validar o tipo pelo conteúdo do arquivo, não só pela extensão.

### 5.3 Entrega e segurança

- Bucket privado. O painel mostra os arquivos por URL assinada de curta duração.
- Para vídeo, gerar uma versão H.264 de 720p para a prévia e manter o original para download.
- Política de retenção: apagar originais de posts publicados há mais de 12 meses, se o armazenamento pesar.

### 5.4 O que isso destrava no produto

- Prévia por plataforma (Feed, Stories e Reels, TikTok) com a proporção real do arquivo.
- Comentário por imagem do carrossel: tabela `comentarios` com `versao_id`, `arquivo_id` e, opcionalmente, posição x e y.
- Anexo em pedidos (o cliente manda as fotos direto, sem link).
- Comparar versão 1 e versão 2 lado a lado.

**Pronto quando:** a Fluxo envia um carrossel de 5 imagens e um Reels de 200 MB pelo painel e o cliente aprova vendo a prévia, sem nenhum link externo.

## 6. Etapa 5: WhatsApp pela API oficial

Objetivo: o cliente ser avisado sozinho quando houver algo para ele, e a Fluxo quando ele responder.

### 6.1 Dois caminhos

- **Pelo chat da Fluxo:** se a plataforma do chat tiver API de envio, é o caminho mais curto, porque o número e os modelos já existem. Verificar com o fornecedor se há endpoint de envio de modelo e de webhook de status.
- **Direto na Cloud API da Meta:** independe do fornecedor. É o que está descrito abaixo.

### 6.2 Preparação na Meta

1. No Gerenciador de Negócios da Fluxo, ter uma conta do WhatsApp Business (WABA) e um número **dedicado ao painel**. Um número não pode estar ao mesmo tempo no aplicativo comum e na API.
2. Criar um app em developers.facebook.com com o produto WhatsApp.
3. Criar um **usuário do sistema** no Gerenciador de Negócios, dar acesso ao app e à WABA e gerar um token permanente com as permissões `whatsapp_business_messaging` e `whatsapp_business_management`.
4. Guardar em variável de ambiente: token, `PHONE_NUMBER_ID`, `WABA_ID` e o segredo do app.
5. Concluir a verificação da empresa, que aumenta os limites de envio.

### 6.3 Regras que definem o desenho

- Fora da janela de atendimento de 24 horas (contada da última mensagem do usuário), só é permitido enviar **modelo aprovado** (template). Quase todos os avisos do painel caem nesse caso.
- A cobrança é **por mensagem de modelo entregue**, modelo adotado pela Meta em 1º de julho de 2025, e o preço varia por categoria e por país. Houve ajustes de preço previstos para agosto e outubro de 2026: confira a tabela atual antes de estimar custo.
- Os avisos do painel são da categoria **utilidade**. Não colocar texto promocional neles, ou a Meta reclassifica como marketing, que é mais caro.
- É obrigatório ter o **consentimento** (opt-in) do destinatário. Registrar no cadastro do usuário do cliente: quem autorizou, quando e por onde.

Documentação oficial:
- Visão geral e preços: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- Modelos: https://developers.facebook.com/documentation/business-messaging/whatsapp/reference/whatsapp-business-account/template-api

### 6.4 Modelos a cadastrar (categoria utilidade, idioma pt_BR)

| Nome | Texto sugerido | Variáveis |
| --- | --- | --- |
| `painel_condicao_pendente` | Olá, {{1}}. A campanha de {{2}} da {{3}} está esperando a condição comercial. O prazo é {{4}}. | nome, mês, unidade, prazo |
| `painel_criativos_para_aprovar` | Olá, {{1}}. Os criativos da campanha de {{2}} estão prontos para a sua aprovação. | nome, mês |
| `painel_posts_para_aprovar` | Olá, {{1}}. Há {{2}} posts esperando a sua aprovação no painel da Fluxo. | nome, quantidade |
| `painel_pedido_resposta` | Olá, {{1}}. A Fluxo respondeu o seu pedido "{{2}}". | nome, título |
| `painel_reuniao_proposta` | Olá, {{1}}. A Fluxo propôs a reunião de resultados para {{2}}. Confirme pelo painel. | nome, data e hora |
| `painel_lembrete_prazo` | Olá, {{1}}. Faltam {{2}} dias para o prazo da campanha de {{3}}. | nome, dias, mês |
| `painel_acesso` | Seu link de acesso ao painel da Fluxo. Ele vale por 15 minutos. | (botão com URL dinâmica) |

Cada modelo leva um botão de URL com sufixo dinâmico que abre o painel direto no item. O front já aceita endereço por aba (`#/campanhas`, `#/posts`) e por campanha (`#c-<id>`).

### 6.5 Envio

```
POST https://graph.facebook.com/<VERSAO>/<PHONE_NUMBER_ID>/messages
Authorization: Bearer <TOKEN>

{
  "messaging_product": "whatsapp",
  "to": "5511999999999",
  "type": "template",
  "template": {
    "name": "painel_posts_para_aprovar",
    "language": { "code": "pt_BR" },
    "components": [
      { "type": "body", "parameters": [
        { "type": "text", "text": "Ana" },
        { "type": "text", "text": "3" }
      ]}
    ]
  }
}
```

Usar a versão vigente da Graph API e fixá-la em configuração, porque as versões expiram.

### 6.6 Webhook

1. Expor `GET /webhooks/whatsapp` para a verificação (`hub.challenge`) e `POST /webhooks/whatsapp` para os eventos.
2. Validar o cabeçalho `X-Hub-Signature-256` com o segredo do app em toda requisição.
3. Tratar status `sent`, `delivered`, `read` e `failed`, gravando em uma tabela `notificacoes` (destinatário, modelo, entidade, status, erro).
4. Tratar mensagens recebidas: no mínimo, responder que o atendimento é pelo painel ou encaminhar para o chat da Fluxo.

### 6.7 Regras de disparo (para não virar spam)

- Um aviso por evento, nunca um por item: 5 posts enviados em sequência geram **um** aviso depois de 10 minutos sem novidade.
- Lembrete de prazo: 3 dias antes, 1 dia antes e no dia do vencimento. Parar assim que o cliente responder.
- Janela de envio: dias úteis, das 9h às 18h, no fuso do cliente.
- Preferência por usuário do cliente: quais avisos quer receber.
- Para a equipe da Fluxo, avisar no ClickUp ou em um grupo interno, não no número de clientes.

**Pronto quando:** enviar um post para aprovação faz o cliente receber o aviso no WhatsApp com o botão que abre direto o post, e o status de entrega aparece no painel.

## 7. Etapa 6: fila, ClickUp e rotinas

- **Fila:** todo efeito externo (WhatsApp, ClickUp, e-mail, processamento de mídia) vira tarefa com nova tentativa e registro de erro.
- **ClickUp:** hoje é só de ida (painel para ClickUp), com token e lista nas Propriedades do script. Levar o token para variável de ambiente e, se o time quiser, registrar um webhook do ClickUp para refletir no painel a mudança de status feita lá. O mapeamento atual é: `a fazer` para o que está com a Fluxo no início, `em andamento` no meio, `concluído` só em campanha no ar, pedido concluído e post publicado.
- **Rotinas agendadas:** resumo diário às 8h (hoje a função `resumoDiario`), lembretes de prazo e limpeza de links mágicos vencidos.

## 8. Etapa 7: resultados de anúncio

O Resumo do mês atual mostra o trabalho entregue, não o desempenho. Para fechar:

- Guardar em `clientes` o id da conta de anúncios do Meta de cada cliente.
- Rotina diária lendo a API de Marketing do Meta (investimento, alcance, leads, custo por lead) por campanha, gravando em `metricas_diarias`.
- Cruzar com o projeto de atribuição do chat com o EVO para chegar em matrículas por campanha.
- Exibir no Resumo do mês e usar como pauta automática da reunião de resultados.

## 9. Etapa 8: publicação na VPS

1. VPS com 2 vCPU e 4 GB já atende. Sistema atualizado, firewall liberando só 80 e 443, acesso por chave SSH.
2. `docker-compose.yml` com api, worker, postgres, redis (se usado), proxy e, se for o caso, minio.
3. Segredos em arquivo `.env` fora do repositório.
4. Backup: `pg_dump` diário enviado para armazenamento externo, com retenção de 30 dias. **Testar a restauração** antes de migrar clientes.
5. Monitoramento: verificação de disponibilidade externa e registro de erros (Sentry ou equivalente).
6. Publicação automática por GitHub Actions a cada merge na `main`, substituindo o envio manual ao Netlify.
7. Ambiente de homologação separado, com cópia anonimizada dos dados.

## 10. Virada

1. Congelar alterações no painel antigo por uma tarde.
2. Rodar a importação final.
3. Trocar o `config.js` do Netlify para apontar para a nova API, ou publicar o front novo no domínio próprio.
4. Manter o Netlify redirecionando `?c=<token>` para o domínio novo por 60 dias.
5. Deixar a planilha como somente leitura e guardar uma cópia.

## 11. LGPD e segurança

- O painel guarda nome e telefone de pessoas dos clientes e, na ficha, dados comerciais. Definir a Fluxo como operadora, registrar a finalidade e ter um canal para exclusão.
- A ficha não deve receber senhas. Manter o aviso "só links, nunca senhas" e, se possível, bloquear o campo quando detectar padrão de senha.
- Registro de acesso por usuário.
- Cabeçalhos de segurança no proxy (CSP, HSTS, X-Frame-Options).

## 12. Tudo o que está faltando, em uma lista

Ordenado pelo impacto para o cliente e para a operação.

| # | Item | Depende de |
| --- | --- | --- |
| 1 | Aviso automático ao cliente no WhatsApp | Etapas 2 e 5 |
| 2 | Login por pessoa, com registro de quem aprovou | Etapa 3 |
| 3 | Envio de imagem e vídeo com prévia por plataforma | Etapa 4 |
| 4 | Velocidade (ações em menos de 300 ms) | Etapas 1 e 2 |
| 5 | Anexo em pedidos | Etapa 4 |
| 6 | Comentário por imagem do carrossel | Etapa 4 |
| 7 | Resultados de anúncio no Resumo do mês | Etapa 7 |
| 8 | Filtro "Minhas tarefas" por usuário logado | Etapa 3 |
| 9 | Verba de mídia por campanha, aprovada pelo cliente | Nenhuma, é regra nova |
| 10 | Termômetro de satisfação mensal na Saúde da carteira | Nenhuma, é regra nova |
| 11 | Reunião de resultados integrada à agenda do Google e ao ClickUp | Etapa 6 |
| 12 | Condição por campos também quando a Fluxo edita a condição definida pelo cliente | Nenhuma |
| 13 | Hora exata no histórico | Etapa 1 |
| 14 | Sincronização do ClickUp de volta para o painel | Etapa 6 |
| 15 | Testes automatizados e publicação automática | Etapas 2 e 8 |

## 13. Sequência sugerida

| Entrega | Conteúdo | Resultado para o usuário |
| --- | --- | --- |
| 1 | Etapas 1, 2 (caminho rápido) e 8 | Mesmo painel, rápido e estável |
| 2 | Etapa 3 | Login e autoria real |
| 3 | Etapa 5 | Avisos automáticos no WhatsApp |
| 4 | Etapa 4 | Envio de arquivo e prévia fiel |
| 5 | Etapas 6 e 7 | ClickUp nos dois sentidos e resultados |
