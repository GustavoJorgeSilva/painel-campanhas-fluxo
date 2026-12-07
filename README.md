# Painel de Campanhas Fluxo

Painel que substitui o Trello no relacionamento da Fluxo Digital & Tech com os clientes: campanhas, criativos, posts, pedidos, ficha da unidade, reunião de resultados e resumo do mês. Esta é a **versão de teste**, feita para validar o fluxo antes da migração para infraestrutura própria.

O roteiro completo da migração está em [`MIGRACAO.md`](MIGRACAO.md).

## Como a versão de teste funciona

| Parte | Onde roda | Arquivo |
| --- | --- | --- |
| Site (uma página só, sem framework) | Netlify, publicação manual por arrastar arquivo | `index.html` e `config.js` |
| API | Google Apps Script publicado como App da Web | `Code.gs` |
| Banco de dados | Planilha Google, uma aba por tabela | criada pela função `setup` |
| Integração | ClickUp (uma tarefa por campanha, pedido e post) | dentro do `Code.gs` |

- O site chama a API com `POST` em texto, enviando `{acao, dados}`.
- A Fluxo entra com uma senha única (`SENHA_ADMIN` no `Code.gs`). O cliente entra por link individual, `?c=<token>`, sem senha.
- Toda a regra de negócio está em uma função pura, `fluxoCore(db, env, acao, p)`. Ela existe **idêntica** no `index.html` (para o modo demonstração) e no `Code.gs` (produção). Qualquer alteração de regra precisa ser feita nos dois lugares.
- Abrir o `index.html` com `config.js` vazio liga o **modo demonstração**: os dados ficam só no navegador (localStorage). É a forma mais rápida de testar uma mudança.

## Como publicar uma alteração hoje

1. **Site:** arrastar `index.html` e `config.js` para a área de deploy do projeto no Netlify. O plano gratuito permite 20 publicações por ciclo (300 créditos, 15 por publicação). Em 07/12/2026 o limite do ciclo foi atingido; ele renova em 26/12/2026.
2. **API:** colar o `Code.gs` no editor do Apps Script da planilha, manter a linha `var SENHA_ADMIN` com a senha real, salvar e publicar em Implantar > Gerenciar implantações > Editar > Nova versão. A URL `/exec` não muda.
3. Se o `Code.gs` passar a usar um serviço novo do Google, rodar a função `setup` uma vez pelo editor para autorizar antes de publicar.

## Estado em 07/12/2026

- API publicada: versão 17 do Apps Script, igual ao `Code.gs` deste repositório.
- Site publicado: versão anterior à deste repositório. O `index.html` daqui já tem dados do cliente (renomear, trocar link, arquivar), responsável, resumo do mês, linha do tempo, saúde da carteira e versões de criativo e post. Falta só publicar.

## Segredos

- A senha real e a chave do ClickUp **não estão neste repositório**. A senha fica só no script publicado; a chave do ClickUp fica nas Propriedades do script.
- `config.js` contém apenas a URL pública da API.

## Limites conhecidos da versão de teste

- Sem login por pessoa: uma senha para toda a Fluxo e um link por cliente.
- Cada ação lê e regrava abas inteiras da planilha: de 3 a 5 segundos por ação, com travamentos ocasionais.
- Mídia só por link (Drive ou imagem pública). Não há envio de arquivo.
- Nenhum aviso automático ao cliente.
- O histórico guarda só a data, sem hora.
