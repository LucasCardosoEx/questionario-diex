// =====================================================================
//  ProvEx — lógica do site
//  Todas as regras de verdade ficam no banco (setup.sql). Aqui é só a tela:
//  mesmo que alguém mexa neste arquivo pelo navegador, o banco recusa.
// =====================================================================
"use strict";

const CFG = window.QZ_CONFIG;
// Versão deste código. Precisa ser igual ao versao.json e aos ?v= do index.html.
const VERSAO = "20261208d";
const $ = (s) => document.querySelector(s);
const MAX_TEXTO = 2000;

let sb = null;
let session = null;
let souAdmin = false;
let ocupado = false;
let perfis = {}; // id -> { id, nick, avatar }
let config = null; // { titulo, descricao, cargo, aberto }
let perguntas = []; // na ordem da prova
let minha = null; // a minha prova entregue (ou null)
// só do admin
let gabarito = new Map(); // pergunta_id -> índice certo
let tentativas = []; // todas as provas entregues
let fazendo = []; // quem está fazendo a prova agora (qz_fazendo)
let abaAdmin = lerLocal("qz-aba-admin") || "perguntas";
let filtro = "todas";
let editando = null; // id da pergunta aberta no editor, "nova" ou null
let rascEd = null; // o que está sendo editado (não se perde quando a tela redesenha)
let edSujo = false;
const abertos = new Set(); // provas expandidas na aba Respostas
const notas = new Map(); // recado do professor sendo digitado, por pessoa
let assinatura = "";

// ---------------------------------------------------------------------
//  Guardar coisas no navegador (sem quebrar se estiver bloqueado)
// ---------------------------------------------------------------------
function lerLocal(chave) {
  try {
    return localStorage.getItem(chave);
  } catch {
    return null;
  }
}
function gravarLocal(chave, valor) {
  try {
    if (valor == null) localStorage.removeItem(chave);
    else localStorage.setItem(chave, valor);
  } catch {}
}

// Rascunho das respostas: recarregou a página, nada se perde
function chaveRascunho() {
  return "qz-rascunho-" + (meuId() || "anon");
}
function lerRascunho() {
  try {
    const r = JSON.parse(lerLocal(chaveRascunho()) || "{}");
    return r && typeof r === "object" ? r : {};
  } catch {
    return {};
  }
}
function salvarRascunho(r) {
  gravarLocal(chaveRascunho(), Object.keys(r).length ? JSON.stringify(r) : null);
}

// ---------------------------------------------------------------------
//  Sons (os mesmos do Amigo Oculto, na pasta songs/)
// ---------------------------------------------------------------------
const audios = {};
const VOLUME = 0.28;
const AJUSTE = { confirmar: 1.28, salvar: 1.24, cancelar: 0.53, hover: 0.3, zerou: 1.3, desistiu: 3.07, hl3: 0.55, fase: 1.08 };
// esperarToque: se o navegador bloquear (a pessoa ainda não tocou na página),
// o som toca no primeiro clique/tecla em vez de se perder
function som(nome, esperarToque = false) {
  try {
    let a = audios[nome];
    if (!a) a = audios[nome] = new Audio(`songs/${nome}.mp3`);
    a.currentTime = 0;
    a.volume = Math.min(1, VOLUME * (AJUSTE[nome] || 1));
    const p = a.play();
    if (p)
      p.catch((e) => {
        if (!esperarToque || !e || e.name !== "NotAllowedError") return;
        const tocar = () => {
          document.removeEventListener("pointerdown", tocar, true);
          document.removeEventListener("keydown", tocar, true);
          som(nome);
        };
        document.addEventListener("pointerdown", tocar, true);
        document.addEventListener("keydown", tocar, true);
      });
  } catch {}
}

function confete(qtd = 90) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const cores = ["#ff4f6d", "#e8b44c", "#3ddc84", "#ffffff", "#9b7bff"];
  const box = el("div", "confete");
  for (let i = 0; i < qtd; i++) {
    const c = el("i");
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = cores[i % cores.length];
    c.style.animationDelay = Math.random() * 0.5 + "s";
    c.style.animationDuration = 1.8 + Math.random() * 1.6 + "s";
    c.style.setProperty("--giro", Math.random() * 720 - 360 + "deg");
    c.style.setProperty("--x", Math.random() * 30 - 15 + "vw");
    box.append(c);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}

// ---------------------------------------------------------------------
//  Utilidades de tela (tudo com textContent: nada do usuário vira HTML)
// ---------------------------------------------------------------------
function el(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto != null) e.textContent = texto;
  return e;
}

function botao(texto, classe, acao) {
  const b = el("button", classe, texto);
  b.type = "button";
  if (acao) b.onclick = acao;
  return b;
}

function toast(msg, alerta = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  t.classList.toggle("alerta", alerta);
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4000);
}

function aviso(msg, erro) {
  const a = $("#aviso");
  a.textContent = msg || "";
  a.hidden = !msg;
  a.classList.toggle("err", !!erro);
}

// Janela de confirmação bonita. Devolve true (confirmou) ou false.
function pergunta(titulo, texto, { ok = "Confirmar", perigo = false, icone = "📝" } = {}) {
  const d = $("#janela-pergunta");
  if (d.open) return Promise.resolve(false); // clique duplo não abre outra por cima
  $("#pergunta-titulo").textContent = titulo;
  $("#pergunta-texto").textContent = texto || "";
  $("#pergunta-icone").textContent = icone;
  const sim = $("#pergunta-sim");
  sim.textContent = ok;
  sim.className = perigo ? "primario perigo-forte" : "primario";
  return new Promise((resolve) => {
    const fim = (v) => {
      d.onclose = null;
      if (d.open) d.close();
      if (!v) som("cancelar");
      resolve(v);
    };
    sim.onclick = () => fim(true);
    $("#pergunta-nao").onclick = () => fim(false);
    d.onclose = () => fim(false); // Esc
    d.showModal();
    sim.focus();
  });
}

function perfil(id) {
  return perfis[id] || { id, nick: "Alguém", avatar: null };
}

function avatar(id, classe = "") {
  const p = perfil(id);
  if (p.avatar) {
    const i = el("img", "av " + classe);
    i.src = p.avatar;
    i.alt = "";
    i.title = p.nick;
    i.loading = "lazy";
    i.referrerPolicy = "no-referrer";
    i.onerror = () => i.replaceWith(letra());
    return i;
  }
  return letra();
  function letra() {
    const d = el("span", "av " + classe, (p.nick || "?")[0].toUpperCase());
    d.title = p.nick;
    d.setAttribute("aria-hidden", "true");
    return d;
  }
}

function pessoa(id, classe = "") {
  const box = el("span", "pessoa " + classe);
  box.append(avatar(id, classe.includes("grande") ? "grande" : ""), el("b", null, perfil(id).nick));
  return box;
}

function meuId() {
  return session ? session.user.id : null;
}

function nickDoDiscord(u) {
  const m = u.user_metadata || {};
  return (m.custom_claims && m.custom_claims.global_name) || m.full_name || m.name || m.user_name || "Sem nome";
}

function dataHora(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

// textarea que cresce conforme digita
function autoAltura(t) {
  t.style.height = "auto";
  t.style.height = t.scrollHeight + 2 + "px";
}

// acertos e nota de uma prova com o gabarito atual (o banco faz a mesma conta na correção)
function contar(respostas, notasDisc = {}) {
  let acertos = 0,
    total = 0,
    nota = 0,
    notaMax = 0,
    faltaNota = 0;
  for (const q of perguntas) {
    const pts = Number(q.pontos) || 0;
    if (q.tipo === "discursiva") {
      if (pts <= 0) continue;
      notaMax += pts;
      const n = notasDisc[q.id];
      if (typeof n === "number") nota += Math.min(pts, Math.max(0, n));
      else if (typeof respostas[q.id] === "string") faltaNota++;
      continue;
    }
    if (pts <= 0 || !gabarito.has(q.id)) continue;
    total++;
    notaMax += Number(q.pontos);
    if (respostas[q.id] === gabarito.get(q.id)) {
      acertos++;
      nota += Number(q.pontos);
    }
  }
  return { acertos, total, nota, notaMax, faltaNota };
}

// "1,5" / "10,0"
function num(n) {
  return Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}
function pontosTxt(n) {
  return `${num(n)} ${Number(n) === 1 ? "ponto" : "pontos"}`;
}
// soma dos pontos das questões que valem ponto (objetivas com gabarito e discursivas)
function pontosDaProva() {
  return perguntas.reduce((t, q) => t + (q.vale_ponto ? Number(q.pontos) : 0), 0);
}

// ---------------------------------------------------------------------
//  Imagens das perguntas (pasta pública qz-imagens no Supabase)
// ---------------------------------------------------------------------
const PASTA = "qz-imagens";
// tamanho padrão: o lado maior é reduzido e tudo vira WEBP leve
const TAMANHO = { enunciado: [1280, 960], opcao: [640, 640] };

function urlImg(caminho) {
  return caminho ? `${CFG.supabaseUrl}/storage/v1/object/public/${PASTA}/${caminho}` : null;
}

function imagem(caminho, classe, alt = "") {
  const i = el("img", classe);
  i.src = urlImg(caminho);
  i.alt = alt;
  i.loading = "lazy";
  i.decoding = "async";
  i.onerror = () => i.classList.add("quebrada");
  return i;
}

async function abrirImagem(arquivo) {
  try {
    return await createImageBitmap(arquivo);
  } catch {
    return await new Promise((ok, erro) => {
      const i = new Image();
      const url = URL.createObjectURL(arquivo);
      i.onload = () => (URL.revokeObjectURL(url), ok(i));
      i.onerror = () => (URL.revokeObjectURL(url), erro(new Error("Não deu para abrir essa imagem.")));
      i.src = url;
    });
  }
}

// Reduz (sem aumentar), mantém a proporção, tira metadados e converte para WEBP.
// Se ficar pesada, baixa a qualidade até caber em ~350 KB.
async function prepararImagem(arquivo, [maxW, maxH]) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(arquivo.type)) throw new Error("Use PNG, JPG, WEBP ou GIF.");
  if (arquivo.size > 20 * 1024 * 1024) throw new Error("Imagem grande demais (máximo 20 MB).");
  const fonte = await abrirImagem(arquivo);
  const w0 = fonte.width,
    h0 = fonte.height;
  const k = Math.min(1, maxW / w0, maxH / h0);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * k));
  c.height = Math.max(1, Math.round(h0 * k));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(fonte, 0, 0, c.width, c.height);
  if (fonte.close) fonte.close();
  const gerar = (tipo, q) => new Promise((ok) => c.toBlob(ok, tipo, q));
  let tipo = "image/webp";
  let blob = await gerar(tipo, 0.82);
  if (!blob || blob.type !== "image/webp") {
    // navegador sem WEBP (Safari antigo): JPG com fundo escuro no lugar da transparência
    tipo = "image/jpeg";
    const f = document.createElement("canvas");
    f.width = c.width;
    f.height = c.height;
    const fx = f.getContext("2d");
    fx.fillStyle = "#14141f";
    fx.fillRect(0, 0, f.width, f.height);
    fx.drawImage(c, 0, 0);
    c.getContext("2d").drawImage(f, 0, 0);
    blob = await gerar(tipo, 0.82);
  }
  for (const q of [0.7, 0.58, 0.45]) {
    if (!blob || blob.size <= 350_000) break;
    const menor = await gerar(tipo, q);
    if (menor && menor.size < blob.size) blob = menor;
  }
  // O Firefox grava WEBP sem perda (ignora a qualidade) e o arquivo fica enorme:
  // nesse caso usa JPG, que respeita a qualidade.
  if (blob && blob.size > 350_000 && tipo === "image/webp") {
    const f = document.createElement("canvas");
    f.width = c.width;
    f.height = c.height;
    const fx = f.getContext("2d");
    fx.fillStyle = "#14141f";
    fx.fillRect(0, 0, f.width, f.height);
    fx.drawImage(c, 0, 0);
    for (const q of [0.82, 0.7, 0.58]) {
      const jpg = await new Promise((ok) => f.toBlob(ok, "image/jpeg", q));
      if (jpg && jpg.size < blob.size) blob = jpg;
      if (blob.size <= 350_000) break;
    }
  }
  if (!blob) throw new Error("Não deu para processar a imagem.");
  if (blob.size > 1_000_000) throw new Error("A imagem ficou pesada demais mesmo reduzida.");
  return blob;
}

// envia e devolve o caminho na pasta (perguntas/<uuid>.webp)
async function enviarImagem(arquivo, tamanho) {
  const blob = await prepararImagem(arquivo, tamanho);
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  const id = crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
  const caminho = `perguntas/${id}.${ext}`;
  // manda os bytes puros com o tipo no cabeçalho (sem formulário multipart):
  // o Firefox montava o envio de um jeito que o Supabase recusava
  const bytes = await blob.arrayBuffer();
  const { error } = await sb.storage.from(PASTA).upload(caminho, bytes, { contentType: blob.type, cacheControl: "31536000", upsert: false });
  if (error) {
    console.error("upload", caminho, blob.type, blob.size, error);
    if (/row-level|policy|Unauthorized/i.test(error.message)) throw new Error("Só o admin pode enviar imagens.");
    if (/Bucket not found/i.test(error.message)) throw new Error("A pasta de imagens não existe. Rode o setup.sql de novo.");
    if (/NetworkError|Failed to fetch|Load failed/i.test(error.message))
      throw new Error(`O envio caiu no meio (imagem de ${Math.round(blob.size / 1024)} KB). Tente de novo.`);
    throw new Error(error.message);
  }
  return caminho;
}

// apaga imagens e vídeos que não são mais usados (sem travar nada se falhar)
function apagarImagens(caminhos) {
  const lista = [...new Set(caminhos.filter(Boolean))];
  const videos = lista.filter((c) => c.startsWith("videos/"));
  const imgs = lista.filter((c) => !c.startsWith("videos/"));
  if (imgs.length) sb.storage.from(PASTA).remove(imgs).catch(() => {});
  if (videos.length) sb.storage.from(PASTA_VIDEO).remove(videos).catch(() => {});
}
// todos os arquivos de uma pergunta (imagens e vídeo)
function imagensDe(q) {
  return [q.imagem, q.video, ...(q.opcoes_img || [])].filter(Boolean);
}

// ---------------------------------------------------------------------
//  Vídeo do enunciado (MP4, pasta pública qz-videos)
// ---------------------------------------------------------------------
const PASTA_VIDEO = "qz-videos";
const VIDEO_MAX_MB = 25;

function urlVideo(caminho) {
  return caminho ? `${CFG.supabaseUrl}/storage/v1/object/public/${PASTA_VIDEO}/${caminho}` : null;
}

function videoEl(caminho) {
  const v = el("video", "f-video");
  v.src = urlVideo(caminho);
  v.controls = true;
  v.preload = "metadata"; // só baixa o vídeo quando a pessoa der play
  v.playsInline = true;
  return v;
}

// Recomprime no próprio navegador: no máximo 1280×720, H.264 a ~1,2 Mbps, até 30 fps.
// O áudio é copiado como está. Se o navegador não conseguir, ou se não ficar
// menor, usa o arquivo original.
async function comprimirVideo(arquivo, aoProgresso) {
  let mb;
  try {
    mb = await import(new URL("js/vendor/mediabunny.min.mjs?v=1.66.5", location.href).href);
  } catch (e) {
    console.warn("sem compressor de vídeo", e);
    return arquivo;
  }
  try {
    const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(arquivo) });
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Error("Esse arquivo não tem vídeo.");
    const w = vt.displayWidth,
      h = vt.displayHeight;
    const k = Math.min(1, (w >= h ? 1280 : 720) / w, (w >= h ? 720 : 1280) / h);
    // H.264 pede lados pares
    const par = (n) => Math.max(2, Math.round(n / 2) * 2);
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new mb.BufferTarget(),
    });
    const conv = await mb.Conversion.init({
      input,
      output,
      video: { width: par(w * k), height: par(h * k), fit: "contain", codec: "avc", bitrate: 1_200_000, frameRate: 30 },
      showWarnings: false,
    });
    if (!conv.isValid) {
      console.warn("compressão indisponível neste navegador", conv.discardedTracks);
      return arquivo;
    }
    conv.onProgress = (p) => aoProgresso && aoProgresso(p);
    await conv.execute();
    const blob = new Blob([output.target.buffer], { type: "video/mp4" });
    return blob.size < arquivo.size ? blob : arquivo;
  } catch (e) {
    if (/não tem vídeo/.test(e.message)) throw e;
    console.warn("falhou a compressão, vai o original", e);
    return arquivo;
  }
}

async function enviarVideo(arquivo, aoProgresso) {
  if (!/^video\/mp4$/.test(arquivo.type) && !/\.mp4$/i.test(arquivo.name)) throw new Error("Use um vídeo MP4.");
  if (arquivo.size > 200 * 1024 * 1024) throw new Error("Vídeo grande demais (máximo 200 MB antes de comprimir).");
  const blob = await comprimirVideo(arquivo, aoProgresso);
  if (blob.size > VIDEO_MAX_MB * 1024 * 1024)
    throw new Error(`Mesmo comprimido, o vídeo ficou com ${Math.round(blob.size / 1048576)} MB (máximo ${VIDEO_MAX_MB} MB). Corte um trecho menor.`);
  const id = crypto.randomUUID();
  const caminho = `videos/${id}.mp4`;
  const bytes = await blob.arrayBuffer();
  const { error } = await sb.storage.from(PASTA_VIDEO).upload(caminho, bytes, { contentType: "video/mp4", cacheControl: "31536000", upsert: false });
  if (error) {
    console.error("upload vídeo", blob.size, error);
    if (/row-level|policy|Unauthorized/i.test(error.message)) throw new Error("Só o admin pode enviar vídeos.");
    if (/Bucket not found/i.test(error.message)) throw new Error("A pasta de vídeos não existe. Rode o setup.sql de novo.");
    throw new Error(error.message);
  }
  return { caminho, antes: arquivo.size, depois: blob.size };
}

// ---------------------------------------------------------------------
//  Banco
// ---------------------------------------------------------------------
async function chamar(funcao, args, ok) {
  if (ocupado) return null;
  ocupado = true;
  document.body.classList.add("ocupado");
  const { data, error } = await sb.rpc(funcao, args);
  ocupado = false;
  document.body.classList.remove("ocupado");
  if (error) {
    console.error(error);
    toast(textoErro(error), true);
    return null;
  }
  if (ok) toast(ok);
  return data == null ? true : data;
}

function textoErro(e) {
  const m = (e && e.message) || "";
  if (/permission denied|JWT|not authorized/i.test(m)) return "Sem permissão. Entre de novo com o Discord.";
  if (/Failed to fetch|NetworkError/i.test(m)) return "Sem conexão. Tente de novo.";
  if (/function .* does not exist|Could not find the function/i.test(m))
    return "O banco ainda não tem essa função. Rode o SQL de novo no Supabase.";
  return m || "Algo deu errado. Tente de novo.";
}

async function salvarPerfil(forcar = false) {
  const u = session.user;
  const p = {
    id: u.id,
    nick: nickDoDiscord(u),
    avatar: (u.user_metadata || {}).avatar_url || null,
    atualizado_em: new Date().toISOString(),
  };
  perfis[u.id] = p;
  // F5 não regrava o perfil: só quando o nick/foto mudou ou a cada 6 h
  const chave = "qz-perfil-" + u.id;
  const marca = `${p.nick}|${p.avatar || ""}`;
  try {
    const salvo = JSON.parse(lerLocal(chave) || "null");
    if (!forcar && salvo && salvo.marca === marca && Date.now() - salvo.em < 6 * 3600_000) return;
  } catch {}
  // o banco troca nick e foto pelos dados reais do Discord
  const { error } = await sb.from("perfis").upsert(p);
  if (error) console.error(error);
  else gravarLocal(chave, JSON.stringify({ marca, em: Date.now() }));
}

async function verificarAdmin() {
  souAdmin = false;
  if (!session) return;
  const { data, error } = await sb.from("admins").select("user_id").eq("user_id", meuId()).maybeSingle();
  souAdmin = !error && !!data;
}

let carregando = null;
let deNovo = false;
// Carrega tudo. Se pedirem de novo no meio, roda mais uma vez no fim (sem duplicar).
function carregar() {
  if (carregando) {
    deNovo = true;
    return carregando;
  }
  carregando = (async () => {
    try {
      await carregarTudo();
    } finally {
      carregando = null;
      if (deNovo) {
        deNovo = false;
        carregar();
      }
    }
  })();
  return carregando;
}

async function carregarTudo() {
  const nada = Promise.resolve({ data: null });
  const [c, q, m] = await Promise.all([
    sb.from("qz_config").select("titulo,descricao,cargo,aberto").eq("id", 1).maybeSingle(),
    session
      ? sb.from("qz_perguntas").select("id,ordem,tipo,enunciado,ajuda,opcoes,opcoes_img,imagem,video,pontos,vale_ponto,obrigatoria").order("ordem").order("criada_em")
      : nada,
    session ? sb.from("qz_tentativas").select("*").eq("user_id", meuId()).maybeSingle() : nada,
  ]);
  if (c.error || !c.data) {
    console.error(c.error);
    aviso("Não deu para carregar a prova. Confira se o setup.sql foi rodado no Supabase do Amigo Oculto.", true);
    terminouCarga();
    return render(true);
  }
  aviso("");
  config = c.data;
  perguntas = q.error ? [] : q.data || [];
  minha = m.error ? null : m.data;


  if (souAdmin) {
    const [g, t, p, f] = await Promise.all([
      sb.from("qz_gabarito").select("pergunta_id,certa"),
      sb.from("qz_tentativas").select("*").order("enviado_em", { ascending: false }),
      sb.from("perfis").select("id,nick,avatar"),
      sb.from("qz_fazendo").select("*"),
    ]);
    gabarito = new Map((g.data || []).map((x) => [x.pergunta_id, x.certa]));
    tentativas = t.data || [];
    fazendo = f.data || [];
    (p.data || []).forEach((x) => (perfis[x.id] = x));
  } else {
    gabarito = new Map();
    tentativas = [];
    fazendo = [];
  }
  terminouCarga();
  render();
}

function terminouCarga() {
  if (window.fimCarregamento) window.fimCarregamento();
}

let recarga;
function agendarRecarga() {
  clearTimeout(recarga);
  recarga = setTimeout(carregar, 400);
}

// ---------------------------------------------------------------------
//  Ações da galera
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
//  Sair: apaga o que era dessa pessoa neste navegador e recarrega a página
//  do zero, para não sobrar nada na memória (respostas, gabarito do admin,
//  painel, tempo real) para quem usar o computador depois.
// ---------------------------------------------------------------------
let saindo = false;

function recarregarLimpo() {
  saindo = true;
  edSujo = false; // não perguntar "sair sem salvar?"
  location.replace(location.pathname); // sem #/admin, sem ?v=
}

function limparDadosLocais(uid) {
  try {
    for (const k of Object.keys(localStorage)) {
      if (k === "qz-aba-admin" || (uid && (k === "qz-rascunho-" + uid || k === "qz-perfil-" + uid))) localStorage.removeItem(k);
    }
  } catch {}
}

async function sair() {
  if (saindo) return;
  const temRascunho = !minha && Object.keys(lerRascunho()).length > 0;
  const ok = await pergunta(
    "Sair da conta?",
    temRascunho
      ? "As respostas que você marcou e ainda não entregou serão apagadas deste navegador."
      : "Pra voltar, é só entrar com o Discord de novo.",
    { ok: "Sair", icone: "🚪", perigo: temRascunho },
  );
  if (!ok) return;
  saindo = true;
  limparDadosLocais(meuId());
  try {
    // "local": sai só deste navegador (não derruba o login do celular, por exemplo)
    await sb.auth.signOut({ scope: "local" });
  } catch {}
  // garante que o login sumiu mesmo se a rede falhou no meio
  try {
    for (const k of Object.keys(localStorage)) if (/^sb-.+-auth-token/.test(k)) localStorage.removeItem(k);
  } catch {}
  recarregarLimpo();
}

async function entrar() {
  const { error } = await sb.auth.signInWithOAuth({
    provider: "discord",
    options: { redirectTo: location.origin + location.pathname, scopes: "identify" },
  });
  if (error) aviso("Não deu para abrir o login do Discord: " + error.message, true);
}

// confere as obrigatórias e marca em vermelho as que faltam (igual ao Forms)
function validarProva(r) {
  let primeira = null;
  for (const q of perguntas) {
    const v = r[q.id];
    const falta = q.tipo === "multipla" ? typeof v !== "number" : !(typeof v === "string" && v.trim());
    const cartao = document.querySelector(`.f-perg[data-id="${q.id}"]`);
    if (cartao) cartao.classList.toggle("erro", q.obrigatoria && falta);
    if (q.obrigatoria && falta && !primeira) primeira = cartao;
  }
  return primeira;
}

async function entregar() {
  if (ocupado) return;
  const r = lerRascunho();
  const falta = validarProva(r);
  if (falta) {
    falta.scrollIntoView({ behavior: "smooth", block: "center" });
    const campo = falta.querySelector("input, textarea");
    if (campo) setTimeout(() => campo.focus({ preventScroll: true }), 350);
    return toast("Faltam perguntas obrigatórias.", true);
  }
  const vazias = perguntas.filter((q) => {
    const v = r[q.id];
    return q.tipo === "multipla" ? typeof v !== "number" : !(typeof v === "string" && v.trim());
  }).length;
  const ok = await pergunta(
    "Entregar a prova?",
    (vazias ? `Você deixou ${vazias} em branco. ` : "") + "Depois de entregar não dá para mudar nenhuma resposta.",
    { ok: "Entregar", icone: "📝" },
  );
  if (!ok) return;
  const respostas = {};
  for (const q of perguntas) {
    const v = r[q.id];
    if (q.tipo === "multipla" && typeof v === "number") respostas[q.id] = v;
    if (q.tipo === "discursiva" && typeof v === "string" && v.trim()) respostas[q.id] = v.trim().slice(0, MAX_TEXTO);
  }
  await salvarPerfil(true); // nick e foto atualizados antes do aviso no Discord
  if (await chamar("qz_enviar", { p_respostas: respostas }, "Prova entregue! 📨")) {
    salvarRascunho({});
    som("salvar");
    confete(40);
    await carregar();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

async function limparFormulario() {
  if (!(await pergunta("Limpar formulário?", "Todas as respostas que você marcou somem.", { ok: "Limpar", perigo: true, icone: "🧽" })))
    return;
  salvarRascunho({});
  render(true);
}

// ---------------------------------------------------------------------
//  Ações do admin
// ---------------------------------------------------------------------
async function salvarConfig(dados, ok) {
  const c = { ...config, ...dados };
  const r = await chamar(
    "qz_salvar_config",
    { p_titulo: c.titulo, p_descricao: c.descricao, p_cargo: c.cargo, p_aberto: c.aberto },
    ok,
  );
  if (r) {
    som(dados.aberto != null && dados.aberto !== config.aberto ? "fase" : "salvar");
    await carregar();
  }
  return r;
}

async function alternarAberto() {
  const abrir = !config.aberto;
  if (abrir && !perguntas.length) return toast("Crie pelo menos uma pergunta antes de abrir.", true);
  const ok = await pergunta(
    abrir ? "Abrir a prova?" : "Fechar a prova?",
    abrir
      ? "A galera passa a ver as perguntas e conseguir entregar."
      : "Ninguém mais consegue entregar. Quem já entregou continua vendo o resultado.",
    { ok: abrir ? "Abrir" : "Fechar", icone: abrir ? "🔓" : "🔒", perigo: !abrir },
  );
  if (ok) await salvarConfig({ aberto: abrir }, abrir ? "Prova aberta! 🔓" : "Prova fechada. 🔒");
}

function abrirEditor(q) {
  const id = q ? q.id : "nova";
  if (editando === id) return;
  const seguir = () => {
    descartarEnviadas();
    editando = id;
    edSujo = false;
    const multipla = q && q.tipo === "multipla";
    rascEd = {
      id: q ? q.id : null,
      tipo: q ? q.tipo : "multipla",
      enunciado: q ? q.enunciado : "",
      ajuda: q ? q.ajuda || "" : "",
      opcoes: multipla ? [...q.opcoes] : ["", ""],
      opcoes_img: multipla ? q.opcoes.map((_, i) => (q.opcoes_img || [])[i] || null) : [null, null],
      imagem: q ? q.imagem || null : null,
      video: q ? q.video || null : null,
      pontos: q ? Number(q.pontos) : 1,
      certa: q && gabarito.has(q.id) ? gabarito.get(q.id) : null,
      obrigatoria: q ? q.obrigatoria : true,
      enviadas: [], // imagens enviadas nesta edição (somem se cancelar)
      originais: q ? imagensDe(q) : [],
    };
    render(true);
    const t = document.querySelector(".ed.editando .ed-enunciado");
    if (t) {
      t.focus();
      t.setSelectionRange(t.value.length, t.value.length);
      t.closest(".ed").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };
  if (edSujo) {
    pergunta("Descartar a edição?", "A pergunta aberta tem mudanças que não foram salvas.", { ok: "Descartar", perigo: true, icone: "✏️" }).then(
      (ok) => ok && seguir(),
    );
  } else seguir();
}

// imagens que existem na pasta mas não estão em nenhuma pergunta (fora a que está sendo trocada)
function apagarSeSobrando(caminhos, menos) {
  const usadas = new Set(perguntas.filter((q) => q.id !== menos).flatMap(imagensDe));
  apagarImagens(caminhos.filter((c) => !usadas.has(c)));
}

// cancelou a edição: apaga o que foi enviado nela e não estava salvo
function descartarEnviadas() {
  if (!rascEd) return;
  apagarSeSobrando(rascEd.enviadas.filter((c) => !rascEd.originais.includes(c)), null);
}

function fecharEditor() {
  descartarEnviadas();
  editando = null;
  rascEd = null;
  edSujo = false;
  render(true);
}

async function salvarEditor() {
  const e = rascEd;
  if (!e.enunciado.trim()) {
    const t = document.querySelector(".ed.editando .ed-enunciado");
    if (t) t.focus();
    return toast("Escreva a pergunta.", true);
  }
  let opcoes = [],
    imgs = [],
    certa = null;
  if (e.tipo === "multipla") {
    // alternativas vazias (sem texto e sem imagem) somem sozinhas (e a certa acompanha)
    e.opcoes.forEach((o, i) => {
      const img = e.opcoes_img[i] || null;
      if (!o.trim() && !img) return;
      if (i === e.certa) certa = opcoes.length;
      opcoes.push(o.trim());
      imgs.push(img);
    });
    if (opcoes.length < 2) return toast("Coloque pelo menos 2 alternativas.", true);
  }
  const pontos = Math.round(Number(e.pontos) * 10) / 10;
  if (!(pontos >= 0 && pontos <= 99.9)) return toast("O peso vai de 0 a 99,9.", true);
  const r = await chamar(
    "qz_salvar_pergunta",
    {
      p_id: e.id,
      p_tipo: e.tipo,
      p_enunciado: e.enunciado.trim(),
      p_ajuda: e.ajuda.trim(),
      p_opcoes: opcoes,
      p_certa: certa,
      p_obrigatoria: e.obrigatoria,
      p_imagem: e.imagem,
      p_opcoes_img: e.tipo === "multipla" ? imgs : [],
      p_pontos: pontos,
      p_video: e.video,
    },
    "Pergunta salva.",
  );
  if (r) {
    som("salvar");
    // o que saiu da pergunta (trocado ou removido) é apagado da pasta
    const ficam = new Set([e.imagem, e.video, ...(e.tipo === "multipla" ? imgs : [])].filter(Boolean));
    apagarSeSobrando([...e.originais, ...e.enviadas].filter((c) => !ficam.has(c)), e.id);
    editando = null;
    rascEd = null;
    edSujo = false;
    await carregar();
  }
}

async function duplicarPergunta(q) {
  const r = await chamar(
    "qz_salvar_pergunta",
    {
      p_id: null,
      p_tipo: q.tipo,
      p_enunciado: (q.enunciado + " (cópia)").slice(0, 500),
      p_ajuda: q.ajuda || "",
      p_opcoes: q.tipo === "multipla" ? q.opcoes : [],
      p_certa: gabarito.has(q.id) ? gabarito.get(q.id) : null,
      p_obrigatoria: q.obrigatoria,
      p_imagem: q.imagem || null,
      p_opcoes_img: q.tipo === "multipla" ? q.opcoes.map((_, i) => (q.opcoes_img || [])[i] || null) : [],
      p_pontos: Number(q.pontos) || 0,
      p_video: q.video || null,
    },
    "Pergunta duplicada (foi para o fim).",
  );
  if (r) {
    editando = null;
    rascEd = null;
    edSujo = false;
    await carregar();
  }
}

async function apagarPergunta(q) {
  const extra = tentativas.length ? ` As ${tentativas.length} provas já entregues perdem essa resposta.` : "";
  if (!(await pergunta("Apagar a pergunta?", `"${q.enunciado.slice(0, 80)}" some da prova.${extra}`, { ok: "Apagar", perigo: true, icone: "🗑️" })))
    return;
  if (await chamar("qz_apagar_pergunta", { p_id: q.id }, "Pergunta apagada.")) {
    apagarSeSobrando(imagensDe(q), q.id);
    editando = null;
    rascEd = null;
    edSujo = false;
    await carregar();
  }
}

async function moverPergunta(q, dir) {
  if (await chamar("qz_mover_pergunta", { p_id: q.id, p_dir: dir })) await carregar();
}

async function avaliar(t, status) {
  const nick = perfil(t.user_id).nick;
  const comentario = notas.has(t.user_id) ? notas.get(t.user_id) : t.comentario || "";
  if (status !== "pendente") {
    const ok = await pergunta(
      status === "aprovado" ? `Aprovar ${nick}?` : `Reprovar ${nick}?`,
      (contar(t.respostas || {}, t.notas_disc || {}).faltaNota
        ? `Ainda tem ${contar(t.respostas || {}, t.notas_disc || {}).faltaNota} discursiva(s) sem nota (contam como 0). `
        : "") +
        "Sai o aviso no canal do Discord marcando a pessoa" +
        (status === "aprovado" ? `, com o cargo "${config.cargo}".` : "."),
      { ok: status === "aprovado" ? "Aprovar" : "Reprovar", perigo: status === "reprovado", icone: status === "aprovado" ? "✅" : "❌" },
    );
    if (!ok) return;
  }
  const msg = { aprovado: `${nick} aprovado(a)! ✅`, reprovado: `${nick} reprovado(a). ❌`, pendente: "Voltou para pendente." }[status];
  if (await chamar("qz_avaliar", { p_user: t.user_id, p_status: status, p_comentario: comentario }, msg)) {
    notas.delete(t.user_id);
    if (status === "aprovado") {
      som("zerou");
      confete(60);
    } else if (status === "reprovado") som("desistiu");
    await carregar();
  }
}

async function marcarCargo(t, dado) {
  if (await chamar("qz_marcar_cargo", { p_user: t.user_id, p_dado: dado }, dado ? "Marcado: cargo entregue 🏅" : "Desmarcado."))
    await carregar();
}

async function liberar(t) {
  const nick = perfil(t.user_id).nick;
  if (
    !(await pergunta(`Liberar ${nick} para refazer?`, "A prova entregue é apagada e a pessoa responde tudo de novo. Não volta atrás.", {
      ok: "Apagar e liberar",
      perigo: true,
      icone: "🔁",
    }))
  )
    return;
  if (await chamar("qz_liberar", { p_user: t.user_id }, `${nick} pode refazer a prova.`)) {
    abertos.delete(t.user_id);
    await carregar();
  }
}

// boletim no Discord: a nota de cada um que já foi corrigido, sem marcar ninguém
async function mandarBoletim() {
  const lista = tentativas
    .filter((t) => t.status !== "pendente")
    .sort((a, b) => Number(b.nota || 0) - Number(a.nota || 0));
  if (!lista.length) return toast("Ninguém foi corrigido ainda.", true);
  const medalha = ["🥇", "🥈", "🥉"];
  let pos = 0,
    ultima = null;
  const linhas = lista.map((t, i) => {
    if (Number(t.nota) !== ultima) pos = i + 1; // empate fica na mesma posição
    ultima = Number(t.nota);
    return `${medalha[pos - 1] || pos + "º"} ${perfil(t.user_id).nick} — ${num(t.nota)} de ${num(t.nota_max)} ${t.status === "aprovado" ? "✅" : "❌"}`;
  });
  const pend = tentativas.length - lista.length;
  const ok = await pergunta(
    "Mandar o boletim no Discord?",
    linhas.slice(0, 12).join("\n") +
      (linhas.length > 12 ? `\n… e mais ${linhas.length - 12}` : "") +
      (pend ? `\n\n${pend} prova(s) ainda sem correção ficam de fora.` : "") +
      "\n\nNinguém é marcado no aviso.",
    { ok: "Mandar boletim", icone: "📊" },
  );
  if (!ok) return;
  const r = await chamar("qz_postar_notas", {});
  if (r) {
    som("confirmar");
    toast(`Boletim enviado com ${r} nota${r === 1 ? "" : "s"}. 📊`);
  }
}

async function testarWebhook() {
  const r = await chamar("qz_testar_webhook", {});
  if (r) toast(typeof r === "string" ? r : "Teste enviado.");
}

// ---------------------------------------------------------------------
//  Topo
// ---------------------------------------------------------------------
function rotaAtual() {
  const r = (location.hash.replace(/^#\/?/, "") || "").split("?")[0];
  return (r === "admin" || r.startsWith("admin/")) && souAdmin ? "admin" : "";
}

// #/admin/revisar/<id da pessoa>
function revisandoId() {
  const m = location.hash.match(/^#\/admin\/revisar\/([0-9a-zA-Z-]{4,40})$/);
  return m && souAdmin ? m[1] : null;
}

let fotoVelhaAvisada = false;
function renderConta() {
  const box = $("#conta");
  box.replaceChildren();
  if (!sb) return;
  if (session) {
    if (souAdmin) {
      const noAdmin = rotaAtual() === "admin";
      const adm = el("a", "botao-admin" + (noAdmin ? " ativo" : ""));
      adm.href = noAdmin ? "#/" : "#/admin";
      adm.title = noAdmin ? "Voltar para a prova" : "Painel do admin";
      adm.append(el("span", "adm-icone", noAdmin ? "📝" : "⚙"), el("span", "adm-txt", noAdmin ? "Prova" : "Admin"));
      box.append(adm);
    }
    const minhaFoto = avatar(meuId());
    if (minhaFoto.tagName === "IMG") {
      minhaFoto.addEventListener("error", () => {
        if (fotoVelhaAvisada) return;
        fotoVelhaAvisada = true;
        aviso("Sua foto do Discord mudou desde o seu último login. Saia e entre de novo pra ela aparecer certa (inclusive no aviso do resultado).");
      });
    }
    box.append(
      minhaFoto,
      el("span", "conta-nick", perfil(meuId()).nick),
      botao("Sair", "ghost", sair),
    );
  } else {
    box.append(botao("Entrar com Discord", "discord", entrar));
  }
}

// ---------------------------------------------------------------------
//  Página da prova
// ---------------------------------------------------------------------
function cartaoTopo(comMeta) {
  const c = el("section", "f-cartao f-topo");
  // a embaixadora do DiEx de olho em quem faz a prova
  const emb = el("img", "f-embaixadora");
  emb.src = "img/embaixadora.webp";
  emb.alt = "";
  emb.width = 351;
  emb.height = 420;
  emb.decoding = "async";
  c.append(emb);
  const selo = el("span", "f-selo", "Oficial*");
  selo.setAttribute("aria-hidden", "true");
  c.append(selo);
  c.append(el("p", "eyebrow", "Questionário oficial*"), el("h1", null, config.titulo));
  if (config.descricao) c.append(el("p", "f-desc", config.descricao));
  const cargo = el("div", "f-cargo");
  cargo.append(el("span", "medalha", "🏅"), document.createTextNode("Quem passar ganha o cargo "), el("b", null, config.cargo));
  const chips = el("div", "f-chips");
  chips.append(cargo);
  const total = pontosDaProva();
  if (total > 0) chips.append(el("span", "f-total", `📊 Vale ${pontosTxt(total)}`));
  c.append(chips);
  if (comMeta) {
    const meta = el("div", "f-meta");
    const quem = el("span", "pessoa");
    quem.append(document.createTextNode("Respondendo como "), pessoa(meuId()));
    const ast = el("span");
    ast.append(el("span", "asterisco", "*"), document.createTextNode(" Indica uma pergunta obrigatória"));
    meta.append(quem, ast);
    c.append(meta);
  }
  return c;
}

function estado(icone, titulo, texto, botoes = [], classe = "") {
  const c = el("section", "f-cartao f-estado " + classe);
  c.append(el("span", "grande-icone", icone), el("h2", null, titulo));
  if (texto) c.append(el("p", null, texto));
  if (botoes.length) {
    const a = el("div", "acoes");
    a.append(...botoes);
    c.append(a);
  }
  return c;
}

function viewProva() {
  const box = el("div", "form");
  if (!session) {
    box.append(cartaoTopo(false));
    box.append(
      estado(
        "🔐",
        "Entre para fazer a prova",
        "O login pelo Discord serve só pra saber quem é quem (e te marcar quando sair o resultado).",
        [botao("Entrar com Discord", "discord grande", entrar)],
      ),
    );
    return box;
  }
  if (minha) {
    box.append(cartaoTopo(false), cartaoResultado());
    const rev = revisao();
    if (rev) box.append(rev);
    return box;
  }
  if (!config.aberto && !souAdmin) {
    box.append(
      cartaoTopo(false),
      estado("🔒", "A prova está fechada", "O professor ainda não liberou (ou já recolheu as provas). Fica de olho no Discord."),
    );
    return box;
  }
  if (!perguntas.length) {
    box.append(
      cartaoTopo(false),
      estado(
        "🫥",
        "Ainda não tem perguntas",
        souAdmin ? "Crie as perguntas no painel do admin." : "Volte mais tarde.",
        souAdmin ? [botao("Abrir o painel", "primario", () => (location.hash = "#/admin"))] : [],
      ),
    );
    return box;
  }
  if (!config.aberto) box.append(el("p", "eyebrow eyebrow-centro", "Prévia: a prova está fechada, só você vê"));

  box.append(cartaoTopo(true));
  const r = lerRascunho();
  // tira do rascunho respostas de perguntas que mudaram ou sumiram
  let mudou = false;
  for (const k of Object.keys(r)) {
    const q = perguntas.find((x) => x.id === k);
    const ok =
      q &&
      ((q.tipo === "multipla" && Number.isInteger(r[k]) && r[k] >= 0 && r[k] < q.opcoes.length) ||
        (q.tipo === "discursiva" && typeof r[k] === "string"));
    if (!ok) {
      delete r[k];
      mudou = true;
    }
  }
  if (mudou) salvarRascunho(r);

  perguntas.forEach((q, i) => box.append(cartaoPergunta(q, i, r)));

  const acoes = el("div", "f-acoes");
  const prog = el("div", "f-progresso");
  const barra = el("div", "barra");
  barra.append(el("span"));
  prog.append(barra, el("span", "f-prog-txt"));
  const btns = el("div", "acoes");
  btns.style.margin = "0";
  btns.append(botao("Limpar formulário", "link", limparFormulario), botao("Entregar prova", "primario grande", entregar));
  acoes.append(prog, btns);
  box.append(acoes, el("p", "f-rodape-nota", "Nunca envie senhas pelo Formulários do DiEx. (Brincadeira, é só que o Google Forms tem esse aviso.)"));
  setTimeout(atualizarProgresso);
  return box;
}

// ---------------------------------------------------------------------
//  Avisa o admin do progresso de quem está fazendo a prova (só números:
//  quantas respondeu e em qual pergunta está; as respostas só vão na entrega)
// ---------------------------------------------------------------------
let perguntaAtual = null;
let progTimer = null;
let ultimoProg = "";
let ultimoProgEm = 0;

function fazendoAgora() {
  // o admin testando a prova não aparece no "fazendo agora"
  return !!(session && !souAdmin && config && config.aberto && !minha && rotaAtual() === "" && perguntas.length);
}

function contarRespondidas() {
  const r = lerRascunho();
  return perguntas.filter((q) => {
    const v = r[q.id];
    return q.tipo === "multipla" ? typeof v === "number" : typeof v === "string" && v.trim();
  }).length;
}

function avisarProgresso(espera = 2000) {
  if (!fazendoAgora()) return;
  clearTimeout(progTimer);
  progTimer = setTimeout(enviarProgresso, espera);
}

async function enviarProgresso(forcar = false) {
  if (!fazendoAgora() || document.hidden) return;
  const feitas = contarRespondidas();
  const chave = `${feitas}/${perguntas.length}/${perguntaAtual}`;
  // só manda se mudou algo, ou a cada ~25 s para dizer que continua ali
  if (!forcar && chave === ultimoProg && Date.now() - ultimoProgEm < 24_000) return;
  ultimoProg = chave;
  ultimoProgEm = Date.now();
  const { error } = await sb.rpc("qz_estou_fazendo", { p_respondidas: feitas, p_total: perguntas.length, p_atual: perguntaAtual });
  if (error) console.warn("progresso", error.message);
}

// Som de abertura (fase.mp3) quando a pessoa começa a prova. O navegador só
// deixa tocar som depois de um toque na página, então toca no primeiro toque
// dentro da prova (uma vez por vez que a página abre).
let tocouAbertura = false;
function somDeAbertura() {
  if (tocouAbertura || !fazendoAgora()) return false;
  tocouAbertura = true;
  som("fase");
  return true;
}

// em qual pergunta a pessoa está (a última que ela tocou)
function marcarPerguntaAtual(e) {
  // discursiva: o primeiro clique no campo de texto toca a abertura
  // (nas alternativas quem toca é o próprio clique na opção)
  if (e.type === "focusin" && e.target && e.target.tagName === "TEXTAREA" && e.target.closest(".form")) somDeAbertura();
  const c = e.target && e.target.closest && e.target.closest(".f-perg[data-id]");
  if (!c) return;
  const i = perguntas.findIndex((q) => q.id === c.dataset.id);
  if (i >= 0 && perguntaAtual !== i + 1) {
    perguntaAtual = i + 1;
    avisarProgresso(800);
  }
}

function atualizarProgresso() {
  avisarProgresso();
  const r = lerRascunho();
  const feitas = perguntas.filter((q) => {
    const v = r[q.id];
    return q.tipo === "multipla" ? typeof v === "number" : typeof v === "string" && v.trim();
  }).length;
  const span = document.querySelector(".f-progresso .barra span");
  const txt = document.querySelector(".f-prog-txt");
  if (span) span.style.width = (perguntas.length ? (100 * feitas) / perguntas.length : 0) + "%";
  if (txt) txt.textContent = `${feitas} de ${perguntas.length} respondidas`;
}

// monta uma alternativa: imagem (se tiver) + bolinha + texto
function montarOpcao(q, idx, inp, extra) {
  const lab = el("label", "opcao");
  const img = (q.opcoes_img || [])[idx];
  const txt = q.opcoes[idx];
  if (img) lab.append(imagem(img, "op-img", txt || `Alternativa ${idx + 1}`));
  const linha = el("span", "op-linha");
  linha.append(inp, el("span", "op-txt", txt || (img ? `Alternativa ${String.fromCharCode(65 + idx)}` : "")));
  if (extra) linha.append(extra);
  lab.append(linha);
  return lab;
}

function temImgNasOpcoes(q) {
  return (q.opcoes_img || []).some(Boolean);
}

// cabeçalho do cartão: "Pergunta 1 de 5" + quanto vale
function topoPergunta(q, texto) {
  const t = el("div", "f-perg-topo");
  t.append(el("p", "f-num", texto));
  if (q.vale_ponto) t.append(el("span", "f-pontos", pontosTxt(q.pontos)));
  return t;
}

function cartaoPergunta(q, i, r) {
  const c = el("section", "f-cartao f-perg");
  c.dataset.id = q.id;
  c.append(topoPergunta(q, `Pergunta ${i + 1} de ${perguntas.length}`));
  const h = el("p", "f-enunciado", q.enunciado);
  if (q.obrigatoria) {
    h.append(" ", el("span", "asterisco", "*"));
    h.lastChild.setAttribute("aria-label", "obrigatória");
  }
  h.id = "enun-" + q.id;
  c.append(h);
  if (q.ajuda) c.append(el("p", "f-ajuda", q.ajuda));
  if (q.imagem) c.append(imagem(q.imagem, "f-img", "Imagem da pergunta"));
  if (q.video) c.append(videoEl(q.video));

  const marcar = (respondida) => {
    c.classList.toggle("respondida", respondida);
    if (respondida) c.classList.remove("erro");
    atualizarProgresso();
  };

  if (q.tipo === "multipla") {
    const ops = el("div", "opcoes" + (temImgNasOpcoes(q) ? " com-img" : ""));
    ops.setAttribute("role", "radiogroup");
    ops.setAttribute("aria-labelledby", h.id);
    q.opcoes.forEach((txt, idx) => {
      const inp = el("input");
      inp.type = "radio";
      inp.name = "q-" + q.id;
      inp.value = idx;
      inp.dataset.foco = `r-${q.id}-${idx}`;
      inp.checked = r[q.id] === idx;
      inp.onchange = () => {
        // o primeiro toque na prova toca a abertura; depois, cada escolha toca "confirmar"
        if (!somDeAbertura()) som("confirmar");
        const atual = lerRascunho();
        atual[q.id] = idx;
        salvarRascunho(atual);
        marcar(true);
        if (limpar) limpar.hidden = false;
      };
      // clicar de novo na opção já marcada desmarca
      // (o click chega antes do change, então o rascunho ainda tem a escolha antiga)
      inp.onclick = () => {
        const atual = lerRascunho();
        if (atual[q.id] !== idx) return;
        som("cancelar");
        inp.checked = false;
        delete atual[q.id];
        salvarRascunho(atual);
        marcar(false);
        if (limpar) limpar.hidden = true;
      };
      ops.append(montarOpcao(q, idx, inp));
    });
    c.append(ops);
    // no Forms, pergunta não obrigatória tem "Limpar seleção"
    let limpar = null;
    if (!q.obrigatoria) {
      limpar = botao("Limpar seleção", "link", () => {
        som("cancelar");
        const atual = lerRascunho();
        delete atual[q.id];
        salvarRascunho(atual);
        ops.querySelectorAll("input").forEach((x) => (x.checked = false));
        limpar.hidden = true;
        marcar(false);
      });
      limpar.style.marginTop = "6px";
      limpar.hidden = typeof r[q.id] !== "number";
      c.append(limpar);
    }
    c.classList.toggle("respondida", typeof r[q.id] === "number");
  } else {
    const t = el("textarea", "f-texto");
    t.rows = 1;
    t.maxLength = MAX_TEXTO;
    t.placeholder = "Sua resposta";
    t.setAttribute("aria-labelledby", h.id);
    t.dataset.foco = "t-" + q.id;
    t.value = typeof r[q.id] === "string" ? r[q.id] : "";
    const conta = el("p", "f-conta-letras");
    const contar = () => {
      conta.textContent = `${t.value.length}/${MAX_TEXTO}`;
      conta.hidden = t.value.length < MAX_TEXTO * 0.75;
    };
    t.oninput = () => {
      const atual = lerRascunho();
      if (t.value) atual[q.id] = t.value;
      else delete atual[q.id];
      salvarRascunho(atual);
      autoAltura(t);
      contar();
      marcar(!!t.value.trim());
    };
    contar();
    c.append(t, conta);
    requestAnimationFrame(() => autoAltura(t));
    c.classList.toggle("respondida", !!(t.value && t.value.trim()));
  }
  const err = el("p", "f-erro-msg");
  err.append(el("span", null, "⚠"), el("span", null, "Esta pergunta é obrigatória"));
  c.append(err);
  return c;
}

const ZOEIRA_REPROVOU = [
  "Volte quando tiver estudado.",
  "O cargo olhou pra você e disse \"hoje não\".",
  "Recuperação em fevereiro.",
  "Pelo menos o nome você escreveu certo.",
];

function cartaoResultado() {
  const t = minha;
  // som e confete só na primeira vez que vê cada resultado
  const chave = "qz-visto-" + meuId();
  const marca = t.status + ":" + (t.avaliado_em || t.enviado_em);
  const novo = lerLocal(chave) !== marca;
  if (novo) {
    gravarLocal(chave, marca);
    setTimeout(() => {
      if (t.status === "aprovado") {
        som("zerou", true);
        confete();
      } else if (t.status === "reprovado") som("desistiu", true);
    }, 300);
  }
  const placar =
    Number(t.nota_max) > 0
      ? `Sua nota: ${num(t.nota)} de ${num(t.nota_max)} (acertou ${t.acertos} de ${t.total}).`
      : t.total
        ? `Você acertou ${t.acertos} de ${t.total} nas objetivas.`
        : "";

  if (t.status === "pendente") {
    const c = estado(
      "",
      "Prova entregue!",
      "Agora é com o professor (ArthasEx). Quando ele corrigir, o resultado aparece aqui e sai no canal do Discord.",
      [],
      "pendente",
    );
    c.querySelector(".grande-icone").append(el("span", "ampulheta", "⏳"));
    c.append(el("p", "hint", "Entregue em " + dataHora(t.enviado_em)));
    return c;
  }
  const aprovado = t.status === "aprovado";
  const c = estado(aprovado ? "🎓" : "💀", aprovado ? "Parabéns!" : "Não foi dessa vez", null, [], t.status);
  c.append(el("span", "carimbo " + (aprovado ? "ok" : "nao"), aprovado ? "Aprovado" : "Reprovado"));
  if (aprovado) {
    c.append(el("p", null, "Você ganhou o cargo"), el("span", "cargo-ganho", config.cargo));
    c.append(
      el(
        "p",
        "hint",
        t.cargo_dado ? "O cargo já está no seu perfil do Discord. 🏅" : "O cargo é colocado à mão no Discord, pode levar um tempinho.",
      ),
    );
  } else {
    c.append(el("p", null, ZOEIRA_REPROVOU[Math.abs(hash(meuId())) % ZOEIRA_REPROVOU.length]));
  }
  if (placar) c.append(el("p", "f-nota", placar));
  if (t.comentario) {
    const b = el("div", "bilhete-prof");
    b.append(el("b", null, "Recado do professor"), el("span", null, t.comentario));
    c.append(b);
  }
  if (aprovado) {
    const a = el("div", "acoes");
    a.append(botao("🎓 Baixar certificado", "primario", () => baixarCertificado(t)));
    c.append(a);
  }
  return c;
}

// ---------------------------------------------------------------------
//  Certificado de aprovação: desenhado no navegador (canvas) e baixado em PNG
// ---------------------------------------------------------------------
function carregarImg(src, cors) {
  return new Promise((ok) => {
    const i = new Image();
    if (cors) i.crossOrigin = "anonymous"; // foto do Discord: precisa de CORS para o PNG sair
    i.onload = () => ok(i);
    i.onerror = () => ok(null);
    i.src = src;
  });
}

// diminui a fonte até o texto caber na largura
function caberTexto(ctx, texto, fonte, tamanho, max) {
  let t = tamanho;
  do {
    ctx.font = fonte.replace("{t}", t);
    if (ctx.measureText(texto).width <= max) break;
    t -= 2;
  } while (t > 18);
  return t;
}

function codigoCertificado(id) {
  return "DX-" + (Math.abs(hash(id + "|cert")) >>> 0).toString(36).toUpperCase().padStart(6, "0").slice(-6);
}

async function desenharCertificado(t) {
  const W = 2000,
    H = 1414;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const x = c.getContext("2d");
  await Promise.all([
    document.fonts.load('800 80px "Bodoni Moda"'),
    document.fonts.load('400 40px "Bodoni Moda"'),
    document.fonts.load('400 30px "Inter"'),
    document.fonts.load('600 30px "Inter"'),
    document.fonts.load('700 30px "Inter"'),
  ]).catch(() => {});
  const eu = perfil(t.user_id);
  const meta = (session && session.user.user_metadata) || {};
  const fotoUrl = meta.avatar_url || eu.avatar;
  const [emb, icone, foto] = await Promise.all([
    carregarImg("img/embaixadora-cert.webp"),
    carregarImg("img/icone-180.png?v=2"),
    fotoUrl ? carregarImg(fotoUrl.replace(/\?.*$/, "") + "?size=256", true) : null,
  ]);

  const PAPEL = "#fbf5e8",
    TINTA = "#24182a",
    SUAVE = "#6e5f68",
    OURO = "#c9962f",
    OURO_C = "#e8b44c",
    FITA = "#ff4f6d";

  // papel
  x.fillStyle = PAPEL;
  x.fillRect(0, 0, W, H);
  x.save();
  x.strokeStyle = "rgba(201,150,47,0.07)";
  x.lineWidth = 14;
  for (let i = -H; i < W; i += 46) {
    x.beginPath();
    x.moveTo(i, 0);
    x.lineTo(i + H, H);
    x.stroke();
  }
  x.restore();
  // brilho rosa atrás da embaixadora
  const g = x.createRadialGradient(1640, 760, 40, 1640, 760, 620);
  g.addColorStop(0, "rgba(255,79,109,0.30)");
  g.addColorStop(1, "rgba(255,79,109,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);

  // molduras
  x.strokeStyle = OURO;
  x.lineWidth = 10;
  x.strokeRect(40, 40, W - 80, H - 80);
  x.lineWidth = 3;
  x.strokeRect(66, 66, W - 132, H - 132);
  x.strokeStyle = FITA;
  x.lineWidth = 2;
  x.strokeRect(80, 80, W - 160, H - 160);
  // cantinhos
  x.fillStyle = OURO;
  for (const [cx, cy] of [[66, 66], [W - 66, 66], [66, H - 66], [W - 66, H - 66]]) {
    x.save();
    x.translate(cx, cy);
    x.rotate(Math.PI / 4);
    x.fillRect(-14, -14, 28, 28);
    x.restore();
  }

  // embaixadora à direita, cortada pela moldura
  if (emb) {
    const eh = 1030,
      ew = (emb.width / emb.height) * eh;
    x.save();
    x.beginPath();
    x.rect(83, 83, W - 166, H - 166);
    x.clip();
    x.shadowColor = "rgba(0,0,0,0.25)";
    x.shadowBlur = 30;
    x.drawImage(emb, W - 83 - ew + 30, H - 83 - eh, ew, eh);
    x.restore();
  }

  const L = 170; // margem esquerda do texto
  const LARG = 1040; // largura da coluna de texto (não invade a embaixadora)

  // topo: ícone + DiEx
  if (icone) {
    x.save();
    x.beginPath();
    x.roundRect(L, 140, 96, 96, 22);
    x.clip();
    x.drawImage(icone, L, 140, 96, 96);
    x.restore();
  }
  x.fillStyle = TINTA;
  x.font = '800 56px "Bodoni Moda", Georgia, serif';
  x.textBaseline = "alphabetic";
  x.fillText("Prov", L + 120, 205);
  const wProva = x.measureText("Prov").width;
  x.fillStyle = FITA;
  x.fillText("Ex", L + 120 + wProva, 205);

  // título
  x.fillStyle = OURO;
  x.font = '700 30px "Inter", sans-serif';
  if ("letterSpacing" in x) x.letterSpacing = "10px";
  x.fillText("CERTIFICADO", L, 345);
  if ("letterSpacing" in x) x.letterSpacing = "0px";
  x.fillStyle = TINTA;
  x.font = '800 104px "Bodoni Moda", Georgia, serif';
  x.fillText("de Aprovação", L - 4, 455);
  // fita sob o título
  x.fillStyle = FITA;
  x.fillRect(L, 490, 360, 12);
  x.fillStyle = OURO_C;
  x.fillRect(L, 486, 360, 3);
  x.fillRect(L, 503, 360, 3);

  // "certifica que"
  x.fillStyle = SUAVE;
  // frase fixa (não depende do título da prova)
  x.font = '400 38px "Inter", sans-serif';
  x.fillText("A Prova de cargo do DiEx certifica que", L, 590);

  // foto + nome
  const R = 78,
    fy = 700;
  x.save();
  x.beginPath();
  x.arc(L + R, fy, R, 0, Math.PI * 2);
  x.closePath();
  if (foto) {
    x.clip();
    x.drawImage(foto, L, fy - R, R * 2, R * 2);
  } else {
    x.fillStyle = "#2d2c42";
    x.fill();
    x.fillStyle = "#fff";
    x.font = '700 72px "Inter", sans-serif';
    x.textAlign = "center";
    x.fillText((eu.nick || "?")[0].toUpperCase(), L + R, fy + 26);
    x.textAlign = "left";
  }
  x.restore();
  x.strokeStyle = OURO;
  x.lineWidth = 6;
  x.beginPath();
  x.arc(L + R, fy, R + 3, 0, Math.PI * 2);
  x.stroke();
  const nomeX = L + R * 2 + 40;
  const nt = caberTexto(x, eu.nick, '800 {t}px "Bodoni Moda", Georgia, serif', 112, LARG - (nomeX - L));
  x.fillStyle = TINTA;
  x.font = `800 ${nt}px "Bodoni Moda", Georgia, serif`;
  x.fillText(eu.nick, nomeX, fy + nt * 0.34);

  // cargo
  x.fillStyle = SUAVE;
  x.font = '400 38px "Inter", sans-serif';
  x.fillText("foi aprovado(a) e conquistou o cargo", L, 880);
  const ct = caberTexto(x, config.cargo, '700 {t}px "Inter", sans-serif', 52, LARG - 80);
  x.font = `700 ${ct}px "Inter", sans-serif`;
  const cw = x.measureText(config.cargo).width + 80;
  x.fillStyle = "#a87a1f";
  x.beginPath();
  x.roundRect(L, 922 + 8, cw, 96, 18);
  x.fill();
  x.fillStyle = OURO_C;
  x.beginPath();
  x.roundRect(L, 922, cw, 96, 18);
  x.fill();
  x.fillStyle = "#1a1205";
  x.fillText(config.cargo, L + 40, 922 + 48 + ct * 0.36);

  // nota
  if (Number(t.nota_max) > 0) {
    x.fillStyle = TINTA;
    x.font = '600 40px "Inter", sans-serif';
    x.fillText(`com nota ${num(t.nota)} de ${num(t.nota_max)}`, L, 1080);
  }

  // rodapé: data, assinatura e selo
  const quando = new Date(t.avaliado_em || t.enviado_em).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  });
  const baseY = 1190;
  x.strokeStyle = TINTA;
  x.lineWidth = 2;
  x.beginPath();
  x.moveTo(L, baseY);
  x.lineTo(L + 440, baseY);
  x.stroke();
  x.beginPath();
  x.moveTo(L + 560, baseY);
  x.lineTo(L + 1000, baseY);
  x.stroke();
  x.fillStyle = TINTA;
  x.font = '600 34px "Inter", sans-serif';
  x.fillText(quando, L, baseY - 22);
  x.save();
  x.translate(L + 570, baseY - 22);
  x.transform(1, 0, -0.25, 1, 0, 0); // "itálico" para parecer assinatura
  x.font = '800 64px "Bodoni Moda", Georgia, serif';
  x.fillText("ArthasEx", 0, 0);
  x.restore();
  x.fillStyle = SUAVE;
  x.font = '400 26px "Inter", sans-serif';
  x.fillText("Data da aprovação", L, baseY + 40);
  x.fillText("Professor e admin do DiEx", L + 560, baseY + 40);

  // selo dourado
  const sx = L + 1140,
    sy = 1170,
    sr = 104;
  x.save();
  x.translate(sx, sy);
  x.rotate(-0.18);
  x.fillStyle = OURO_C;
  x.beginPath();
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * Math.PI * 2,
      r = i % 2 ? sr : sr + 12;
    x.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  x.closePath();
  x.fill();
  x.strokeStyle = "#a87a1f";
  x.lineWidth = 4;
  x.beginPath();
  x.arc(0, 0, sr - 14, 0, Math.PI * 2);
  x.stroke();
  x.fillStyle = "#3a2a08";
  x.textAlign = "center";
  x.font = '800 27px "Bodoni Moda", Georgia, serif';
  x.fillText("APROVADO", 0, 4);
  x.font = '700 20px "Inter", sans-serif';
  x.fillText("★ DiEx ★", 0, 36);
  x.restore();
  x.textAlign = "left";

  // código
  x.fillStyle = "rgba(110,95,104,0.8)";
  x.font = '400 22px "Inter", sans-serif';
  x.fillText(`Nº ${codigoCertificado(t.user_id)} · lucascardosoex.github.io/questionario-diex`, L, H - 118);
  // legenda da embaixadora
  x.textAlign = "right";
  x.fillStyle = "rgba(36,24,42,0.75)";
  x.font = '600 24px "Inter", sans-serif';
  x.fillText("Embaixadora oficial do DiEx", W - 130, H - 118);
  x.textAlign = "left";

  return c;
}

async function baixarCertificado(t) {
  if (ocupado) return;
  ocupado = true;
  document.body.classList.add("ocupado");
  toast("Imprimindo o certificado… 🖨️");
  try {
    const canvas = await desenharCertificado(t);
    let blob = null;
    try {
      blob = await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    } catch {
      blob = null; // a foto do Discord bloqueou (sem CORS)
    }
    if (!blob) throw new Error("Não deu para gerar o certificado.");
    const nome =
      "Certificado ProvEx " +
      (perfil(t.user_id).nick || "aprovado").replace(/[^0-9A-Za-zÀ-ÿ _-]/g, "").trim().slice(0, 40) +
      ".png";
    const arquivo = new File([blob], nome, { type: "image/png" });
    // celular: abre o menu de compartilhar (salvar na galeria, mandar no Discord…)
    if (navigator.canShare && matchMedia("(pointer: coarse)").matches && navigator.canShare({ files: [arquivo] })) {
      try {
        await navigator.share({ files: [arquivo], title: "Certificado da ProvEx" });
        toast("Certificado pronto! 🎓");
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = nome;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    som("confirmar");
    toast("Certificado baixado! 🎓");
  } catch (e) {
    console.error(e);
    toast(e.message || "Não deu para gerar o certificado.", true);
  } finally {
    ocupado = false;
    document.body.classList.remove("ocupado");
  }
}

function hash(s) {
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return h;
}

// as minhas respostas, sem correção: o gabarito nunca aparece pra galera
// (o professor conta pra cada um depois, pra ninguém passar as respostas)
function revisao() {
  if (!perguntas.length) return null;
  const box = el("div");
  box.append(
    el("h2", "secao-titulo", "Suas respostas"),
    el("p", "f-rodape-nota", "Só você e o professor veem. O gabarito não aparece aqui: ele conta pra cada um depois."),
  );
  const resp = minha.respostas || {};
  perguntas.forEach((q, i) => {
    const c = el("section", "f-cartao f-perg");
    c.append(topoPergunta(q, `Pergunta ${i + 1}`), el("p", "f-enunciado", q.enunciado));
    if (q.imagem) c.append(imagem(q.imagem, "f-img", "Imagem da pergunta"));
    if (q.video) c.append(videoEl(q.video));
    if (q.tipo === "multipla") {
      const mine = resp[q.id];
      const ops = el("div", "opcoes" + (temImgNasOpcoes(q) ? " com-img" : ""));
      q.opcoes.forEach((_, idx) => {
        const inp = el("input");
        inp.type = "radio";
        inp.disabled = true;
        inp.checked = mine === idx;
        ops.append(montarOpcao(q, idx, inp));
      });
      c.append(ops);
      if (typeof mine !== "number") c.append(el("p", "resp-vazia", "Em branco"));
    } else {
      const v = resp[q.id];
      c.append(v ? el("p", "resp-texto", v) : el("p", "resp-vazia", "Em branco"));
    }
    box.append(c);
  });
  return box;
}

// ---------------------------------------------------------------------
//  Painel do admin
// ---------------------------------------------------------------------
function viewAdmin() {
  const rid = revisandoId();
  if (rid) return viewRevisao(rid);
  const box = el("div", "adm");
  const topo = el("div", "adm-topo");
  const tit = el("div");
  tit.append(el("p", "eyebrow", "Painel do professor"), el("h1", null, "ProvEx"));
  const seg = el("div", "segmentado");
  const pend = tentativas.filter((t) => t.status === "pendente").length;
  [
    ["perguntas", `Perguntas (${perguntas.length})`],
    ["respostas", "Respostas", pend],
    ["ajustes", "Ajustes"],
  ].forEach(([id, txt, n]) => {
    const b = botao(txt, abaAdmin === id ? "ativo" : "", () => {
      abaAdmin = id;
      gravarLocal("qz-aba-admin", id);
      render(true);
    });
    if (n) b.append(el("span", "contador", String(n)));
    seg.append(b);
  });
  topo.append(tit, seg);
  box.append(topo);

  box.append(resumoPontos());

  const st = el("div", "status-prova" + (config.aberto ? " aberta" : ""));
  const txt = el("span");
  txt.append(el("span", "bolinha"), el("b", null, config.aberto ? "Prova aberta" : "Prova fechada"));
  txt.append(el("span", "hint", config.aberto ? " · a galera consegue responder" : " · só você vê as perguntas"));
  st.append(txt, botao(config.aberto ? "Fechar prova" : "Abrir prova", config.aberto ? "ghost" : "primario", alternarAberto));
  box.append(st);
  box.append(painelAoVivo());

  if (abaAdmin === "respostas") box.append(adminRespostas());
  else if (abaAdmin === "ajustes") box.append(adminAjustes());
  else box.append(adminPerguntas());
  return box;
}

// ---------------------------------------------------------------------
//  Fazendo a prova agora (atualiza sozinho, sem redesenhar o resto)
// ---------------------------------------------------------------------
const ONLINE_MS = 75_000; // sem sinal por mais que isso = saiu

function tempoAtras(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "agora";
  const m = Math.round(s / 60);
  if (m < 60) return `há ${m} min`;
  return `há ${Math.floor(m / 60)} h ${m % 60} min`;
}

function painelAoVivo() {
  const box = el("section", "ao-vivo");
  box.id = "ao-vivo";
  const ativos = fazendo
    .filter((f) => f.user_id !== meuId() && Date.now() - new Date(f.visto_em).getTime() < ONLINE_MS)
    .sort((a, b) => new Date(a.comecou_em) - new Date(b.comecou_em));
  if (!ativos.length) {
    box.hidden = true;
    return box;
  }
  const t = el("h2", "av-titulo");
  t.append(el("span", "pulso"), document.createTextNode(`Fazendo a prova agora (${ativos.length})`));
  box.append(t);
  const ul = el("ul", "av-lista");
  ativos.forEach((f) => {
    const li = el("li");
    const total = f.total || perguntas.length || 1;
    const pct = Math.round((100 * f.respondidas) / total);
    const barra = el("div", "barra");
    const sp = el("span");
    sp.style.width = pct + "%";
    barra.append(sp);
    const info = el("span", "av-info");
    info.append(
      el("b", null, `${f.respondidas} de ${total}`),
      document.createTextNode(` respondidas${f.atual ? ` · na pergunta ${f.atual}` : ""} · começou ${tempoAtras(f.comecou_em)}`),
    );
    li.append(pessoa(f.user_id), barra, info);
    ul.append(li);
  });
  box.append(ul);
  return box;
}

function atualizarAoVivo() {
  const atual = $("#ao-vivo");
  if (atual) atual.replaceWith(painelAoVivo());
}

async function recarregarFazendo() {
  if (!souAdmin) return;
  const { data, error } = await sb.from("qz_fazendo").select("*");
  if (error) return;
  // alguém novo (ainda sem perfil carregado): busca o perfil
  const faltam = (data || []).map((f) => f.user_id).filter((id) => !perfis[id]);
  if (faltam.length) {
    const p = await sb.from("perfis").select("id,nick,avatar").in("id", faltam);
    (p.data || []).forEach((x) => (perfis[x.id] = x));
  }
  fazendo = data || [];
  atualizarAoVivo();
}
let recargaFazendo;
function agendarFazendo() {
  clearTimeout(recargaFazendo);
  recargaFazendo = setTimeout(recarregarFazendo, 500);
}

// soma dos pontos da prova que está sendo montada (igual ao "Total de pontos" do Forms)
function resumoPontos() {
  const conta = (q) => Number(q.pontos) > 0 && (q.tipo === "discursiva" || gabarito.has(q.id));
  const obj = perguntas.filter((q) => q.tipo === "multipla" && conta(q));
  const disc = perguntas.filter((q) => q.tipo === "discursiva" && conta(q));
  const semGab = perguntas.filter((q) => q.tipo === "multipla" && Number(q.pontos) > 0 && !gabarito.has(q.id));
  const soma = (l) => l.reduce((t, q) => t + Number(q.pontos), 0);
  const total = soma(obj) + soma(disc);

  const box = el("div", "resumo-pontos");
  const tot = el("div", "rp-total");
  tot.append(el("span", null, "Total de pontos"), el("b", null, num(total)));
  box.append(tot);
  const det = el("div", "rp-det");
  det.append(
    el("span", null, `◉ ${obj.length} objetiva${obj.length === 1 ? "" : "s"} · ${num(soma(obj))} pts`),
    el("span", null, `¶ ${disc.length} discursiva${disc.length === 1 ? "" : "s"} · ${num(soma(disc))} pts`),
  );
  if (semGab.length)
    det.append(el("span", "rp-alerta", `⚠ ${semGab.length} objetiva${semGab.length === 1 ? "" : "s"} sem gabarito (não conta${semGab.length === 1 ? "" : "m"})`));
  box.append(det);
  return box;
}

function adminPerguntas() {
  const box = el("div");
  if (!perguntas.length && editando !== "nova") {
    const v = el("div", "f-cartao vazio");
    v.append(el("b", null, "🫥"), document.createTextNode("Nenhuma pergunta ainda. Bora criar a primeira?"));
    box.append(v);
  }
  perguntas.forEach((q, i) => box.append(editando === q.id ? edEditor() : edCompacto(q, i)));
  if (editando === "nova") box.append(edEditor());
  else box.append(botao("＋  Nova pergunta", "nova-pergunta", () => abrirEditor(null)));
  return box;
}

function edCompacto(q, i) {
  const c = el("section", "f-cartao ed");
  c.tabIndex = 0;
  c.title = "Clique para editar";
  c.onclick = () => abrirEditor(q);
  c.onkeydown = (e) => {
    if (e.key === "Enter" && e.target === c) abrirEditor(q);
  };
  const cab = el("div", "ed-cabeca");
  const txt = el("div");
  txt.style.flex = "1";
  txt.style.minWidth = "0";
  txt.append(el("p", "f-num", `Pergunta ${i + 1}`));
  const h = el("p", "f-enunciado", q.enunciado);
  if (q.obrigatoria) h.append(" ", el("span", "asterisco", "*"));
  txt.append(h);
  if (q.ajuda) txt.append(el("p", "f-ajuda", q.ajuda));
  if (q.imagem) txt.append(imagem(q.imagem, "ed-thumb", "Imagem da pergunta"));
  const tags = el("div", "ed-tags");
  tags.append(el("span", "pill", q.tipo === "multipla" ? "◉ Múltipla escolha" : "¶ Discursiva"));
  tags.append(Number(q.pontos) > 0 ? el("span", "pill cargo", pontosTxt(q.pontos)) : el("span", "pill", "Não conta ponto"));
  if (q.video) tags.append(el("span", "pill", "🎬 Vídeo"));
  if (q.tipo === "multipla" && !gabarito.has(q.id)) tags.append(el("span", "pill falta-cargo", "Sem gabarito"));
  if (!q.obrigatoria) tags.append(el("span", "pill", "Opcional"));
  txt.append(tags);
  if (q.tipo === "multipla") {
    const ul = el("ul", "ed-mini");
    q.opcoes.forEach((o, idx) => {
      const li = el("li", gabarito.get(q.id) === idx ? "certa" : "");
      li.append(el("span", "bola"));
      const oi = (q.opcoes_img || [])[idx];
      if (oi) li.append(imagem(oi, "mini-img", ""));
      li.append(el("span", null, o || (oi ? "(só imagem)" : "")));
      ul.append(li);
    });
    txt.append(ul);
  }
  const ordem = el("div", "ed-ordem");
  const sobe = botao("↑", "ghost", (e) => {
    e.stopPropagation();
    moverPergunta(q, -1);
  });
  sobe.disabled = i === 0;
  sobe.title = "Subir";
  const desce = botao("↓", "ghost", (e) => {
    e.stopPropagation();
    moverPergunta(q, 1);
  });
  desce.disabled = i === perguntas.length - 1;
  desce.title = "Descer";
  ordem.append(sobe, desce);
  cab.append(txt, ordem);
  c.append(cab);
  return c;
}

// abre o seletor de arquivo, reduz, envia e entrega o caminho
function escolherImagem(tamanho, aoEnviar) {
  const inp = el("input");
  inp.type = "file";
  inp.accept = "image/png,image/jpeg,image/webp,image/gif";
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    if (ocupado) return;
    ocupado = true;
    document.body.classList.add("ocupado");
    toast("Enviando imagem…");
    try {
      const caminho = await enviarImagem(f, tamanho);
      if (rascEd) rascEd.enviadas.push(caminho);
      toast("Imagem pronta. 🖼️");
      aoEnviar(caminho);
    } catch (err) {
      console.error(err);
      toast(err.message || "Não deu para enviar a imagem.", true);
    } finally {
      ocupado = false;
      document.body.classList.remove("ocupado");
    }
  };
  inp.click();
}

// escolhe um MP4, comprime, envia e coloca na pergunta em edição
function escolherVideo(e, redesenha) {
  const inp = el("input");
  inp.type = "file";
  inp.accept = "video/mp4,.mp4";
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f || ocupado) return;
    ocupado = true;
    document.body.classList.add("ocupado");
    toast("Preparando o vídeo…");
    try {
      const r = await enviarVideo(f, (p) => toast(`Comprimindo o vídeo… ${Math.round(p * 100)}%`));
      if (rascEd) rascEd.enviadas.push(r.caminho);
      const mbs = (n) => (n / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
      toast(r.depois < r.antes ? `Vídeo pronto 🎬 ${mbs(r.antes)} MB → ${mbs(r.depois)} MB` : `Vídeo pronto 🎬 (${mbs(r.depois)} MB, já estava leve)`);
      if (rascEd === e) {
        e.video = r.caminho;
        edSujo = true;
        redesenha();
      }
    } catch (err) {
      console.error(err);
      toast(err.message || "Não deu para enviar o vídeo.", true);
    } finally {
      ocupado = false;
      document.body.classList.remove("ocupado");
    }
  };
  inp.click();
}

function edEditor() {
  const e = rascEd;
  const c = el("section", "f-cartao ed editando");
  const sujo = () => (edSujo = true);
  const redesenha = (foco) => {
    c.replaceWith(edEditor());
    if (foco) {
      const f = document.querySelector(`.ed.editando [data-foco="${foco}"]`);
      if (f) f.focus();
    }
  };

  const linha = el("div", "ed-linha");
  const en = el("textarea", "ed-enunciado");
  en.rows = 1;
  en.maxLength = 500;
  en.placeholder = "Pergunta";
  en.value = e.enunciado;
  en.dataset.foco = "ed-enunciado";
  en.oninput = () => {
    e.enunciado = en.value;
    autoAltura(en);
    sujo();
  };
  requestAnimationFrame(() => autoAltura(en));
  const tipo = el("select");
  tipo.setAttribute("aria-label", "Tipo de pergunta");
  [
    ["multipla", "◉  Múltipla escolha"],
    ["discursiva", "¶  Discursiva"],
  ].forEach(([v, t]) => {
    const o = el("option", null, t);
    o.value = v;
    o.selected = e.tipo === v;
    tipo.append(o);
  });
  tipo.onchange = () => {
    e.tipo = tipo.value;
    if (e.tipo === "multipla" && e.opcoes.length < 2) {
      e.opcoes = ["", ""];
      e.opcoes_img = [null, null];
    }
    sujo();
    redesenha();
  };
  const btImg = botao("🖼", "ghost icone-btn grande-img", () =>
    escolherImagem(TAMANHO.enunciado, (c2) => {
      e.imagem = c2;
      sujo();
      redesenha();
    }),
  );
  btImg.title = e.imagem ? "Trocar a imagem da pergunta" : "Colocar imagem na pergunta";
  btImg.setAttribute("aria-label", btImg.title);
  const btVid = botao("🎬", "ghost icone-btn grande-img", () => escolherVideo(e, redesenha));
  btVid.title = e.video ? "Trocar o vídeo da pergunta" : "Colocar vídeo MP4 na pergunta";
  btVid.setAttribute("aria-label", btVid.title);
  linha.append(en, btImg, btVid, tipo);
  c.append(linha);

  const aj = el("input", "ed-ajuda");
  aj.placeholder = "Descrição ou dica (opcional)";
  aj.maxLength = 300;
  aj.value = e.ajuda;
  aj.oninput = () => {
    e.ajuda = aj.value;
    sujo();
  };
  c.append(aj);

  if (e.imagem) {
    const box = el("div", "ed-img");
    box.append(imagem(e.imagem, "f-img", "Imagem da pergunta"));
    const x = botao("×", "tirar-img", () => {
      e.imagem = null;
      sujo();
      redesenha();
    });
    x.title = "Tirar a imagem";
    x.setAttribute("aria-label", "Tirar a imagem da pergunta");
    box.append(x);
    c.append(box);
  }

  if (e.video) {
    const box = el("div", "ed-img");
    box.append(videoEl(e.video));
    const x = botao("×", "tirar-img", () => {
      e.video = null;
      sujo();
      redesenha();
    });
    x.title = "Tirar o vídeo";
    x.setAttribute("aria-label", "Tirar o vídeo da pergunta");
    box.append(x);
    c.append(box);
  }

  if (e.tipo === "multipla") {
    const ops = el("div", "ed-opcoes");
    e.opcoes.forEach((o, idx) => {
      const row = el("div", "ed-opcao" + (e.certa === idx ? " certa" : ""));
      const lab = el("label", "opcao");
      lab.title = "Marcar como a certa";
      const r = el("input");
      r.type = "radio";
      r.name = "ed-certa";
      r.checked = e.certa === idx;
      r.setAttribute("aria-label", `Alternativa ${idx + 1} é a certa`);
      r.onchange = () => {
        e.certa = idx;
        sujo();
        redesenha(`op-${idx}`);
      };
      // clicar de novo na certa tira o gabarito
      r.onclick = () => {
        if (e.certa !== idx) return;
        e.certa = null;
        sujo();
        redesenha(`op-${idx}`);
      };
      lab.append(r);
      const inp = el("input");
      inp.type = "text";
      inp.maxLength = 200;
      inp.placeholder = e.opcoes_img[idx] ? `Opção ${idx + 1} (opcional, já tem imagem)` : `Opção ${idx + 1}`;
      inp.value = o;
      inp.dataset.foco = `op-${idx}`;
      inp.oninput = () => {
        e.opcoes[idx] = inp.value;
        sujo();
      };
      // Enter cria a próxima alternativa (igual ao Forms)
      inp.onkeydown = (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        if (idx === e.opcoes.length - 1 && e.opcoes.length < 10) {
          e.opcoes.push("");
          e.opcoes_img.push(null);
          redesenha(`op-${idx + 1}`);
        } else {
          const prox = document.querySelector(`.ed.editando [data-foco="op-${idx + 1}"]`);
          if (prox) prox.focus();
        }
      };
      const x = botao("×", "icone-x", () => {
        e.opcoes.splice(idx, 1);
        e.opcoes_img.splice(idx, 1);
        if (e.certa === idx) e.certa = null;
        else if (e.certa > idx) e.certa--;
        sujo();
        redesenha();
      });
      x.title = "Tirar alternativa";
      x.disabled = e.opcoes.length <= 2;
      const oi = e.opcoes_img[idx];
      const bi = botao(oi ? "" : "🖼", "icone-x img-op" + (oi ? " tem" : ""), () =>
        escolherImagem(TAMANHO.opcao, (c2) => {
          e.opcoes_img[idx] = c2;
          sujo();
          redesenha(`op-${idx}`);
        }),
      );
      bi.title = oi ? "Trocar a imagem desta alternativa" : "Colocar imagem nesta alternativa";
      bi.setAttribute("aria-label", bi.title);
      if (oi) bi.append(imagem(oi, "", ""));
      row.append(lab, inp, bi);
      if (oi) {
        const ti = botao("🚫", "icone-x", () => {
          e.opcoes_img[idx] = null;
          sujo();
          redesenha(`op-${idx}`);
        });
        ti.title = "Tirar a imagem desta alternativa";
        ti.setAttribute("aria-label", ti.title);
        row.append(ti);
      }
      row.append(x);
      ops.append(row);
    });
    c.append(ops);
    if (e.opcoes.length < 10) {
      const add = el("div", "ed-add");
      add.append(
        botao("Adicionar opção", "link", () => {
          e.opcoes.push("");
          e.opcoes_img.push(null);
          sujo();
          redesenha(`op-${e.opcoes.length - 1}`);
        }),
      );
      c.append(add);
    }
    const dica = el("p", "ed-dica");
    if (e.certa == null) dica.append("Marque a bolinha da alternativa certa. Sem marcar, a pergunta fica sem gabarito (vale só pra zoeira).");
    else {
      dica.append("Gabarito: ", el("b", null, (e.opcoes[e.certa] || "").trim() || `Opção ${e.certa + 1}`), " ");
      dica.append(
        botao("Tirar gabarito", "link", () => {
          e.certa = null;
          sujo();
          redesenha();
        }),
      );
    }
    c.append(dica);
    if (e.id && tentativas.length)
      c.append(el("p", "ed-dica", `⚠ Já tem ${tentativas.length} prova(s) entregue(s). Mudar a ordem das alternativas ou o gabarito muda a correção delas.`));
  } else {
    c.append(el("div", "ed-discursiva", "Texto de resposta longa"));
    c.append(el("p", "ed-dica", "O peso aqui é a nota máxima. Você dá a nota de cada resposta na aba Respostas."));
  }

  const pe = el("div", "ed-pe");
  const ch = el("label", "chave primeiro");
  const ci = el("input");
  ci.type = "checkbox";
  ci.checked = e.obrigatoria;
  ci.onchange = () => {
    e.obrigatoria = ci.checked;
    sujo();
  };
  ch.append(ci, el("span", null, "Obrigatória"));
  pe.append(ch);
  {
    const peso = el("label", "ed-peso");
    const pi = el("input");
    pi.type = "number";
    pi.min = "0";
    pi.max = "99.9";
    pi.step = "0.1";
    pi.inputMode = "decimal";
    pi.value = Number(e.pontos).toFixed(1);
    pi.dataset.foco = "ed-peso";
    pi.oninput = () => {
      e.pontos = Number(String(pi.value).replace(",", "."));
      sujo();
    };
    pi.onblur = () => {
      const v = Math.round(Number(e.pontos) * 10) / 10;
      if (v >= 0 && v <= 99.9) pi.value = v.toFixed(1);
    };
    peso.append(el("span", null, "Vale"), pi, el("span", null, "pts"));
    const semGab = e.tipo === "multipla" && e.certa == null;
    peso.title = semGab
      ? "Sem gabarito a questão não conta ponto"
      : e.tipo === "discursiva"
        ? "Nota máxima: você dá a nota de cada resposta na correção (0 = não conta)"
        : "Peso da questão em décimos (0 = não conta)";
    if (semGab) peso.classList.add("sem-gab");
    pe.append(peso);
  }
  const original = e.id && perguntas.find((q) => q.id === e.id);
  if (original) {
    const dup = botao("⧉", "ghost icone-btn", () => duplicarPergunta(original));
    dup.title = "Duplicar";
    dup.setAttribute("aria-label", "Duplicar");
    const del = botao("🗑", "ghost icone-btn perigo", () => apagarPergunta(original));
    del.title = "Apagar";
    del.setAttribute("aria-label", "Apagar");
    pe.append(dup, del, el("span", "separa"));
  }
  pe.append(
    botao("Cancelar", "ghost", () => {
      som("cancelar");
      fecharEditor();
    }),
    botao("Salvar", "primario", salvarEditor),
  );
  c.append(pe);
  // Ctrl+Enter salva
  c.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      salvarEditor();
    }
  });
  return c;
}

function adminRespostas() {
  const box = el("div");
  const n = (f) => tentativas.filter(f).length;
  const resumo = el("div", "resumo");
  [
    ["", tentativas.length, "Entregues"],
    ["pendente", n((t) => t.status === "pendente"), "Para corrigir"],
    ["aprovado", n((t) => t.status === "aprovado"), "Aprovados"],
    ["reprovado", n((t) => t.status === "reprovado"), "Reprovados"],
    ["falta", n((t) => t.status === "aprovado" && !t.cargo_dado), "Falta dar o cargo"],
  ].forEach(([cl, v, t]) => {
    const d = el("div", cl);
    d.append(el("b", null, String(v)), el("span", null, t));
    resumo.append(d);
  });
  box.append(resumo);

  const filtros = el("div", "filtros");
  [
    ["todas", "Todas"],
    ["pendente", "Para corrigir"],
    ["aprovado", "Aprovados"],
    ["reprovado", "Reprovados"],
    ["falta", "Falta dar o cargo"],
  ].forEach(([id, t]) =>
    filtros.append(
      botao(t, filtro === id ? "ativo" : "", () => {
        filtro = id;
        render(true);
      }),
    ),
  );
  const bol = botao("📊 Mandar boletim no Discord", "ghost boletim", mandarBoletim);
  bol.disabled = !tentativas.some((t) => t.status !== "pendente");
  bol.title = bol.disabled ? "Corrija pelo menos uma prova primeiro" : "Manda a nota de cada um que já foi corrigido";
  filtros.append(bol);
  box.append(filtros);

  const lista = tentativas.filter((t) =>
    filtro === "todas" ? true : filtro === "falta" ? t.status === "aprovado" && !t.cargo_dado : t.status === filtro,
  );
  if (!lista.length) {
    const v = el("div", "f-cartao vazio");
    v.append(el("b", null, tentativas.length ? "🧹" : "📭"), document.createTextNode(tentativas.length ? "Nada aqui nesse filtro." : "Ninguém entregou ainda."));
    box.append(v);
  }
  lista.forEach((t) => box.append(cartaoResposta(t)));
  return box;
}

const ROTULO = { pendente: "Para corrigir", aprovado: "Aprovado", reprovado: "Reprovado" };

function cartaoResposta(t) {
  const d = el("a", "f-cartao resposta-linha " + t.status);
  d.href = "#/admin/revisar/" + t.user_id;
  const { acertos, total, nota: pts, notaMax, faltaNota } = contar(t.respostas || {}, t.notas_disc || {});
  d.append(pessoa(t.user_id));
  if (notaMax > 0) {
    const pl = el("span", "placar", `🎯 ${num(pts)}/${num(notaMax)}`);
    pl.title = `Acertou ${acertos} de ${total} nas objetivas`;
    d.append(pl);
  }
  if (faltaNota) d.append(el("span", "pill pendente", `✎ ${faltaNota} sem nota`));
  d.append(el("span", "pill " + t.status, ROTULO[t.status]));
  if (t.status === "aprovado") d.append(el("span", "pill " + (t.cargo_dado ? "cargo" : "falta-cargo"), t.cargo_dado ? "🏅 Cargo dado" : "Dar cargo"));
  d.append(el("span", "quando", dataHora(t.enviado_em)), el("span", "revisar", t.status === "pendente" ? "Revisar →" : "Ver →"));
  return d;
}

// ---------------------------------------------------------------------
//  Tela de revisão de uma prova: tudo que a pessoa respondeu, com a
//  correção das objetivas, as discursivas para dar nota e Aprovar/Reprovar
// ---------------------------------------------------------------------
function viewRevisao(uid) {
  const box = el("div", "adm revisao");
  const voltar = botao("← Voltar para as respostas", "ghost", () => {
    abaAdmin = "respostas";
    gravarLocal("qz-aba-admin", "respostas");
    location.hash = "#/admin";
  });
  const t = tentativas.find((x) => x.user_id === uid);
  if (!t) {
    box.append(voltar, estado("🫥", "Essa prova não existe mais", "Ela pode ter sido liberada para refazer."));
    return box;
  }
  const { acertos, total, nota: pts, notaMax, faltaNota } = contar(t.respostas || {}, t.notas_disc || {});
  const pendentes = tentativas.filter((x) => x.status === "pendente" && x.user_id !== uid);
  const proxima = pendentes.length ? pendentes[pendentes.length - 1] : null; // a mais antiga primeiro

  const nav = el("div", "rev-nav");
  nav.append(voltar);
  if (proxima) nav.append(botao(`Próxima para corrigir (${pendentes.length}) →`, "ghost", () => (location.hash = "#/admin/revisar/" + proxima.user_id)));
  box.append(nav);

  // cabeçalho: quem é, quando entregou, situação e nota
  const cab = el("section", "f-cartao f-topo rev-cab");
  const quem = el("div", "rev-quem");
  quem.append(avatar(t.user_id, "enorme"));
  const qtxt = el("div");
  qtxt.append(el("p", "eyebrow", "Revisão da prova"), el("h1", null, perfil(t.user_id).nick));
  const sit = el("div", "ed-tags");
  sit.append(el("span", "pill " + t.status, ROTULO[t.status]));
  if (t.status === "aprovado") sit.append(el("span", "pill " + (t.cargo_dado ? "cargo" : "falta-cargo"), t.cargo_dado ? "🏅 Cargo dado" : "Falta dar o cargo"));
  sit.append(el("span", "pill", "Entregou " + dataHora(t.enviado_em)));
  qtxt.append(sit);
  quem.append(qtxt);
  const nota = el("div", "rev-nota");
  nota.append(el("span", null, "Nota"), el("b", null, num(pts)), el("small", null, `de ${num(notaMax)}`));
  quem.append(nota);
  cab.append(quem);
  const resumo = el("p", "hint rev-resumo");
  resumo.textContent =
    `Acertou ${acertos} de ${total} objetivas.` +
    (faltaNota ? ` Falta dar nota em ${faltaNota} discursiva${faltaNota === 1 ? "" : "s"} (contam 0 até você dar).` : "");
  cab.append(resumo);
  box.append(cab);

  // as perguntas, uma por cartão
  const resp = t.respostas || {};
  perguntas.forEach((q, i) => {
    const c = el("section", "f-cartao f-perg");
    c.append(topoPergunta(q, `Pergunta ${i + 1}`), el("p", "f-enunciado", q.enunciado));
    if (q.imagem) c.append(imagem(q.imagem, "f-img", "Imagem da pergunta"));
    if (q.video) c.append(videoEl(q.video));
    const v = resp[q.id];
    if (q.tipo === "multipla") {
      const certa = gabarito.has(q.id) ? gabarito.get(q.id) : null;
      if (certa != null && typeof v === "number") c.classList.add(v === certa ? "certa" : "errada");
      const ops = el("div", "opcoes" + (temImgNasOpcoes(q) ? " com-img" : ""));
      q.opcoes.forEach((_, idx) => {
        const inp = el("input");
        inp.type = "radio";
        inp.disabled = true;
        inp.checked = v === idx;
        let marca = null,
          cl = "";
        if (certa === idx) {
          cl = "e-certa";
          marca = el("span", "marca-resp", v === idx ? "✓ Acertou" : "✓ Certa");
        } else if (v === idx) {
          cl = certa == null ? "" : "e-errada";
          marca = el("span", "marca-resp", certa == null ? "• Escolheu" : "✗ Escolheu");
        }
        const lab = montarOpcao(q, idx, inp, marca);
        if (cl) lab.classList.add(cl);
        ops.append(lab);
      });
      c.append(ops);
      if (typeof v !== "number") c.append(el("p", "resp-vazia", "Em branco"));
      if (certa == null) c.append(el("p", "ed-dica", "Sem gabarito: não entra na nota."));
    } else {
      c.classList.add("disc-destaque");
      c.append(v ? el("p", "resp-texto grande", v) : el("p", "resp-vazia", "Em branco"));
      if (Number(q.pontos) > 0) c.append(campoNota(t, q));
    }
    box.append(c);
  });

  // decisão
  const av = el("section", "f-cartao avaliar rev-decisao");
  av.append(el("h2", "f-enunciado", "Decisão"));
  const recado = el("textarea");
  recado.maxLength = 500;
  recado.rows = 2;
  recado.placeholder = "Recado do professor (opcional: aparece pra pessoa e no aviso do Discord)";
  recado.dataset.foco = "nota-" + t.user_id;
  recado.value = notas.has(t.user_id) ? notas.get(t.user_id) : t.comentario || "";
  recado.oninput = () => notas.set(t.user_id, recado.value);
  av.append(recado);
  if (t.status === "aprovado") {
    const ch = el("label", "chave");
    const ci = el("input");
    ci.type = "checkbox";
    ci.checked = t.cargo_dado;
    ci.onchange = () => marcarCargo(t, ci.checked);
    ch.append(ci, el("span", null, `Já coloquei o cargo "${config.cargo}" no Discord`));
    av.append(ch);
  }
  const extras = el("div", "acoes");
  extras.append(
    botao("Copiar nick", "ghost", async () => {
      try {
        await navigator.clipboard.writeText(perfil(t.user_id).nick);
        toast("Nick copiado. Agora é achar no Discord.");
      } catch {
        toast("Não deu para copiar.", true);
      }
    }),
  );
  if (t.status !== "pendente") extras.append(botao("Voltar para pendente", "ghost", () => avaliar(t, "pendente")));
  extras.append(botao("Liberar para refazer", "ghost perigo", () => liberar(t)));
  av.append(extras);
  if (t.avaliado_em) av.append(el("p", "hint", "Corrigida em " + dataHora(t.avaliado_em)));
  box.append(av);

  // barra fixa embaixo: nota + Aprovar / Reprovar sempre à mão
  const barra = el("div", "rev-barra");
  const bn = el("span", "rev-barra-nota");
  bn.append(el("b", null, `${num(pts)}/${num(notaMax)}`), el("span", null, faltaNota ? ` · ${faltaNota} sem nota` : " pontos"));
  const ap = botao("✅ Aprovar", "aprovar", () => avaliar(t, "aprovado"));
  const rp = botao("❌ Reprovar", "reprovar", () => avaliar(t, "reprovado"));
  ap.disabled = t.status === "aprovado" && !notas.has(t.user_id);
  rp.disabled = t.status === "reprovado" && !notas.has(t.user_id);
  barra.append(bn, rp, ap);
  box.append(barra);
  return box;
}

// nota de uma discursiva: salva sozinha ao sair do campo
function campoNota(t, q) {
  const lab = el("label", "nota-campo");
  const inp = el("input");
  inp.type = "number";
  inp.min = "0";
  inp.max = String(q.pontos);
  inp.step = "0.1";
  inp.inputMode = "decimal";
  inp.placeholder = "–";
  inp.dataset.foco = `nota-${t.user_id}-${q.id}`;
  const atual = (t.notas_disc || {})[q.id];
  inp.value = typeof atual === "number" ? Number(atual).toFixed(1) : "";
  let salvo = typeof atual === "number" ? atual : null;
  const salvar = async () => {
    const txt = String(inp.value).replace(",", ".").trim();
    const valor = txt === "" ? null : Math.round(Number(txt) * 10) / 10;
    if (valor !== null && !(valor >= 0 && valor <= Number(q.pontos))) {
      toast(`A nota vai de 0 a ${num(q.pontos)}.`, true);
      inp.value = typeof atual === "number" ? Number(atual).toFixed(1) : "";
      return;
    }
    if (valor === salvo) return;
    salvo = valor; // evita salvar o mesmo valor duas vezes (tempo + saída do campo)
    const r = await chamar("qz_dar_nota", { p_user: t.user_id, p_pergunta: q.id, p_valor: valor });
    if (!r) salvo = typeof atual === "number" ? atual : null;
    if (r) {
      // sem som aqui: as setinhas mudam a nota de 0,1 em 0,1
      toast(valor === null ? "Nota tirada." : `Nota ${num(valor)} salva.`);
      // atualiza só aqui na tela (sem recarregar tudo): a nota do topo e a
      // barra de baixo recalculam na hora; o aviso do tempo real que chega
      // depois traz os mesmos dados e não redesenha de novo
      const notas = { ...(t.notas_disc || {}) };
      if (valor === null) delete notas[q.id];
      else notas[q.id] = valor;
      t.notas_disc = notas;
      render(true);
    }
  };
  // salva só quando você para de mexer (~0,8 s) ou sai do campo
  let espera;
  inp.oninput = () => {
    clearTimeout(espera);
    espera = setTimeout(salvar, 800);
  };
  inp.onblur = () => {
    clearTimeout(espera);
    salvar();
  };
  inp.onkeydown = (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      inp.blur();
    }
  };
  const max = el("button", "ghost mini", "Nota cheia");
  max.type = "button";
  max.onclick = () => {
    inp.value = Number(q.pontos).toFixed(1);
    salvar();
  };
  lab.append(el("span", null, "Nota:"), inp, el("span", null, `de ${num(q.pontos)}`), max);
  return lab;
}

function adminAjustes() {
  const c = el("section", "f-cartao form-ajustes");
  const form = el("form");
  form.noValidate = true;
  const campo = (rotulo, input, dica) => {
    const l = el("label", "campo");
    l.append(el("span", null, rotulo), input);
    if (dica) l.append(el("small", null, dica));
    return l;
  };
  const tit = el("input");
  tit.maxLength = 120;
  tit.value = config.titulo;
  const desc = el("textarea");
  desc.maxLength = 1500;
  desc.value = config.descricao;
  const cargo = el("input");
  cargo.maxLength = 60;
  cargo.value = config.cargo;
  const ch = el("label", "chave");
  const ab = el("input");
  ab.type = "checkbox";
  ab.checked = config.aberto;
  ch.append(ab, el("span", null, "Prova aberta (a galera consegue responder)"));
  form.append(
    campo("Título", tit),
    campo("Descrição", desc, "Aparece no topo, embaixo do título. Pode quebrar linha."),
    campo("Nome do cargo", cargo, "Só o nome que aparece no site e no aviso. O cargo em si você coloca no Discord."),
    ch,
  );
  const acoes = el("div", "acoes");
  acoes.style.marginTop = "16px";
  const salvar = botao("Salvar ajustes", "primario", async () => {
    if (!tit.value.trim()) return toast("O título não pode ficar vazio.", true);
    if (!cargo.value.trim()) return toast("Diga o nome do cargo.", true);
    if (ab.checked && !config.aberto && !perguntas.length) return toast("Crie pelo menos uma pergunta antes de abrir.", true);
    await salvarConfig({ titulo: tit.value, descricao: desc.value, cargo: cargo.value, aberto: ab.checked }, "Ajustes salvos.");
  });
  acoes.append(salvar);
  form.append(acoes);
  form.onsubmit = (e) => e.preventDefault();
  c.append(form);

  const w = el("section", "f-cartao");
  w.append(el("h2", "f-enunciado", "Aviso no Discord"));
  const p = el("p", "webhook-dica");
  p.append(
    "Quando você aprova ou reprova, o webhook marca a pessoa no canal. Também avisa quando alguém entrega. O link fica guardado no banco (",
    el("code", null, "qz_discord_webhook"),
    "), nunca no site.",
  );
  w.append(p);
  const a = el("div", "acoes");
  a.style.marginTop = "12px";
  a.append(botao("🧪 Testar webhook", "", testarWebhook));
  w.append(a);
  const wrap = el("div");
  wrap.append(c, w);
  return wrap;
}

// ---------------------------------------------------------------------
//  Desenhar a página
// ---------------------------------------------------------------------
// Só redesenha quando algo mudou de verdade (para não atrapalhar quem está digitando)
function render(forcar = false) {
  renderConta();
  const app = $("#app");
  if (!sb || !config) return;
  const rota = rotaAtual();
  const nova = JSON.stringify([
    rota,
    location.hash,
    meuId(),
    souAdmin,
    config,
    perguntas,
    minha,
    rota === "admin" ? [[...gabarito], tentativas, abaAdmin, filtro, editando] : 0,
  ]);
  if (!forcar && nova === assinatura) return;
  assinatura = nova;

  // guarda onde estava o cursor para devolver depois de redesenhar
  const ativo = document.activeElement;
  const foco = ativo && ativo.dataset ? ativo.dataset.foco : null;
  const sel = foco && "selectionStart" in ativo ? [ativo.selectionStart, ativo.selectionEnd] : null;

  // redesenhar a mesma página não pode pular a rolagem pro topo
  const mesmaPagina = render.ultimaPagina === location.hash;
  render.ultimaPagina = location.hash;
  const rolagem = window.scrollY;
  app.replaceChildren(rota === "admin" ? viewAdmin() : viewProva());
  if (mesmaPagina && window.scrollY !== rolagem) window.scrollTo(0, rolagem);

  if (foco) {
    const f = app.querySelector(`[data-foco="${foco}"]`);
    if (f) {
      f.focus({ preventScroll: true });
      if (sel && f.setSelectionRange) {
        try {
          f.setSelectionRange(sel[0], sel[1]);
        } catch {}
      }
    }
  }
}

window.addEventListener("hashchange", () => {
  if (location.hash.startsWith("#/admin") && !souAdmin) location.hash = "#/";
  render(true);
  window.scrollTo(0, 0);
});

// ---------------------------------------------------------------------
//  Tempo real: mudou a configuração, uma pergunta ou alguma prova.
//  Só o admin escuta o "fazendo agora" (os sinais de progresso são
//  frequentes; ninguém mais precisa deles).
// ---------------------------------------------------------------------
let canal = null;
let canalAdmin = null;
function ligarTempoReal() {
  if (canal && canalAdmin === souAdmin) return;
  if (canal) sb.removeChannel(canal);
  canalAdmin = souAdmin;
  canal = sb
    .channel("prova-diex")
    .on("postgres_changes", { event: "*", schema: "public", table: "qz_config" }, agendarRecarga)
    .on("postgres_changes", { event: "*", schema: "public", table: "qz_perguntas" }, agendarRecarga)
    .on("postgres_changes", { event: "*", schema: "public", table: "qz_tentativas" }, agendarRecarga);
  if (souAdmin) canal.on("postgres_changes", { event: "*", schema: "public", table: "qz_fazendo" }, agendarFazendo);
  canal.subscribe();
}

// ---------------------------------------------------------------------
//  Versão nova do site: avisa e atualiza
// ---------------------------------------------------------------------
let versaoNova = null;
async function conferirAtualizacao() {
  if (versaoNova) return;
  try {
    const r = await fetch("versao.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return;
    const { versao } = await r.json();
    if (!versao || versao === VERSAO) return;
    versaoNova = String(versao).replace(/[^0-9a-z]/gi, "");
    if (document.hidden) return atualizarAgora();
    const a = el("div", "aviso-versao");
    a.setAttribute("role", "status");
    a.append(el("span", null, "✨ Saiu uma versão nova do site."), botao("Atualizar", "primario", atualizarAgora));
    document.body.append(a);
  } catch {}
}
// o ?v= novo faz o navegador buscar a página nova, sem usar a guardada
// (o rascunho da prova fica salvo no navegador, nada se perde)
function atualizarAgora() {
  location.replace(`${location.pathname}?v=${versaoNova}${location.hash}`);
}

// ---------------------------------------------------------------------
//  Começo
// ---------------------------------------------------------------------
(async function iniciar() {
  // som ao passar o mouse (só com mouse de verdade)
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
    let ultimo = null,
      quando = 0;
    document.addEventListener("mouseover", (e) => {
      const alvo = e.target.closest && e.target.closest("button, a[href], .opcao");
      if (!alvo || alvo === ultimo || alvo.disabled) return;
      ultimo = alvo;
      const agora = Date.now();
      if (agora - quando < 70) return;
      quando = agora;
      som("hover");
    });
    document.addEventListener("mouseout", (e) => {
      if (ultimo && !ultimo.contains(e.relatedTarget)) ultimo = null;
    });
  }

  // saiu da aba no meio da prova? o professor percebe 👀
  let saiuEm = 0,
    flagrou = false;
  document.addEventListener("visibilitychange", () => {
    const fazendo = session && config && config.aberto && !minha && rotaAtual() === "" && Object.keys(lerRascunho()).length;
    if (document.hidden) saiuEm = fazendo ? Date.now() : 0;
    else if (saiuEm && !flagrou && Date.now() - saiuEm > 8000) {
      flagrou = true;
      toast("👀 Voltou do Google? Tá anotado.");
    }
  });

  $("#copiar-discord").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("#nome-discord").textContent.trim());
      toast("Nick copiado! Agora é só procurar no Discord.");
    } catch {
      toast("Não deu para copiar. O nick é ArthasEx.", true);
    }
  };

  renderConta();
  if (!window.supabase) {
    terminouCarga();
    return aviso("Não deu para carregar a biblioteca do Supabase. Verifique sua conexão.", true);
  }
  if (!CFG || !CFG.supabaseUrl || !CFG.supabaseAnonKey) {
    terminouCarga();
    return aviso("Preencha supabaseUrl e supabaseAnonKey no arquivo js/config.js.", true);
  }

  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
  const { data } = await sb.auth.getSession();
  session = data.session;
  await Promise.all([session ? salvarPerfil() : null, verificarAdmin()]);
  if (location.hash.startsWith("#/admin") && !souAdmin) location.hash = "#/";
  await carregar();

  // Mudou quem está logado (saiu em outra aba, o login venceu, entrou outra
  // conta): recarrega do zero em vez de tentar remendar a tela atual.
  sb.auth.onAuthStateChange((_evento, s) => {
    const mudou = (s && s.user.id) !== meuId();
    if (!mudou) {
      session = s; // só renovou o token
      return;
    }
    if (saindo) return;
    recarregarLimpo();
  });

  ligarTempoReal();

  // quem está fazendo: a pessoa avisa em qual pergunta está e manda sinal a cada ~25 s
  document.addEventListener("focusin", marcarPerguntaAtual);
  document.addEventListener("pointerdown", marcarPerguntaAtual);
  setInterval(() => enviarProgresso(), 25_000);
  // no painel do admin: atualiza o "há X min" e tira quem saiu
  setInterval(() => souAdmin && rotaAtual() === "admin" && atualizarAoVivo(), 15_000);
  // se o tempo real cair, o painel ainda se atualiza sozinho a cada minuto
  setInterval(() => {
    if (souAdmin && !document.hidden && !edSujo) {
      carregar();
      recarregarFazendo();
    }
  }, 60_000);
  // ao voltar para a aba, confere de novo (caso o tempo real tenha caído)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      agendarRecarga();
      conferirAtualizacao();
    }
  });
  setInterval(conferirAtualizacao, 5 * 60_000);
})();

// Avisa se alguém tentar sair com o editor aberto e sem salvar
window.addEventListener("beforeunload", (e) => {
  if (edSujo && !saindo) e.preventDefault();
});
