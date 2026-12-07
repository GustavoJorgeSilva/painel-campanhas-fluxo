/**
 * Painel de Campanhas Fluxo - API na planilha Google
 *
 * 1. Troque a senha abaixo.
 * 2. Rode a função "setup" uma vez (cria as abas).
 * 3. Implantar > Nova implantação > App da Web
 *    Executar como: Eu | Quem pode acessar: Qualquer pessoa
 * 4. Copie a URL que termina em /exec e cole no arquivo config.js do site.
 */
var SENHA_ADMIN = "troque-esta-senha";

var ABAS = {
  clientes: ["id", "nome", "token", "criado", "briefing"],
  campanhas: ["id", "cliente_id", "mes", "tema", "oferta", "pratica", "ini", "fim", "prazo", "canais", "status", "sug_oferta", "sug_pratica", "clickup_id", "cond", "sug_cond"],
  historico: ["campanha_id", "data", "autor", "texto"],
  criativos: ["id", "campanha_id", "titulo", "link", "status", "obs", "criado", "versoes"],
  pedidos: ["id", "cliente_id", "titulo", "detalhe", "tipo", "prazo", "status", "criado", "clickup_id"],
  posts: ["id", "cliente_id", "data", "formato", "titulo", "legenda", "midia", "status", "obs", "criado", "clickup_id", "versoes"],
  modelos: ["id", "nome", "dados"]
};

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(ABAS).forEach(function (nome) {
    var sh = ss.getSheetByName(nome) || ss.insertSheet(nome);
    var head = ABAS[nome];
    sh.getRange(1, 1, sh.getMaxRows(), head.length).setNumberFormat("@");
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight("bold");
    sh.setFrozenRows(1);
  });
}

function ler_(nome) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
  var head = ABAS[nome], out = [];
  if (!sh) return out;
  var n = sh.getLastRow();
  if (n < 2) return out;
  var vals = sh.getRange(2, 1, n - 1, head.length).getDisplayValues();
  vals.forEach(function (lin) {
    if (!lin[0]) return;
    var o = {};
    head.forEach(function (k, i) { o[k] = lin[i]; });
    out.push(o);
  });
  return out;
}

function gravar_(nome, linhas) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(nome) || ss.insertSheet(nome);
  var head = ABAS[nome];
  sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight("bold");
  var n = sh.getLastRow();
  if (n > 1) sh.getRange(2, 1, n - 1, head.length).clearContent();
  if (!linhas.length) return;
  var m = linhas.map(function (o) { return head.map(function (k) { return o[k] == null ? "" : String(o[k]); }); });
  sh.getRange(2, 1, m.length, head.length).setNumberFormat("@").setValues(m);
}

function doPost(e) {
  var out, lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var req = JSON.parse(e.postData.contents);
    var db = {}, antes = {};
    Object.keys(ABAS).forEach(function (n) { db[n] = ler_(n); antes[n] = JSON.stringify(db[n]); });
    var env = {
      hoje: Utilities.formatDate(new Date(), "America/Sao_Paulo", "yyyy-MM-dd"),
      uid: function () { return Utilities.getUuid().replace(/-/g, ""); },
      senha: SENHA_ADMIN,
      demo: false
    };
    var acao = String(req.acao || ""), nHist = db.historico.length, ehAdmin = acao.indexOf("admin.") === 0;
    var ckExc = "";
    if (acao === "admin.excluirCampanha") db.campanhas.forEach(function (x) { if (x.id === (req.dados || {}).id) ckExc = x.clickup_id || ""; });
    if (acao.indexOf("admin.clickup") === 0) {
      out = fluxoCore(db, env, "admin.tudo", req.dados);
      if (!out.erro) { var ce = clickupConfig_(acao, req.dados || {}); if (ce) out = {erro: ce}; }
    } else {
      out = fluxoCore(db, env, acao, req.dados);
    }
    if (!out.erro) {
      var avisoCk = clickupSync_(db, db.historico.slice(nHist));
      if (avisoCk && ehAdmin) out.clickup_erro = avisoCk;
      if (ckExc && clickupInfo_().conectado) {
        try { clickup_("post", "/task/" + ckExc + "/comment", {comment_text: "Fluxo: Campanha excluída do painel.", notify_all: false}); } catch (e3) {}
      }
      Object.keys(ABAS).forEach(function (n) { if (JSON.stringify(db[n]) !== antes[n]) gravar_(n, db[n]); });
      if (ehAdmin) out.clickup = clickupInfo_();
      if (CK_LISTAS) out.clickup_listas = CK_LISTAS;
    }
  } catch (err) {
    out = {erro: "Erro na planilha: " + err.message};
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ===== ClickUp: a chave fica nas propriedades do script, nunca no site ===== */
var MESES_CK = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
var STATUS_CK = {definir: "Proposta a enviar", condicao: "Cliente define a condição", aprovar: "Aguarda cliente", aprovada: "Aprovada",
  no_ar: "No ar", criativos: "Fase de criativos", ajuste: "Cliente pediu ajuste", revisar: "Confirmar alteração do cliente"};

function clickupInfo_() {
  var p = PropertiesService.getScriptProperties();
  var lista = p.getProperty("CLICKUP_LIST") || "";
  var chave = !!p.getProperty("CLICKUP_TOKEN");
  return {conectado: chave && !!lista, tem_chave: chave, lista: lista, lista_nome: p.getProperty("CLICKUP_LIST_NOME") || ""};
}

function clickup_(metodo, caminho, corpo, token) {
  var op = {method: metodo, muteHttpExceptions: true, contentType: "application/json",
    headers: {Authorization: token || PropertiesService.getScriptProperties().getProperty("CLICKUP_TOKEN")}};
  if (corpo) op.payload = JSON.stringify(corpo);
  var r = UrlFetchApp.fetch("https://api.clickup.com/api/v2" + caminho, op);
  var cod = r.getResponseCode(), j = {};
  try { j = JSON.parse(r.getContentText()); } catch (e) {}
  if (cod < 200 || cod >= 300) throw new Error("o ClickUp respondeu " + cod + (j.err ? " (" + j.err + ")" : ""));
  return j;
}

function clickupConfig_(acao, d) {
  var p = PropertiesService.getScriptProperties();
  if (acao === "admin.clickupDesconectar") {
    p.deleteProperty("CLICKUP_TOKEN"); p.deleteProperty("CLICKUP_LIST"); p.deleteProperty("CLICKUP_LIST_NOME");
    return "";
  }
  var token = String(d.token || "").trim() || p.getProperty("CLICKUP_TOKEN") || "";
  if (acao === "admin.clickupListas") {
    if (!token) return "Informe a chave de API do ClickUp.";
    try { CK_LISTAS = clickupListas_(token); p.setProperty("CLICKUP_TOKEN", token); return ""; }
    catch (e) { return "Não foi possível ler as listas: " + e.message + ". Confira a chave."; }
  }
  if (acao !== "admin.clickupSalvar") return "Ação desconhecida.";
  var bruto = String(d.lista || "").trim(), m = bruto.match(/\/li\/(\d+)/) || bruto.match(/^(\d+)$/);
  if (!token) return "Informe a chave de API do ClickUp.";
  if (!m) return "Informe o ID da lista (só números) ou o link da lista no ClickUp.";
  try {
    var lista = clickup_("get", "/list/" + m[1], null, token);
    p.setProperty("CLICKUP_TOKEN", token); p.setProperty("CLICKUP_LIST", m[1]); p.setProperty("CLICKUP_LIST_NOME", String(lista.name || ""));
    p.deleteProperty("CLICKUP_ST_" + m[1]);
    return "";
  } catch (e) {
    return "Não foi possível conectar: " + e.message + ". Confira a chave e a lista.";
  }
}

var CK_LISTAS = null;

function clickupListas_(token) {
  var out = [], reqs = [], meta = [];
  var times = clickup_("get", "/team", null, token).teams || [];
  times.forEach(function (t) {
    (clickup_("get", "/team/" + t.id + "/space?archived=false", null, token).spaces || []).forEach(function (e) {
      var pre = (times.length > 1 ? t.name + " / " : "") + e.name + " / ";
      ["list", "folder"].forEach(function (tipo) {
        reqs.push({url: "https://api.clickup.com/api/v2/space/" + e.id + "/" + tipo + "?archived=false", method: "get",
          headers: {Authorization: token}, muteHttpExceptions: true});
        meta.push({pre: pre, tipo: tipo});
      });
    });
  });
  if (!reqs.length) return out;
  UrlFetchApp.fetchAll(reqs).forEach(function (r, i) {
    var j = {};
    try { j = JSON.parse(r.getContentText()); } catch (e) {}
    if (meta[i].tipo === "list") {
      (j.lists || []).forEach(function (l) { out.push({id: String(l.id), nome: meta[i].pre + l.name}); });
    } else {
      (j.folders || []).forEach(function (f) {
        (f.lists || []).forEach(function (l) { out.push({id: String(l.id), nome: meta[i].pre + f.name + " / " + l.name}); });
      });
    }
  });
  out.sort(function (a, b) { return a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0; });
  return out;
}

function clickupTarefa_(c, cl, cri) {
  var ST_CRI = {pendente: "aguarda cliente", aprovado: "aprovado", ajuste: "cliente pediu ajuste"};
  cri = cri || [];
  var mes = c.mes ? MESES_CK[+c.mes.slice(5, 7) - 1] + "/" + c.mes.slice(0, 4) : "sem mês";
  var t = {
    name: "Campanha " + mes + " | " + (cl ? cl.nome : "Cliente") + " | " + (c.tema || "Tema a definir"),
    description: ["Cliente: " + (cl ? cl.nome : ""), "Mês: " + mes, "Tema: " + (c.tema || "A definir"),
      "Oferta: " + (c.oferta || "Ainda não definida"), "Como funciona: " + (c.pratica || ""),
      "Vigência: " + (c.ini || "?") + " a " + (c.fim || "?"), "Cliente aprova até: " + (c.prazo || "A definir"),
      "Canais: " + (c.canais || "A definir"), "Status no painel: " + (STATUS_CK[c.status] || c.status), "",
      "Criativos:" + (cri.length ? "" : " nenhum enviado")].concat(cri.map(function (x) {
        return "- " + x.titulo + " (" + (ST_CRI[x.status] || x.status) + "): " + x.link + (x.obs ? " | pedido do cliente: " + x.obs : "");
      }), ["", "Tarefa atualizada automaticamente pelo Painel de Campanhas Fluxo."]).join("\n")
  };
  if (/^\d{4}-\d{2}-\d{2}$/.test(c.ini)) { t.due_date = new Date(c.ini + "T12:00:00-03:00").getTime(); t.due_date_time = false; }
  return t;
}

function clickupPost_(x, cl) {
  var ST = {pendente: "Aguardando aprovação do cliente", ajuste: "Cliente pediu ajuste", aprovado: "Aprovado, falta publicar", publicado: "Publicado"};
  var dia = x.data ? x.data.slice(8, 10) + "/" + x.data.slice(5, 7) : "sem data";
  var t = {name: "Post " + dia + " | " + (cl ? cl.nome : "Cliente") + " | " + (x.titulo || x.formato),
    description: ["Cliente: " + (cl ? cl.nome : ""), "Data de publicação: " + dia, "Formato: " + x.formato, "Tema: " + (x.titulo || ""),
      "Status no painel: " + (ST[x.status] || x.status) + (x.obs ? " (" + x.obs + ")" : ""), "", "Legenda:", x.legenda || "", "", "Mídias:", x.midia || "nenhuma", "",
      "Tarefa atualizada automaticamente pelo Painel de Campanhas Fluxo."].join("\n")};
  if (/^\d{4}-\d{2}-\d{2}$/.test(x.data)) { t.due_date = new Date(x.data + "T12:00:00-03:00").getTime(); t.due_date_time = false; }
  return t;
}

function clickupPedido_(x, cl) {
  var ST = {aberto: "Novo, com a Fluxo", andamento: "Em andamento", cliente: "Aguardando o cliente", concluido: "Concluído"};
  var t = {name: "Pedido | " + (cl ? cl.nome : "Cliente") + " | " + x.titulo,
    description: ["Cliente: " + (cl ? cl.nome : ""), "Tipo: " + x.tipo, "Pedido: " + x.titulo, "Detalhes: " + (x.detalhe || ""),
      "Para quando: " + (x.prazo || "sem data"), "Status no painel: " + (ST[x.status] || x.status), "",
      "Tarefa atualizada automaticamente pelo Painel de Campanhas Fluxo."].join("\n")};
  if (/^\d{4}-\d{2}-\d{2}$/.test(x.prazo)) { t.due_date = new Date(x.prazo + "T12:00:00-03:00").getTime(); t.due_date_time = false; }
  return t;
}

function clickupStatus_(info, st) {
  var p = PropertiesService.getScriptProperties(), chave = "CLICKUP_ST_" + info.lista, mapa = null;
  try { mapa = JSON.parse(p.getProperty(chave) || "null"); } catch (e) {}
  if (!mapa) {
    var sts = clickup_("get", "/list/" + info.lista).statuses || [];
    var norm = function (t) { return String(t || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]/g, "").trim(); };
    var acha = function (nome, tipos) {
      var i;
      for (i = 0; i < sts.length; i++) if (norm(sts[i].status) === nome) return sts[i].status;
      for (i = 0; i < sts.length; i++) if (tipos.indexOf(sts[i].type) >= 0) return sts[i].status;
      return "";
    };
    mapa = {todo: acha("a fazer", ["open"]), doing: acha("em andamento", ["custom"]), done: acha("concluido", ["done", "closed"])};
    p.setProperty(chave, JSON.stringify(mapa));
  }
  return mapa[(st === "definir" || st === "aberto") ? "todo" : (st === "no_ar" || st === "concluido" || st === "publicado") ? "done" : "doing"] || "";
}

function clickupSync_(db, novos) {
  if (!novos.length) return "";
  var info = clickupInfo_();
  if (!info.conectado) return "";
  try {
    var feitos = {};
    novos.forEach(function (l) {
      var c = null, cl = null;
      db.campanhas.forEach(function (x) { if (x.id === l.campanha_id) c = x; });
      var ehPedido = false;
      if (!c) (db.pedidos || []).forEach(function (x) { if (x.id === l.campanha_id) { c = x; ehPedido = true; } });
      var ehPost = false;
      if (!c) (db.posts || []).forEach(function (x) { if (x.id === l.campanha_id) { c = x; ehPost = true; } });
      if (!c) return;
      db.clientes.forEach(function (x) { if (x.id === c.cliente_id) cl = x; });
      if (!feitos[c.id]) {
        var corpo = ehPost ? clickupPost_(c, cl) : ehPedido ? clickupPedido_(c, cl) : clickupTarefa_(c, cl, db.criativos.filter(function (x) { return x.campanha_id === c.id; })), ok = false;
        if (c.clickup_id) { try { clickup_("put", "/task/" + c.clickup_id, corpo); ok = true; } catch (e) {} }
        if (!ok) c.clickup_id = String(clickup_("post", "/list/" + info.lista + "/task", corpo).id || "");
        try { var nomeSt = clickupStatus_(info, c.status); if (nomeSt && c.clickup_id) clickup_("put", "/task/" + c.clickup_id, {status: nomeSt}); } catch (e2) {}
        feitos[c.id] = 1;
      }
      if (c.clickup_id) clickup_("post", "/task/" + c.clickup_id + "/comment", {comment_text: l.autor + ": " + l.texto, notify_all: false});
    });
    return "";
  } catch (e) {
    return "Salvo no painel, mas o ClickUp não foi atualizado: " + e.message + ".";
  }
}

/* ===== Resumo diário para a Fluxo, publicado em uma tarefa fixa do ClickUp ===== */
function resumoTexto_(db, hoje, em2) {
  var nome = {}, g = {atr: [], prazo: [], fluxo: [], cri: [], ped: [], pedc: []};
  var d = function (iso) { return iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : ""; };
  db.clientes.forEach(function (c) { nome[c.id] = c.nome; });
  var arq = {}, ativo = function (x) { return !arq[x.cliente_id]; };
  db.clientes.forEach(function (c) { try { if ((JSON.parse(c.briefing || "{}") || {})._arq) arq[c.id] = 1; } catch (e) {} });
  db = {clientes: db.clientes, criativos: db.criativos, campanhas: db.campanhas.filter(ativo), posts: (db.posts || []).filter(ativo), pedidos: (db.pedidos || []).filter(ativo)};
  db.campanhas.forEach(function (c) {
    var rot = (nome[c.cliente_id] || "Cliente") + " | " + (c.mes ? MESES_CK[+c.mes.slice(5, 7) - 1] + "/" + c.mes.slice(0, 4) : "sem mês") + " | " + (c.tema || "Tema a definir");
    var espera = c.status === "aprovar" || c.status === "condicao";
    if (espera && c.prazo && c.prazo < hoje) g.atr.push(rot + " (venceu em " + d(c.prazo) + ")");
    else if (espera && c.prazo && c.prazo <= em2) g.prazo.push(rot + " (vence em " + d(c.prazo) + ")");
    if (c.status === "definir" || c.status === "ajuste" || c.status === "revisar") g.fluxo.push(rot + " (" + STATUS_CK[c.status] + ")");
    var pend = 0, aj = 0;
    (db.criativos || []).forEach(function (k) { if (k.campanha_id === c.id) { if (k.status === "pendente") pend++; if (k.status === "ajuste") aj++; } });
    if (c.status === "criativos" && !pend) g.fluxo.push(rot + " (enviar ou refazer criativos)");
    if (c.status === "aprovada") g.fluxo.push(rot + " (aprovada, falta subir" + (c.ini ? ", início em " + d(c.ini) : "") + ")");
    if (pend || aj) g.cri.push(rot + " (" + (pend ? pend + " aguardando o cliente" : "") + (pend && aj ? ", " : "") + (aj ? aj + " com ajuste pedido" : "") + ")");
  });
  var pc = {};
  (db.posts || []).forEach(function (x) {
    var rot = (nome[x.cliente_id] || "Cliente") + " | post de " + d(x.data) + (x.titulo ? " | " + x.titulo : "");
    if (x.status === "ajuste") g.fluxo.push(rot + " (cliente pediu ajuste)");
    if (x.status === "aprovado" && x.data <= hoje) g.fluxo.push(rot + " (aprovado, falta publicar)");
    if (x.status === "pendente") pc[x.cliente_id] = (pc[x.cliente_id] || 0) + 1;
  });
  Object.keys(pc).forEach(function (id) { g.cri.push((nome[id] || "Cliente") + " | " + pc[id] + (pc[id] === 1 ? " post aguardando aprovação" : " posts aguardando aprovação")); });
  (db.pedidos || []).forEach(function (x) {
    var rot = (nome[x.cliente_id] || "Cliente") + " | " + x.titulo;
    if (x.status === "aberto" || x.status === "andamento") g.ped.push(rot + (x.prazo ? " (para " + d(x.prazo) + ")" : ""));
    if (x.status === "cliente") g.pedc.push(rot);
  });
  var out = [];
  [["Cliente atrasado", g.atr], ["Vence em até 2 dias", g.prazo], ["Com a Fluxo", g.fluxo], ["Criativos e posts em aberto", g.cri], ["Pedidos com a Fluxo", g.ped], ["Pedidos aguardando o cliente", g.pedc]].forEach(function (b) {
    if (b[1].length) out.push(b[0] + " (" + b[1].length + "):\n- " + b[1].join("\n- "));
  });
  return out.length ? "Resumo de " + d(hoje) + "\n\n" + out.join("\n\n") : "";
}

function resumoDiario() {
  var info = clickupInfo_();
  if (!info.conectado) return;
  var db = {};
  Object.keys(ABAS).forEach(function (n) { db[n] = ler_(n); });
  var fmt = function (dt) { return Utilities.formatDate(dt, "America/Sao_Paulo", "yyyy-MM-dd"); };
  var txt = resumoTexto_(db, fmt(new Date()), fmt(new Date(Date.now() + 2 * 86400000)));
  if (!txt) return;
  var p = PropertiesService.getScriptProperties(), chave = "CLICKUP_RESUMO_" + info.lista, id = p.getProperty(chave), ok = false;
  var corpo = {name: "Resumo diário do Painel de Campanhas", description: txt};
  if (id) { try { clickup_("put", "/task/" + id, corpo); ok = true; } catch (e) {} }
  if (!ok) { id = String(clickup_("post", "/list/" + info.lista + "/task", corpo).id || ""); p.setProperty(chave, id); }
  if (id) clickup_("post", "/task/" + id + "/comment", {comment_text: txt, notify_all: true});
}

/* Rode esta função uma vez no editor para ligar o resumo diário das 8h. */
function ativarResumoDiario() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "resumoDiario") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("resumoDiario").timeBased().atHour(8).everyDays(1).inTimezone("America/Sao_Paulo").create();
}

function doGet() {
  return ContentService.createTextOutput("Painel de Campanhas Fluxo: API no ar.");
}

/* ===== Regras do painel (o mesmo código roda na planilha e no modo demonstração) ===== */
function fluxoCore(db, env, acao, p) {
  p = p || {};
  db.criativos = db.criativos || [];
  db.campanhas.forEach(function (x) { if (x.status === "definir") x.status = "condicao"; });
  db.pedidos = db.pedidos || [];
  db.posts = db.posts || [];
  db.modelos = db.modelos || [];
  var FICHA = ["q_posts", "q_pedidos", "q_campanhas", "demanda", "contexto", "contas", "planos", "diferenciais", "endereco", "grade", "bio", "destaques", "fixos"];
  var FICHA_CLI = ["contexto", "contas", "planos", "diferenciais", "endereco", "grade"];
  var COMERCIAL = ["oferta", "pratica", "ini", "fim", "cond"];
  var OUTROS = ["mes", "tema", "prazo", "canais", "sug_oferta", "sug_pratica", "sug_cond"];
  var ROT = {mes: "Mês", tema: "Tema", oferta: "Oferta", pratica: "Como funciona", ini: "Início", fim: "Fim",
    prazo: "Prazo de aprovação", canais: "Canais", sug_oferta: "Sugestão de oferta", sug_pratica: "Explicação da sugestão", cond: "Valores da condição", sug_cond: "Valores da sugestão"};
  var STATUS = ["definir", "condicao", "aprovar", "criativos", "aprovada", "no_ar", "ajuste", "revisar"];
  var DATAS = {mes: 1, ini: 1, fim: 1, prazo: 1};

  function s(v) { return v == null ? "" : String(v).trim().replace(/^=+/, ""); }
  function erro(m, extra) { var o = extra || {}; o.erro = m; return o; }
  function log(c, autor, texto) { db.historico.push({campanha_id: c.id, data: env.hoje, autor: autor === "Cliente" && s(p.quem) ? "Cliente (" + s(p.quem).slice(0, 40) + ")" : autor, texto: texto}); }
  function camp(id) { for (var i = 0; i < db.campanhas.length; i++) if (db.campanhas[i].id === id) return db.campanhas[i]; return null; }
  function cliPor(campo, v) { for (var i = 0; i < db.clientes.length; i++) if (db.clientes[i][campo] === v) return db.clientes[i]; return null; }
  function pub(c) {
    var o = {}, k;
    for (k in c) o[k] = c[k];
    o.log = db.historico.filter(function (l) { return l.campanha_id === c.id; })
      .map(function (l) { return {data: l.data, autor: l.autor, texto: l.texto}; });
    o.criativos = db.criativos.filter(function (k) { return k.campanha_id === c.id; })
      .map(function (k) { return {id: k.id, titulo: k.titulo, link: k.link, status: k.status, obs: k.obs, versoes: k.versoes || ""}; });
    return o;
  }
  function doCliente(id) {
    return db.campanhas.filter(function (c) { return c.cliente_id === id; })
      .sort(function (a, b) { return a.mes < b.mes ? -1 : a.mes > b.mes ? 1 : 0; }).map(pub);
  }
  function verCliente(cl) {
    return {ok: true, hoje: env.hoje, cliente: {nome: cl.nome}, posts: postsDe(cl.id, false), pedidos: pedidosDe(cl.id, false), ficha: ficha(cl), campanhas: doCliente(cl.id).map(function (o) { delete o.clickup_id; return o; })};
  }
  function verAdmin() {
    return {ok: true, hoje: env.hoje, clientes: db.clientes.map(function (cl) {
      return {id: cl.id, nome: cl.nome, token: cl.token, posts: postsDe(cl.id, true), pedidos: pedidosDe(cl.id, true), ficha: ficha(cl), campanhas: doCliente(cl.id)};
    }), modelos: db.modelos.map(function (m) { var o = {}; try { o = JSON.parse(m.dados || "{}") || {}; } catch (e) {} o.id = m.id; o.nome = m.nome; return o; })};
  }
  function aplicar(c, campos) {
    var mud = [];
    campos.forEach(function (k) {
      if (p[k] === undefined) return;
      var v = s(p[k]);
      if (DATAS[k] && !v) return;
      if (v !== s(c[k])) { c[k] = v; mud.push(ROT[k]); }
    });
    return mud;
  }
  function slug(t) {
    return t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "cliente";
  }

  function cria(id) { for (var i = 0; i < db.criativos.length; i++) if (db.criativos[i].id === id) return db.criativos[i]; return null; }
  function post(id) { for (var i = 0; i < db.posts.length; i++) if (db.posts[i].id === id) return db.posts[i]; return null; }
  function postsDe(id, interno) {
    return db.posts.filter(function (x) { return x.cliente_id === id; }).sort(function (a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; }).map(function (x) {
      var o = {id: x.id, data: x.data, formato: x.formato, titulo: x.titulo, legenda: x.legenda, midia: x.midia, status: x.status, obs: x.obs, criado: x.criado, versoes: x.versoes || ""};
      if (interno) o.clickup_id = x.clickup_id;
      o.log = db.historico.filter(function (l) { return l.campanha_id === x.id; }).map(function (l) { return {data: l.data, autor: l.autor, texto: l.texto}; });
      return o;
    });
  }
  function midiaOk(v) {
    return String(v == null ? "" : v).split("\n").map(function (l) { return s(l).indexOf(".") > 0 ? linkOk(l) : ""; }).filter(function (u) { return u; }).slice(0, 10).join("\n");
  }
  function ped(id) { for (var i = 0; i < db.pedidos.length; i++) if (db.pedidos[i].id === id) return db.pedidos[i]; return null; }
  function pedidosDe(id, interno) {
    return db.pedidos.filter(function (x) { return x.cliente_id === id; }).map(function (x) {
      var o = {id: x.id, titulo: x.titulo, detalhe: x.detalhe, tipo: x.tipo, prazo: x.prazo, status: x.status, criado: x.criado};
      if (interno) o.clickup_id = x.clickup_id;
      o.log = db.historico.filter(function (l) { return l.campanha_id === x.id; }).map(function (l) { return {data: l.data, autor: l.autor, texto: l.texto}; });
      return o;
    }).reverse();
  }
  function ficha(cl) { var o = {}; try { o = JSON.parse(cl.briefing || "{}") || {}; } catch (e) {} return o; }
  function salvaFicha(cl, chaves) {
    var o = ficha(cl), r = p.respostas || {};
    chaves.forEach(function (ch) { if (r[ch] !== undefined) o[ch] = s(r[ch]).slice(0, 4000); });
    o._em = env.hoje; cl.briefing = JSON.stringify(o);
  }
  function novoPedido(clienteId, status) {
    var x = {id: env.uid(), cliente_id: clienteId, titulo: s(p.titulo).slice(0, 200), detalhe: s(p.detalhe).slice(0, 4000), tipo: s(p.tipo) || "Outro",
      prazo: /^\d{4}-\d{2}-\d{2}$/.test(s(p.prazo)) ? s(p.prazo) : "", status: status, criado: env.hoje, clickup_id: ""};
    db.pedidos.push(x); return x;
  }
  function fecha(c) {
    var cri = db.criativos.filter(function (x) { return x.campanha_id === c.id; });
    if (c.status === "criativos" && cri.length && !cri.some(function (x) { return x.status !== "aprovado"; })) {
      c.status = "aprovada"; log(c, "Painel", "Todos os criativos aprovados. Campanha aprovada");
    }
  }
  function reabre(c) { if (c.status === "aprovada" || c.status === "no_ar") c.status = "criativos"; }
  function linkOk(v) {
    v = s(v);
    if (!v) return "";
    if (!/^https?:\/\//i.test(v)) v = "https://" + v;
    return /^https?:\/\/[^\s"'<>\/:]+\.[^\s"'<>]+$/i.test(v) ? v : "";
  }

  var grupo = String(acao || "").split(".")[0], c, cl, mud, com, k;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s(p.ini)) && /^\d{4}-\d{2}-\d{2}$/.test(s(p.fim)) && s(p.ini) > s(p.fim)) return erro("A data de término precisa ser depois da data de início.");

  if (grupo === "cliente") {
    cl = s(p.token) ? cliPor("token", s(p.token)) : null;
    if (!cl) return erro("Link inválido. Peça um novo link para a Fluxo.");
    if (ficha(cl)._arq) return erro("Este painel está desativado. Fale com a Fluxo.");
    if (acao === "cliente.ver") return verCliente(cl);
    if (acao === "cliente.reuniao") {
      k = ficha(cl);
      if (p.acao === "confirmar") {
        if (k.r_status !== "fluxo") return erro("Não há reunião aguardando a sua confirmação.");
        k.r_status = "ok";
      } else {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s(p.data))) return erro("Escolha o dia da reunião.");
        k.r_data = s(p.data); k.r_hora = s(p.hora).slice(0, 5); k.r_obs = s(p.texto).slice(0, 500); k.r_status = "cliente";
      }
      k.r_quem = s(p.quem).slice(0, 40);
      cl.briefing = JSON.stringify(k); return verCliente(cl);
    }
    if (acao === "cliente.ficha") { salvaFicha(cl, FICHA_CLI); return verCliente(cl); }
    if (acao === "cliente.postAprovar" || acao === "cliente.postAjuste") {
      k = post(p.id);
      if (!k || k.cliente_id !== cl.id) return erro("Post não encontrado.");
      if (k.status !== "pendente") return erro("Este post já foi respondido.");
      if (acao === "cliente.postAprovar") {
        k.status = "aprovado"; k.obs = ""; log(k, "Cliente", "Aprovou o post");
      } else {
        if (!s(p.texto)) return erro("Escreva o que você quer mudar no post.");
        k.status = "ajuste"; k.obs = s(p.texto).slice(0, 2000); log(k, "Cliente", "Pediu ajuste no post: " + k.obs);
      }
      return verCliente(cl);
    }
    if (acao === "cliente.postsAprovarTodos") {
      mud = 0;
      db.posts.forEach(function (x) { if (x.cliente_id === cl.id && x.status === "pendente") { x.status = "aprovado"; x.obs = ""; mud++; log(x, "Cliente", "Aprovou o post"); } });
      if (!mud) return erro("Não há post aguardando aprovação.");
      return verCliente(cl);
    }
    if (acao === "cliente.pedidoNovo") {
      if (!s(p.titulo)) return erro("Escreva o que você precisa.");
      if (db.pedidos.filter(function (x) { return x.cliente_id === cl.id; }).length >= 300) return erro("Limite de pedidos atingido. Fale com a Fluxo.");
      k = novoPedido(cl.id, "aberto"); log(k, "Cliente", "Abriu o pedido: " + k.titulo + (k.detalhe ? "\n" + k.detalhe : ""));
      return verCliente(cl);
    }
    if (acao === "cliente.pedidoMsg") {
      k = ped(p.id);
      if (!k || k.cliente_id !== cl.id) return erro("Pedido não encontrado.");
      if (k.status === "concluido") return erro("Este pedido já foi concluído. Abra um novo pedido.");
      if (p.acao === "concluir") {
        if (k.status !== "cliente") return erro("Este pedido não está aguardando a sua aprovação.");
        k.status = "concluido"; log(k, "Cliente", "Aprovou e concluiu o pedido" + (s(p.texto) ? ": " + s(p.texto) : ""));
      } else {
        if (!s(p.texto)) return erro("Escreva a mensagem.");
        log(k, "Cliente", s(p.texto).slice(0, 4000)); if (k.status === "cliente") k.status = "andamento";
      }
      return verCliente(cl);
    }
    if (acao === "cliente.criarCampanha") {
      if (!/^\d{4}-\d{2}$/.test(s(p.mes))) return erro("Escolha o mês da campanha.");
      if (!s(p.oferta)) return erro("Informe a oferta do mês.");
      if (doCliente(cl.id).length >= 40) return erro("Limite de campanhas atingido. Fale com a Fluxo.");
      c = {id: env.uid(), cliente_id: cl.id, mes: "", tema: "", oferta: "", pratica: "", ini: "", fim: "", prazo: env.hoje,
        canais: "", status: "revisar", sug_oferta: "", sug_pratica: ""};
      aplicar(c, COMERCIAL.concat(["mes", "tema"]));
      db.campanhas.push(c); log(c, "Cliente", "Criou a campanha: " + c.oferta);
      return verCliente(cl);
    }
    if (acao === "cliente.criativosAprovarTodos") {
      c = camp(p.id);
      if (!c || c.cliente_id !== cl.id) return erro("Campanha não encontrada.");
      if (c.status !== "criativos") return erro("Esta campanha não está na fase de criativos.");
      mud = 0;
      db.criativos.forEach(function (x) { if (x.campanha_id === c.id && x.status === "pendente") { x.status = "aprovado"; x.obs = ""; mud++; } });
      if (!mud) return erro("Não há criativo aguardando aprovação.");
      log(c, "Cliente", "Aprovou " + mud + (mud === 1 ? " criativo" : " criativos")); fecha(c);
      return verCliente(cl);
    }
    if (acao === "cliente.criativoAprovar" || acao === "cliente.criativoAjuste") {
      k = cria(p.criativo_id); c = k ? camp(k.campanha_id) : null;
      if (!k || !c || c.cliente_id !== cl.id) return erro("Criativo não encontrado.");
      if (k.status !== "pendente") return erro("Este criativo já foi respondido.");
      if (c.status === "condicao" || c.status === "aprovar") return erro("Defina a condição comercial antes de responder os criativos.");
      if (acao === "cliente.criativoAprovar") {
        k.status = "aprovado"; k.obs = ""; log(c, "Cliente", "Aprovou o criativo: " + k.titulo); fecha(c);
      } else {
        if (!s(p.texto)) return erro("Escreva o que você quer mudar no criativo.");
        k.status = "ajuste"; k.obs = s(p.texto); log(c, "Cliente", "Pediu ajuste no criativo " + k.titulo + ": " + k.obs);
        reabre(c);
      }
      return verCliente(cl);
    }
    c = camp(p.id);
    if (!c || c.cliente_id !== cl.id) return erro("Campanha não encontrada.");
    if (acao === "cliente.aprovar") {
      if (c.status !== "aprovar") return erro("Esta campanha não está aguardando aprovação.");
      c.status = "criativos"; log(c, "Cliente", "Aprovou a condição comercial"); fecha(c);
    } else if (acao === "cliente.ajuste") {
      if (c.status !== "aprovar") return erro("Esta campanha não está aguardando aprovação.");
      if (!s(p.texto)) return erro("Escreva o que você quer mudar.");
      c.status = "ajuste"; log(c, "Cliente", "Pediu ajuste: " + s(p.texto));
    } else if (acao === "cliente.condicao") {
      if (c.status !== "condicao") return erro("Esta campanha já tem condição definida.");
      if (!s(p.oferta)) return erro("Informe a oferta do mês.");
      aplicar(c, COMERCIAL);
      var cri = db.criativos.filter(function (x) { return x.campanha_id === c.id; });
      var mesma = s(c.oferta) === s(c.sug_oferta), comAjuste = cri.some(function (x) { return x.status === "ajuste"; });
      if (!cri.length) {
        c.status = "criativos"; log(c, "Cliente", (mesma ? "Aceitou a sugestão: " : "Definiu a condição comercial: ") + c.oferta);
      } else if (mesma && !comAjuste) {
        c.status = "criativos"; log(c, "Cliente", "Aceitou a sugestão: " + c.oferta);
      } else {
        if (!mesma) cri.forEach(function (x) { x.status = "ajuste"; x.obs = "Refazer com a condição definida pelo cliente"; });
        c.status = "criativos"; log(c, "Cliente", (mesma ? "Aceitou a sugestão: " : "Definiu a condição comercial: ") + c.oferta + (mesma ? "" : ". Criativos precisam ser refeitos"));
      }
    } else if (acao === "cliente.alterar") {
      if (["aprovar", "criativos", "aprovada", "ajuste", "revisar"].indexOf(c.status) < 0) return erro("Esta campanha não pode ser alterada por aqui. Fale com a Fluxo.");
      if (p.oferta !== undefined && !s(p.oferta)) return erro("A oferta não pode ficar vazia.");
      mud = aplicar(c, COMERCIAL);
      if (mud.length) { c.status = "revisar"; log(c, "Cliente", "Alterou: " + mud.join(", ")); }
    } else return erro("Ação desconhecida.");
    return verCliente(cl);
  }

  if (grupo === "admin") {
    if (!env.demo && (!env.senha || s(p.senha) !== env.senha)) return erro("Senha incorreta.", {senha: true});
    if (acao === "admin.tudo") return verAdmin();
    if (acao === "admin.criarCliente") {
      if (!s(p.nome)) return erro("Informe o nome do cliente.");
      db.clientes.push({id: env.uid(), nome: s(p.nome), token: slug(s(p.nome)) + "-" + env.uid().slice(0, 8), criado: env.hoje, briefing: p.novo ? JSON.stringify({_novo: "1"}) : ""});
      return verAdmin();
    }
    if (acao === "admin.postSalvar") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s(p.data))) return erro("Informe a data de publicação.");
      if (!s(p.legenda) && !midiaOk(p.midia)) return erro("Coloque a legenda ou pelo menos um link de mídia.");
      k = p.id ? post(p.id) : null;
      if (p.id && !k) return erro("Post não encontrado.");
      if (!k) {
        if (!cliPor("id", p.cliente_id)) return erro("Cliente não encontrado.");
        k = {id: env.uid(), cliente_id: p.cliente_id, data: "", formato: "", titulo: "", legenda: "", midia: "", status: "pendente", obs: "", criado: env.hoje, clickup_id: ""};
        db.posts.push(k); mud = "Enviou o post para aprovação";
      } else {
        mud = "Atualizou o post e reenviou para aprovação";
        if (k.midia !== midiaOk(p.midia) || k.legenda !== s(p.legenda).slice(0, 4000)) {
          var vp = []; try { vp = JSON.parse(k.versoes || "[]") || []; } catch (e) {}
          vp.push({d: env.hoje, midia: k.midia, legenda: String(k.legenda || "").slice(0, 600), obs: k.obs}); k.versoes = JSON.stringify(vp.slice(-6));
        }
      }
      k.data = s(p.data); k.formato = s(p.formato) || "Post estático"; k.titulo = s(p.titulo).slice(0, 200);
      k.legenda = s(p.legenda).slice(0, 4000); k.midia = midiaOk(p.midia); k.status = "pendente"; k.obs = "";
      log(k, "Fluxo", mud);
      return verAdmin();
    }
    if (acao === "admin.postExcluir" || acao === "admin.postPublicado") {
      k = post(p.id);
      if (!k) return erro("Post não encontrado.");
      if (acao === "admin.postExcluir") {
        db.posts = db.posts.filter(function (x) { return x.id !== k.id; });
        db.historico = db.historico.filter(function (l) { return l.campanha_id !== k.id; });
      } else {
        if (k.status !== "aprovado") return erro("Só dá para marcar como publicado um post aprovado.");
        k.status = "publicado"; log(k, "Fluxo", "Post publicado");
      }
      return verAdmin();
    }
    if (acao === "admin.clienteEditar") {
      cl = cliPor("id", p.cliente_id);
      if (!cl) return erro("Cliente não encontrado.");
      k = ficha(cl);
      if (p.acao === "link") cl.token = slug(cl.nome) + "-" + env.uid().slice(0, 8);
      else if (p.acao === "arquivar") k._arq = "1";
      else if (p.acao === "reativar") delete k._arq;
      else {
        if (p.nome !== undefined) { if (!s(p.nome)) return erro("Informe o nome do cliente."); cl.nome = s(p.nome).slice(0, 120); }
        if (p.resp !== undefined) { if (s(p.resp)) k._resp = s(p.resp).slice(0, 40); else delete k._resp; }
      }
      cl.briefing = JSON.stringify(k); return verAdmin();
    }
    if (acao === "admin.modeloSalvar") {
      c = camp(p.id);
      if (!c) return erro("Campanha não encontrada.");
      if (!s(p.nome)) return erro("Dê um nome ao modelo.");
      if (db.modelos.length >= 60) return erro("Limite de modelos atingido. Exclua algum antes.");
      db.modelos.push({id: env.uid(), nome: s(p.nome).slice(0, 80), dados: JSON.stringify({tema: c.tema, canais: c.canais, sug_oferta: c.oferta || c.sug_oferta, sug_pratica: c.pratica || c.sug_pratica, sug_cond: c.cond || c.sug_cond})});
      return verAdmin();
    }
    if (acao === "admin.modeloExcluir") {
      db.modelos = db.modelos.filter(function (m) { return m.id !== p.id; });
      return verAdmin();
    }
    if (acao === "admin.reuniao") {
      cl = cliPor("id", p.cliente_id);
      if (!cl) return erro("Cliente não encontrado.");
      k = ficha(cl);
      if (p.acao === "cancelar") {
        ["r_data", "r_hora", "r_link", "r_obs", "r_status", "r_quem"].forEach(function (ch) { delete k[ch]; });
      } else if (p.acao === "ata") {
        if (!k.r_data) return erro("Não há reunião para registrar.");
        k.r_hist = (k.r_hist || []).concat([{d: k.r_data, h: k.r_hora || "", p: k.r_obs || "", a: s(p.texto).slice(0, 2000)}]).slice(-12);
        ["r_data", "r_hora", "r_link", "r_obs", "r_status", "r_quem"].forEach(function (ch) { delete k[ch]; });
      } else if (p.acao === "confirmar") {
        if (k.r_status !== "cliente") return erro("Não há pedido de reunião deste cliente.");
        k.r_status = "ok"; if (s(p.link)) k.r_link = s(p.link).slice(0, 300);
      } else {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s(p.data))) return erro("Escolha o dia da reunião.");
        k.r_data = s(p.data); k.r_hora = s(p.hora).slice(0, 5); k.r_link = s(p.link).slice(0, 300); k.r_obs = s(p.texto).slice(0, 500); k.r_status = "fluxo"; k.r_quem = "";
      }
      cl.briefing = JSON.stringify(k); return verAdmin();
    }
    if (acao === "admin.jornadaFim") {
      cl = cliPor("id", p.cliente_id);
      if (!cl) return erro("Cliente não encontrado.");
      k = ficha(cl); delete k._novo; cl.briefing = JSON.stringify(k);
      return verAdmin();
    }
    if (acao === "admin.ficha") {
      cl = cliPor("id", p.cliente_id);
      if (!cl) return erro("Cliente não encontrado.");
      salvaFicha(cl, FICHA); return verAdmin();
    }
    if (acao === "admin.pedidoNovo") {
      if (!cliPor("id", p.cliente_id)) return erro("Cliente não encontrado.");
      if (!s(p.titulo)) return erro("Escreva o pedido.");
      k = novoPedido(p.cliente_id, "cliente"); log(k, "Fluxo", "Pediu ao cliente: " + k.titulo + (k.detalhe ? "\n" + k.detalhe : ""));
      return verAdmin();
    }
    if (acao === "admin.pedidoMsg" || acao === "admin.pedidoExcluir") {
      k = ped(p.id);
      if (!k) return erro("Pedido não encontrado.");
      if (acao === "admin.pedidoExcluir") {
        db.pedidos = db.pedidos.filter(function (x) { return x.id !== k.id; });
        db.historico = db.historico.filter(function (l) { return l.campanha_id !== k.id; });
      } else if (p.acao === "concluir") {
        k.status = "concluido"; log(k, "Fluxo", "Concluiu o pedido" + (s(p.texto) ? ": " + s(p.texto) : ""));
      } else if (p.acao === "reabrir") {
        k.status = "andamento"; log(k, "Fluxo", "Reabriu o pedido");
      } else {
        if (!s(p.texto)) return erro("Escreva a mensagem.");
        log(k, "Fluxo", s(p.texto).slice(0, 4000));
        if (p.acao === "pedir") k.status = "cliente"; else if (k.status === "aberto") k.status = "andamento";
      }
      return verAdmin();
    }
    if (acao === "admin.criarCampanha") {
      if (!cliPor("id", p.cliente_id)) return erro("Cliente não encontrado.");
      if (!/^\d{4}-\d{2}$/.test(s(p.mes))) return erro("Escolha o mês da campanha.");
      c = {id: env.uid(), cliente_id: p.cliente_id, mes: "", tema: "", oferta: "", pratica: "", ini: "", fim: "", prazo: "",
        canais: "", status: "definir", sug_oferta: "", sug_pratica: ""};
      aplicar(c, COMERCIAL.concat(OUTROS));
      c.status = c.oferta ? "aprovar" : "condicao";
      mud = 0;
      String(p.criativos || "").split("\n").forEach(function (lin) {
        var m = s(lin).match(/^(.*?)\s*(\S+)$/), url = m && m[2].indexOf(".") > 0 ? linkOk(m[2]) : "";
        if (!url) return;
        mud++;
        db.criativos.push({id: env.uid(), campanha_id: c.id, titulo: s(m[1]).replace(/[\s|:\-]+$/, "") || "Criativo " + mud, link: url, status: "pendente", obs: "", criado: env.hoje});
      });
      db.campanhas.push(c);
      log(c, "Fluxo", (c.status === "aprovar" ? "Proposta enviada para aprovação" : c.status === "condicao" ? "Pediu a condição ao cliente" + (c.sug_oferta ? ", com sugestão" : "") : "Campanha criada") + (mud ? " com " + mud + (mud === 1 ? " criativo" : " criativos") : ""));
      return verAdmin();
    }
    if (acao === "admin.editarCriativo" || acao === "admin.excluirCriativo") {
      k = cria(p.criativo_id); c = k ? camp(k.campanha_id) : null;
      if (!k || !c) return erro("Criativo não encontrado.");
      if (acao === "admin.excluirCriativo") {
        db.criativos = db.criativos.filter(function (x) { return x.id !== k.id; });
        log(c, "Fluxo", "Removeu o criativo: " + k.titulo); fecha(c);
      } else {
        if (!linkOk(p.link)) return erro("Informe um link válido para o criativo.");
        if (k.link !== linkOk(p.link)) {
          var vc = []; try { vc = JSON.parse(k.versoes || "[]") || []; } catch (e) {}
          vc.push({d: env.hoje, link: k.link, obs: k.obs}); k.versoes = JSON.stringify(vc.slice(-8));
        }
        k.titulo = s(p.titulo) || k.titulo; k.link = linkOk(p.link); k.status = "pendente"; k.obs = "";
        log(c, "Fluxo", "Reenviou o criativo para aprovação: " + k.titulo);
        reabre(c);
      }
      return verAdmin();
    }
    c = camp(p.id);
    if (!c) return erro("Campanha não encontrada.");
    if (acao === "admin.criarCriativo") {
      if (!linkOk(p.link)) return erro("Informe um link válido para o criativo.");
      k = {id: env.uid(), campanha_id: c.id, titulo: s(p.titulo), link: linkOk(p.link), status: "pendente", obs: "", criado: env.hoje};
      if (!k.titulo) k.titulo = "Criativo " + (db.criativos.filter(function (x) { return x.campanha_id === c.id; }).length + 1);
      db.criativos.push(k); log(c, "Fluxo", "Enviou criativo para aprovação: " + k.titulo); reabre(c);
      return verAdmin();
    }
    if (acao === "admin.editarCampanha") {
      var antes = c.status, auto = false;
      com = aplicar(c, COMERCIAL);
      mud = com.concat(aplicar(c, OUTROS));
      if (s(p.status) && STATUS.indexOf(s(p.status)) >= 0) {
        if (s(p.status) !== antes) { c.status = s(p.status); mud.push("Status"); }
      } else if (com.length && c.oferta && antes !== "aprovar" && antes !== "no_ar") {
        c.status = "aprovar"; auto = true;
      } else if (antes === "definir" && !c.oferta && (c.tema || c.sug_oferta)) {
        c.status = "condicao";
      }
      if (mud.length) log(c, "Fluxo", "Editou: " + mud.join(", ") + (auto ? ". Nova aprovação pedida ao cliente" : ""));
      return verAdmin();
    }
    if (acao === "admin.noAr") {
      if (c.status !== "aprovada") return erro("Só dá para marcar no ar uma campanha aprovada.");
      c.status = "no_ar"; log(c, "Fluxo", "Campanha no ar");
      return verAdmin();
    }
    if (acao === "admin.confirmar") {
      if (c.status !== "revisar") return erro("Não há alteração do cliente para confirmar.");
      c.status = "criativos"; log(c, "Fluxo", "Confirmou a alteração do cliente"); fecha(c);
      return verAdmin();
    }
    if (acao === "admin.excluirCampanha") {
      db.campanhas = db.campanhas.filter(function (x) { return x.id !== c.id; });
      db.historico = db.historico.filter(function (l) { return l.campanha_id !== c.id; });
      db.criativos = db.criativos.filter(function (x) { return x.campanha_id !== c.id; });
      return verAdmin();
    }
  }
  return erro("Ação desconhecida.");
}
