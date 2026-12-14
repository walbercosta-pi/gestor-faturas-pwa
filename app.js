"use strict";

// Defesa contra Clickjacking (compensa ausência de HTTP headers no GitHub Pages)
if (window.top !== window.self) {
  window.top.location = window.self.location;
}

if (typeof pdfjsLib !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

const STORAGE_KEY = "gestor_faturas_prod_v7";
const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

let deferredPrompt = null;
let faturas = [];
let mapaAlocacaoAtual = new Map();
let processandoLote = false;
let workerOCRCompartilhado = null;

function gerarIdUnico() {
  return `fat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizarNumero(val, min = 0, max = 10000000) {
  const n = parseFloat(val);
  if (isNaN(n) || !isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function sanitizarTexto(str, maxLen = 45) {
  return String(str || "")
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .trim()
    .slice(0, maxLen);
}

function formatBRL(v) {
  return sanitizarNumero(v, -100000000, 100000000).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

function parseBRL(str) {
  return sanitizarNumero(String(str).replace(/\./g, "").replace(",", "."));
}

function setAlertaSeguro(el, classe, titulo, corpo) {
  el.className = `alert ${classe}`;
  el.textContent = "";
  const strong = document.createElement("strong");
  strong.textContent = titulo;
  el.appendChild(strong);
  el.appendChild(document.createTextNode(` ${corpo}`));
}

function alternarModoPrivado() {
  const priv = document.getElementById("modoPrivado").checked;
  const tag = document.getElementById("statusSave");
  if (priv) {
    localStorage.removeItem(STORAGE_KEY);
    tag.textContent = "🔒 Modo Privado: nenhum dado será gravado neste aparelho";
    tag.style.color = "#fde047";
  } else {
    tag.style.color = "#86efac";
    salvarLocal();
  }
}

function salvarLocal() {
  if (document.getElementById("modoPrivado").checked) return;
  const estado = {
    renda: sanitizarNumero(document.getElementById("renda").value),
    essenciais: sanitizarNumero(document.getElementById("essenciais").value),
    reserva: sanitizarNumero(document.getElementById("reserva").value),
    simSaldo: sanitizarNumero(document.getElementById("simSaldo").value),
    simPrazo: sanitizarNumero(document.getElementById("simPrazo").value, 1, 120),
    taxaCartao: sanitizarNumero(document.getElementById("taxaCartao").value, 0, 50),
    taxaConsig: sanitizarNumero(document.getElementById("taxaConsig").value, 0, 50),
    faturas: faturas.map((f) => ({
      id: sanitizarTexto(f.id, 30),
      arquivoOrigem: sanitizarTexto(f.arquivoOrigem, 45),
      instituicao: sanitizarTexto(f.instituicao, 30),
      vencimento: sanitizarTexto(f.vencimento, 15),
      total: sanitizarNumero(f.total),
      minimo: sanitizarNumero(f.minimo),
      juros: sanitizarNumero(f.juros, 0, 50),
    })),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(estado));
    document.getElementById("statusSave").textContent = "✓ Dados salvos localmente neste aparelho";
  } catch (e) {}
}

function carregarLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const estado = JSON.parse(raw);
    if (!estado || typeof estado !== "object" || Array.isArray(estado)) return;

    if (Object.prototype.hasOwnProperty.call(estado, "renda")) {
      document.getElementById("renda").value = sanitizarNumero(estado.renda);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "essenciais")) {
      document.getElementById("essenciais").value = sanitizarNumero(estado.essenciais);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "reserva")) {
      document.getElementById("reserva").value = sanitizarNumero(estado.reserva);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "simSaldo")) {
      document.getElementById("simSaldo").value = sanitizarNumero(estado.simSaldo);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "simPrazo")) {
      document.getElementById("simPrazo").value = sanitizarNumero(estado.simPrazo, 1, 120);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "taxaCartao")) {
      document.getElementById("taxaCartao").value = sanitizarNumero(estado.taxaCartao, 0, 50);
    }
    if (Object.prototype.hasOwnProperty.call(estado, "taxaConsig")) {
      document.getElementById("taxaConsig").value = sanitizarNumero(estado.taxaConsig, 0, 50);
    }

    if (Array.isArray(estado.faturas) && estado.faturas.length > 0) {
      faturas = estado.faturas.slice(0, 100).map((f) => ({
        id: sanitizarTexto(f && f.id, 30) || gerarIdUnico(),
        arquivoOrigem: sanitizarTexto(f && f.arquivoOrigem, 45) || "Manual",
        instituicao: sanitizarTexto(f && f.instituicao, 30),
        vencimento: sanitizarTexto(f && f.vencimento, 15),
        total: sanitizarNumero(f && f.total),
        minimo: sanitizarNumero(f && f.minimo),
        juros: sanitizarNumero(f && f.juros, 0, 50),
      }));
      document.getElementById("resultadoCard").classList.remove("hidden");
      document.getElementById("cardsIndividuaisSection").classList.remove("hidden");
      document.getElementById("statusLeitura").textContent = `✓ ${faturas.length} fatura(s) carregada(s).`;
      recalcular();
    }
  } catch (e) {
    localStorage.removeItem(STORAGE_KEY);
  }
}

function limparDadosLocais() {
  if (!confirm("Deseja apagar todas as faturas e restaurar os valores padrão?")) return;
  localStorage.removeItem(STORAGE_KEY);
  faturas = [];
  mapaAlocacaoAtual.clear();
  document.getElementById("renda").value = 5000;
  document.getElementById("essenciais").value = 3200;
  document.getElementById("reserva").value = 300;
  document.getElementById("simSaldo").value = "0";
  document.getElementById("fileInput").value = "";
  document.getElementById("resultadoCard").classList.add("hidden");
  document.getElementById("cardsIndividuaisSection").classList.add("hidden");
  document.getElementById("cardComparativoIndividualSim").classList.add("hidden");
  document.getElementById("boxSeletorFaturaSim").classList.add("hidden");
  document.getElementById("statusLeitura").textContent = "Dados limpos. Selecione novas faturas acima.";
  document.getElementById("statusSave").textContent = "✓ Dados limpos";
}

function abrirAba(idAba) {
  document.querySelectorAll(".tab-content").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.target === idAba);
  });
  const alvo = document.getElementById(idAba);
  if (alvo) alvo.classList.add("active");

  if (idAba === "abaSimulador") {
    atualizarSeletorSimulador();
    if (!faturas.length) {
      if (sanitizarNumero(document.getElementById("simSaldo").value) === 0) {
        document.getElementById("tituloSimulador").textContent =
          "Comparativo: Parcelamento de Fatura vs. Crédito Consignado / Portabilidade";
      }
    } else {
      const select = document.getElementById("selectFaturaSim");
      const escolhida = faturas.find((f) => f.id === select.value) || faturas[0];
      const restante = obterSaldoRestanteFatura(escolhida);
      const valBase = restante > 0 ? restante : escolhida.total;
      document.getElementById("simSaldo").value = valBase.toFixed(2);
      document.getElementById("tituloSimulador").textContent =
        `Detalhamento Individual: ${escolhida.instituicao} (${escolhida.arquivoOrigem})`;
    }
    simularCredito();
  }
}

function identificarBanco(texto, nomeArquivo) {
  const combinacao = `${texto.slice(0, 3000)} ${nomeArquivo}`;
  const mapa = [
    ["Nubank", /nubank|nu\s*pagamentos/i],
    ["Itaú", /ita[uú]|itaucard|personnalit[eé]|uniclass/i],
    ["Bradesco", /bradesco|bradescard|elo\s+bradesco/i],
    ["Banco do Brasil", /banco\s+do\s+brasil|ourocard/i],
    ["Santander", /santander|cart[oõ]es\s+way|sx\s+visa/i],
    ["Caixa", /caixa\s+econ[oô]mica|cart[oõ]es\s+caixa/i],
    ["Inter", /banco\s+inter|\binter\b/i],
    ["C6 Bank", /c6\s*bank|\bc6\b/i],
    ["XP", /banco\s+xp|xp\s+investimentos/i],
    ["BTG Pactual", /btg\s+pactual/i],
    ["Sicredi", /sicredi/i],
    ["Sicoob", /sicoob/i],
    ["Mercado Pago", /mercado\s+pago/i],
    ["PicPay", /picpay/i],
    ["Will Bank", /will\s*bank/i],
    ["Neon", /banco\s+neon|\bneon\b/i],
  ];
  for (const [nome, regex] of mapa) {
    if (regex.test(combinacao)) return nome;
  }
  return sanitizarTexto(nomeArquivo.replace(/\.(pdf|png|jpg|jpeg)$/i, ""), 22) || "Cartão";
}

async function obterWorkerOCR(statusEl, rotulo) {
  if (typeof Tesseract === "undefined") {
    throw new Error("Módulo OCR indisponível sem internet.");
  }
  if (!workerOCRCompartilhado) {
    statusEl.textContent = "Carregando motor OCR (apenas na 1ª leitura)...";
    workerOCRCompartilhado = await Tesseract.createWorker("por", 1, {
      logger: (m) => {
        if (m.status === "recognizing text" && typeof m.progress === "number") {
          const pct = Math.round(m.progress * 100);
          statusEl.textContent = `OCR rápido em "${sanitizarTexto(rotulo, 24)}": ${pct}%...`;
        }
      },
    });
  }
  return workerOCRCompartilhado;
}

async function executarOCRImagem(imagemFonte, statusEl, rotulo) {
  const worker = await obterWorkerOCR(statusEl, rotulo);
  const ret = await worker.recognize(imagemFonte);
  return ret.data.text || "";
}

async function extrairTextoArquivo(file, statusEl) {
  if (file.type.startsWith("image/")) {
    return await executarOCRImagem(file, statusEl, file.name);
  }

  if (typeof pdfjsLib === "undefined") {
    throw new Error("Leitor PDF indisponível offline.");
  }

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  let texto = "";
  const maxPaginasTexto = Math.min(pdf.numPages, 3);

  for (let i = 1; i <= maxPaginasTexto; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let ultimaY = null;
    let linhaAtual = [];
    for (const item of content.items) {
      const y = item.transform ? Math.round(item.transform[5]) : 0;
      if (ultimaY !== null && Math.abs(y - ultimaY) > 6) {
        texto += linhaAtual.join(" ") + "\n";
        linhaAtual = [];
      }
      linhaAtual.push(item.str);
      ultimaY = y;
    }
    if (linhaAtual.length) texto += linhaAtual.join(" ") + "\n";
  }

  if (texto.trim().length < 60) {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1.5 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    return await executarOCRImagem(canvas, statusEl, `${file.name} (Pág 1)`);
  }

  return texto;
}

function analisarTextoFatura(texto, nomeArquivo) {
  const instituicao = identificarBanco(texto, nomeArquivo);
  const linhas = texto.split(/\r?\n/);

  let valorTotal = 0;
  const regexRotuloTotal =
    /(?:total\s+(?:da\s+|desta\s+)?fatura|valor\s+total\s+(?:da\s+fatura|a\s+pagar)|total\s+a\s+pagar|saldo\s+devedor\s+atual)/i;
  const regexIgnorarLimite =
    /(?:limite\s+total|limite\s+dispon[ií]vel|limite\s+de\s+cr[eé]dito|limite\s+saque|fatura\s+anterior)/i;
  const regexValorMonetario = /(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/;

  for (let idx = 0; idx < linhas.length; idx++) {
    const linha = linhas[idx];
    if (regexIgnorarLimite.test(linha)) continue;
    if (regexRotuloTotal.test(linha)) {
      const bloco = `${linha} ${linhas[idx + 1] || ""}`;
      const match = bloco.match(regexValorMonetario);
      if (match) {
        const candidato = parseBRL(match[1]);
        if (candidato > 0) {
          valorTotal = candidato;
          break;
        }
      }
    }
  }

  if (valorTotal === 0) {
    const candidatosResumo = [];
    for (const linha of linhas.slice(0, 45)) {
      if (regexIgnorarLimite.test(linha)) continue;
      const matches = [...linha.matchAll(/(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/g)];
      for (const m of matches) {
        const v = parseBRL(m[1]);
        if (v >= 15 && v <= 100000) candidatosResumo.push(v);
      }
    }
    if (candidatosResumo.length) {
      valorTotal = Math.max(...candidatosResumo);
    }
  }

  let valorMinimo = 0;
  for (let idx = 0; idx < linhas.length; idx++) {
    const linha = linhas[idx];
    if (/(?:pagamento\s+m[ií]nimo|valor\s+m[ií]nimo|m[ií]nimo\s+a\s+pagar)/i.test(linha)) {
      const bloco = `${linha} ${linhas[idx + 1] || ""}`;
      const match = bloco.match(regexValorMonetario);
      if (match) {
        const candMin = parseBRL(match[1]);
        if (candMin > 0 && (valorTotal === 0 || candMin <= valorTotal)) {
          valorMinimo = candMin;
          break;
        }
      }
    }
  }
  if (valorMinimo === 0 && valorTotal > 0) {
    valorMinimo = Number((valorTotal * 0.15).toFixed(2));
  }

  const matchVenc = texto.match(/(?:vencimento|vence\s+em|data\s+de\s+vencimento)[^\d]{0,25}(\d{2}\/\d{2}\/\d{4})/i);
  const vencimento = matchVenc ? matchVenc[1] : "Não ident.";

  let jurosRotativo = 14.5;
  const matchJuros = texto.match(/(?:juros\s+do\s+rotativo|cr[eé]dito\s+rotativo)[^\d]{0,35}(\d{1,2}[,.]\d{1,2})\s*%/i);
  if (matchJuros) {
    const jParsed = sanitizarNumero(matchJuros[1].replace(",", "."), 1, 35);
    if (jParsed >= 2) jurosRotativo = jParsed;
  }

  return {
    id: gerarIdUnico(),
    arquivoOrigem: sanitizarTexto(nomeArquivo, 45),
    instituicao: sanitizarTexto(instituicao, 30),
    vencimento: sanitizarTexto(vencimento, 15),
    total: valorTotal,
    minimo: valorMinimo,
    juros: jurosRotativo,
  };
}

function definirEstadoBotoesProcessamento(bloqueado) {
  const btnProc = document.getElementById("btnProcessarAgora");
  const fileInp = document.getElementById("fileInput");
  btnProc.disabled = bloqueado;
  fileInp.disabled = bloqueado;
  btnProc.textContent = bloqueado
    ? "⏳ Lendo faturas, aguarde..."
    : "⚡ Processar Faturas e Gerar Plano";
}

async function processarListaArquivos(files) {
  if (processandoLote) return;
  const status = document.getElementById("statusLeitura");

  if (!files || !files.length) {
    if (faturas.length > 0) {
      document.getElementById("resultadoCard").classList.remove("hidden");
      document.getElementById("cardsIndividuaisSection").classList.remove("hidden");
      recalcular();
      status.textContent = `✓ Plano atualizado para ${faturas.length} fatura(s).`;
    } else {
      status.textContent = "Selecione primeiro os arquivos PDF/Imagem na caixa azul acima.";
    }
    return;
  }

  processandoLote = true;
  definirEstadoBotoesProcessamento(true);
  const inicio = performance.now();
  let processados = 0;

  try {
    const pdfs = files.filter((f) => f.type === "application/pdf" && f.size <= MAX_FILE_SIZE);
    const imagens = files.filter((f) => f.type !== "application/pdf" && f.size <= MAX_FILE_SIZE);

    if (pdfs.length > 0) {
      status.textContent = `Lendo ${pdfs.length} PDF(s) simultaneamente...`;
      const resultadosPDF = await Promise.allSettled(
        pdfs.map(async (file) => {
          const texto = await extrairTextoArquivo(file, status);
          return analisarTextoFatura(texto, file.name);
        })
      );

      for (const res of resultadosPDF) {
        if (res.status === "fulfilled") {
          faturas.push(res.value);
          processados++;
        }
      }
      if (processados > 0) {
        document.getElementById("resultadoCard").classList.remove("hidden");
        document.getElementById("cardsIndividuaisSection").classList.remove("hidden");
        recalcular();
      }
    }

    for (let idx = 0; idx < imagens.length; idx++) {
      const img = imagens[idx];
      try {
        status.textContent = `Lendo imagem ${idx + 1} de ${imagens.length}: "${sanitizarTexto(img.name, 25)}"...`;
        const texto = await extrairTextoArquivo(img, status);
        faturas.push(analisarTextoFatura(texto, img.name));
        processados++;
        document.getElementById("resultadoCard").classList.remove("hidden");
        document.getElementById("cardsIndividuaisSection").classList.remove("hidden");
        recalcular();
      } catch (err) {
        status.textContent = `Erro ao ler "${sanitizarTexto(img.name, 25)}".`;
      }
    }

    const segundos = ((performance.now() - inicio) / 1000).toFixed(1);
    if (processados > 0) {
      status.textContent = `✓ ${processados} fatura(s) lida(s) em ${segundos}s.`;
      atualizarSeletorSimulador(faturas[0].id);
    }
  } finally {
    document.getElementById("fileInput").value = "";
    processandoLote = false;
    definirEstadoBotoesProcessamento(false);
  }
}

async function processarArquivos(event) {
  const files = Array.from(event.target.files || []);
  await processarListaArquivos(files);
}

function adicionarLinhaManual() {
  const nova = {
    id: gerarIdUnico(),
    arquivoOrigem: "Lançamento Manual",
    instituicao: "Novo Cartão",
    vencimento: "10/01/2027",
    total: 1000,
    minimo: 150,
    juros: 14.5,
  };
  faturas.push(nova);
  document.getElementById("resultadoCard").classList.remove("hidden");
  document.getElementById("cardsIndividuaisSection").classList.remove("hidden");
  document.getElementById("statusLeitura").textContent = `✓ ${faturas.length} fatura(s) na lista.`;
  recalcular();
}

function removerLinhaPorId(id) {
  faturas = faturas.filter((f) => f.id !== id);
  salvarLocal();
  if (!faturas.length) {
    document.getElementById("resultadoCard").classList.add("hidden");
    document.getElementById("cardsIndividuaisSection").classList.add("hidden");
    document.getElementById("cardComparativoIndividualSim").classList.add("hidden");
    document.getElementById("boxSeletorFaturaSim").classList.add("hidden");
    document.getElementById("statusLeitura").textContent = "Nenhuma fatura na lista.";
  } else {
    recalcular();
  }
}

function atualizarCampoPorId(id, campo, valor) {
  const alvo = faturas.find((f) => f.id === id);
  if (!alvo) return;
  if (campo === "instituicao") {
    alvo[campo] = sanitizarTexto(valor, 30);
  } else if (campo === "vencimento") {
    alvo[campo] = sanitizarTexto(valor, 15);
  } else if (campo === "juros") {
    alvo[campo] = sanitizarNumero(valor, 0, 50);
  } else {
    alvo[campo] = sanitizarNumero(valor, 0, 10000000);
  }
  recalcular();
}

function criarInputTabela(tipo, valor, largura, onChangeFn, step = null) {
  const inp = document.createElement("input");
  inp.type = tipo;
  inp.value = valor;
  if (largura) inp.style.width = largura;
  if (step) inp.step = step;
  if (tipo === "number") inp.min = "0";
  inp.addEventListener("change", (e) => onChangeFn(e.target.value));
  return inp;
}

function obterSaldoRestanteFatura(fatura) {
  const pagar = mapaAlocacaoAtual.get(fatura.id) || 0;
  return Math.max(0, Number((fatura.total - pagar).toFixed(2)));
}

function abrirSimuladorIndividual(fatura) {
  atualizarSeletorSimulador(fatura.id);
  const restante = obterSaldoRestanteFatura(fatura);
  const valorSimular = restante > 0 ? restante : fatura.total;
  document.getElementById("simSaldo").value = valorSimular.toFixed(2);
  document.getElementById("tituloSimulador").textContent =
    `Detalhamento Individual: ${fatura.instituicao} (${fatura.arquivoOrigem})`;
  abrirAba("abaSimulador");
}

function atualizarSeletorSimulador(idSelecionado = null) {
  const box = document.getElementById("boxSeletorFaturaSim");
  const select = document.getElementById("selectFaturaSim");
  if (!faturas.length) {
    box.classList.add("hidden");
    return;
  }

  box.classList.remove("hidden");
  const valorAnterior = idSelecionado || select.value;
  select.textContent = "";

  faturas.forEach((f, index) => {
    const restante = obterSaldoRestanteFatura(f);
    const valBase = restante > 0 ? restante : f.total;
    const opt = document.createElement("option");
    opt.value = f.id;
    opt.textContent = `${index + 1}. ${f.instituicao} (${f.arquivoOrigem}) — Valor: ${formatBRL(valBase)}`;
    select.appendChild(opt);
  });

  if (valorAnterior && faturas.some((f) => f.id === valorAnterior)) {
    select.value = valorAnterior;
  }
}

function recalcular() {
  salvarLocal();
  if (!faturas.length) return;

  const renda = sanitizarNumero(document.getElementById("renda").value);
  const essenciais = sanitizarNumero(document.getElementById("essenciais").value);
  const reserva = sanitizarNumero(document.getElementById("reserva").value);
  const capacidade = Math.max(0, renda - essenciais - reserva);

  const totalDivida = faturas.reduce((acc, f) => acc + f.total, 0);
  const totalMinimos = faturas.reduce((acc, f) => acc + f.minimo, 0);
  const comp = renda > 0 ? ((totalDivida / renda) * 100).toFixed(1) : "0.0";

  document.getElementById("mCapacidade").textContent = formatBRL(capacidade);
  document.getElementById("mTotal").textContent = formatBRL(totalDivida);
  document.getElementById("mMinimos").textContent = formatBRL(totalMinimos);
  document.getElementById("mComp").textContent = `${comp}%`;

  const rankingIds = [...faturas]
    .sort((a, b) => b.juros - a.juros || a.total - b.total)
    .map((f) => f.id);

  mapaAlocacaoAtual.clear();
  const alerta = document.getElementById("alertaEstrategia");

  if (capacidade >= totalDivida) {
    faturas.forEach((f) => mapaAlocacaoAtual.set(f.id, f.total));
    setAlertaSeguro(
      alerta,
      "alert-ok",
      "Cenário Saudável:",
      "Sua capacidade cobre 100% das faturas isoladas sem comprometer suas despesas essenciais."
    );
  } else if (capacidade >= totalMinimos) {
    let excedente = capacidade - totalMinimos;
    for (const id of rankingIds) {
      const fat = faturas.find((f) => f.id === id);
      const base = fat.minimo;
      const faltante = Math.max(0, fat.total - base);
      const extra = Math.min(excedente, faltante);
      excedente -= extra;
      mapaAlocacaoAtual.set(id, Number((base + extra).toFixed(2)));
    }
    setAlertaSeguro(
      alerta,
      "alert-warn",
      "Atenção (Estratégia Avalanche Individualizada):",
      "Os mínimos de todas as faturas estão cobertos e o excedente foi direcionado prioritariamente para a fatura de maior taxa. Veja o plano individual de cada cartão abaixo."
    );
  } else {
    for (const f of faturas) {
      const peso = totalDivida > 0 ? f.total / totalDivida : 0;
      mapaAlocacaoAtual.set(f.id, Number((peso * capacidade).toFixed(2)));
    }
    setAlertaSeguro(
      alerta,
      "alert-crit",
      "Risco de Superendividamento:",
      "Capacidade inferior à soma dos mínimos. Aplicado rateio proporcional isonômico por fatura (Lei nº 14.181/2021) para repactuação individual."
    );
  }

  const tbody = document.getElementById("tabelaFaturas");
  const containerCards = document.getElementById("containerCardsIndividuais");
  tbody.textContent = "";
  containerCards.textContent = "";

  faturas.forEach((f) => {
    const pagar = mapaAlocacaoAtual.get(f.id) || 0;
    const restante = obterSaldoRestanteFatura(f);
    const ordemPrioridade = rankingIds.indexOf(f.id) + 1;

    const tr = document.createElement("tr");

    const tdInst = document.createElement("td");
    tdInst.appendChild(
      criarInputTabela("text", f.instituicao, null, (v) => atualizarCampoPorId(f.id, "instituicao", v))
    );
    const spanArq = document.createElement("span");
    spanArq.className = "file-ref";
    spanArq.textContent = `📄 ${f.arquivoOrigem}`;
    tdInst.appendChild(spanArq);

    const tdVenc = document.createElement("td");
    tdVenc.appendChild(
      criarInputTabela("text", f.vencimento, "95px", (v) => atualizarCampoPorId(f.id, "vencimento", v))
    );

    const tdTot = document.createElement("td");
    tdTot.appendChild(
      criarInputTabela("number", f.total, "100px", (v) => atualizarCampoPorId(f.id, "total", v), "10")
    );

    const tdMin = document.createElement("td");
    tdMin.appendChild(
      criarInputTabela("number", f.minimo, "90px", (v) => atualizarCampoPorId(f.id, "minimo", v), "10")
    );

    const tdJur = document.createElement("td");
    tdJur.appendChild(
      criarInputTabela("number", f.juros, "70px", (v) => atualizarCampoPorId(f.id, "juros", v), "0.1")
    );

    const tdPagar = document.createElement("td");
    const strongPagar = document.createElement("strong");
    strongPagar.textContent = formatBRL(pagar);
