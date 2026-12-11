"use strict";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

const STORAGE_KEY = "gestor_faturas_prod_v1";
const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

let deferredPrompt = null;
let faturas = [];
let ultimoSaldoRestanteTotal = 0;

function sanitizarNumero(val, min = 0, max = 10000000) {
  const n = parseFloat(val);
  if (isNaN(n) || !isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function sanitizarTexto(str, maxLen = 40) {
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
        instituicao: sanitizarTexto(f && f.instituicao, 30),
        vencimento: sanitizarTexto(f && f.vencimento, 15),
        total: sanitizarNumero(f && f.total),
        minimo: sanitizarNumero(f && f.minimo),
        juros: sanitizarNumero(f && f.juros, 0, 50),
      }));
      document.getElementById("resultadoCard").classList.remove("hidden");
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
  document.getElementById("renda").value = 5000;
  document.getElementById("essenciais").value = 3200;
  document.getElementById("reserva").value = 300;
  document.getElementById("resultadoCard").classList.add("hidden");
  document.getElementById("statusLeitura").textContent = "";
  document.getElementById("statusSave").textContent = "✓ Dados limpos";
}

function abrirAba(idAba) {
  document.querySelectorAll(".tab-content").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.target === idAba);
  });
  const alvo = document.getElementById(idAba);
  if (alvo) alvo.classList.add("active");
  if (idAba === "abaSimulador") simularCredito();
}

function identificarBanco(texto, nomeArquivo) {
  const mapa = [
    ["Nubank", /nubank|nu pagamentos/i],
    ["Itaú", /ita[uú]|itaucard/i],
    ["Bradesco", /bradesco|bradescard/i],
    ["Banco do Brasil", /banco do brasil|ourocard/i],
    ["Santander", /santander|way/i],
    ["Caixa", /caixa econ[oô]mica|cart[oõ]es caixa/i],
    ["Inter", /banco inter|\binter\b/i],
    ["C6 Bank", /c6 bank|\bc6\b/i],
    ["XP", /banco xp|xp investimentos/i],
    ["BTG Pactual", /btg pactual/i],
    ["Mercado Pago", /mercado pago/i],
    ["PicPay", /picpay/i],
  ];
  for (const [nome, regex] of mapa) {
    if (regex.test(texto)) return nome;
  }
  return sanitizarTexto(nomeArquivo.replace(/\.(pdf|png|jpg|jpeg)$/i, ""), 18) || "Cartão";
}

async function executarOCRImagem(imagemFonte, statusEl, nomeArquivo) {
  statusEl.textContent = `Executando OCR em "${sanitizarTexto(nomeArquivo, 30)}"...`;
  const worker = await Tesseract.createWorker("por");
  try {
    const ret = await worker.recognize(imagemFonte);
    return ret.data.text || "";
  } finally {
    await worker.terminate();
  }
}

async function extrairTextoArquivo(file, statusEl) {
  if (file.type.startsWith("image/")) {
    return await executarOCRImagem(file, statusEl, file.name);
  }

  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
  let texto = "";
  const maxPaginasTexto = Math.min(pdf.numPages, 15);
  for (let i = 1; i <= maxPaginasTexto; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    texto += content.items.map((item) => item.str).join(" ") + "\n";
  }

  if (texto.trim().length < 50) {
    let textoOCR = "";
    const limitePaginas = Math.min(pdf.numPages, 2);
    for (let i = 1; i <= limitePaginas; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      textoOCR += (await executarOCRImagem(canvas, statusEl, `${file.name} - Pág ${i}`)) + "\n";
    }
    return textoOCR;
  }

  return texto;
}

function analisarTextoFatura(texto, nomeArquivo) {
  const instituicao = identificarBanco(texto, nomeArquivo);
  const regexTotal =
    /(?:total\s+(?:da\s+)?fatura|valor\s+total|total\s+a\s+pagar)[^\d]{0,30}(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i;
  const matchTotal = texto.match(regexTotal);
  let valorTotal = matchTotal ? parseBRL(matchTotal[1]) : 0;

  if (valorTotal === 0) {
    const todos = [...texto.matchAll(/(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/g)]
      .map((m) => parseBRL(m[1]))
      .filter((v) => v >= 10 && v <= 500000);
    if (todos.length) valorTotal = Math.max(...todos);
  }

  const matchMin = texto.match(
    /(?:pagamento\s+m[ií]nimo|m[ií]nimo)[^\d]{0,30}(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i
  );
  const valorMinimo = matchMin ? parseBRL(matchMin[1]) : Number((valorTotal * 0.15).toFixed(2));

  const matchVenc = texto.match(/(?:vencimento|vence\s+em)[^\d]{0,20}(\d{2}\/\d{2}\/\d{4})/i);
  const vencimento = matchVenc ? matchVenc[1] : "Não ident.";

  return {
    instituicao: sanitizarTexto(instituicao, 30),
    vencimento: sanitizarTexto(vencimento, 15),
    total: valorTotal,
    minimo: valorMinimo,
    juros: 14.5,
  };
}

async function processarArquivos(event) {
  const files = Array.from(event.target.files || []);
  if (!files.length) return;
  const status = document.getElementById("statusLeitura");
  let processados = 0;

  for (const file of files) {
    if (file.size > MAX_FILE_SIZE) {
      status.textContent = `Arquivo "${sanitizarTexto(file.name, 25)}" ignorado por exceder 25 MB.`;
      continue;
    }
    try {
      status.textContent = `Processando "${sanitizarTexto(file.name, 25)}"...`;
      const texto = await extrairTextoArquivo(file, status);
      faturas.push(analisarTextoFatura(texto, file.name));
      processados++;
    } catch (err) {
      status.textContent = `Não foi possível ler "${sanitizarTexto(file.name, 25)}" (verifique se o PDF possui senha).`;
    }
  }

  if (processados > 0) {
    status.textContent = `${processados} arquivo(s) processado(s) com sucesso.`;
    document.getElementById("resultadoCard").classList.remove("hidden");
    recalcular();
  }
  event.target.value = "";
}

function adicionarLinhaManual() {
  faturas.push({
    instituicao: "Novo Cartão",
    vencimento: "10/01/2027",
    total: 1000,
    minimo: 150,
    juros: 14.5,
  });
  document.getElementById("resultadoCard").classList.remove("hidden");
  recalcular();
}

function removerLinha(idx) {
  faturas.splice(idx, 1);
  salvarLocal();
  if (!faturas.length) {
    document.getElementById("resultadoCard").classList.add("hidden");
  } else {
    recalcular();
  }
}

function atualizarCampo(idx, campo, valor) {
  if (campo === "instituicao") {
    faturas[idx][campo] = sanitizarTexto(valor, 30);
  } else if (campo === "vencimento") {
    faturas[idx][campo] = sanitizarTexto(valor, 15);
  } else if (campo === "juros") {
    faturas[idx][campo] = sanitizarNumero(valor, 0, 50);
  } else {
    faturas[idx][campo] = sanitizarNumero(valor, 0, 10000000);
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

  const indicesOrdenados = faturas
    .map((_, idx) => idx)
    .sort((a, b) => faturas[b].juros - faturas[a].juros || faturas[a].total - faturas[b].total);

  const alocacoes = new Array(faturas.length).fill(0);
  const alerta = document.getElementById("alertaEstrategia");

  if (capacidade >= totalDivida) {
    faturas.forEach((f, i) => (alocacoes[i] = f.total));
    setAlertaSeguro(
      alerta,
      "alert-ok",
      "Cenário Saudável:",
      "Sua capacidade cobre 100% das faturas sem comprometer suas despesas essenciais."
    );
  } else if (capacidade >= totalMinimos) {
    let excedente = capacidade - totalMinimos;
    for (const i of indicesOrdenados) {
      const base = faturas[i].minimo;
      const faltante = Math.max(0, faturas[i].total - base);
      const extra = Math.min(excedente, faltante);
      excedente -= extra;
      alocacoes[i] = Number((base + extra).toFixed(2));
    }
    setAlertaSeguro(
      alerta,
      "alert-warn",
      "Atenção (Estratégia Avalanche):",
      "Todos os mínimos estão cobertos e o saldo extra foi concentrado no cartão de maior juros. Parcele o saldo restante ou simule a troca por consignado na Aba 2."
    );
  } else {
    for (let i = 0; i < faturas.length; i++) {
      const peso = totalDivida > 0 ? faturas[i].total / totalDivida : 0;
      alocacoes[i] = Number((peso * capacidade).toFixed(2));
    }
    setAlertaSeguro(
      alerta,
      "alert-crit",
      "Risco de Superendividamento:",
      "Capacidade inferior à soma dos mínimos. Utilize o rateio proporcional abaixo para repactuação (Lei nº 14.181/2021) preservando seu mínimo existencial."
    );
  }

  const tbody = document.getElementById("tabelaFaturas");
  tbody.textContent = "";
  ultimoSaldoRestanteTotal = 0;

  faturas.forEach((f, i) => {
    const pagar = alocacoes[i];
    const restante = Math.max(0, Number((f.total - pagar).toFixed(2)));
    ultimoSaldoRestanteTotal += restante;

    const tr = document.createElement("tr");

    const tdInst = document.createElement("td");
    tdInst.appendChild(criarInputTabela("text", f.instituicao, null, (v) => atualizarCampo(i, "instituicao", v)));

    const tdVenc = document.createElement("td");
    tdVenc.appendChild(criarInputTabela("text", f.vencimento, "95px", (v) => atualizarCampo(i, "vencimento", v)));

    const tdTot = document.createElement("td");
    tdTot.appendChild(criarInputTabela("number", f.total, "100px", (v) => atualizarCampo(i, "total", v), "10"));

    const tdMin = document.createElement("td");
    tdMin.appendChild(criarInputTabela("number", f.minimo, "90px", (v) => atualizarCampo(i, "minimo", v), "10"));

    const tdJur = document.createElement("td");
    tdJur.appendChild(criarInputTabela("number", f.juros, "70px", (v) => atualizarCampo(i, "juros", v), "0.1"));

    const tdPagar = document.createElement("td");
    const strongPagar = document.createElement("strong");
    strongPagar.textContent = formatBRL(pagar);
    tdPagar.appendChild(strongPagar);

    const tdRest = document.createElement("td");
    tdRest.textContent = formatBRL(restante);

    const tdStatus = document.createElement("td");
    const badge = document.createElement("span");
    if (capacidade < totalMinimos) {
      badge.className = "badge b-crit";
      badge.textContent = "Repactuar";
    } else if (restante > 0) {
      badge.className = "badge b-warn";
      badge.textContent = "Parcelar Saldo";
    } else {
      badge.className = "badge b-ok";
      badge.textContent = "Quitar Integral";
    }
    tdStatus.appendChild(badge);

    const tdDel = document.createElement("td");
    const btnDel = document.createElement("button");
    btnDel.className = "btn-danger";
    btnDel.textContent = "✕";
    btnDel.addEventListener("click", () => removerLinha(i));
    tdDel.appendChild(btnDel);

    tr.append(tdInst, tdVenc, tdTot, tdMin, tdJur, tdPagar, tdRest, tdStatus, tdDel);
    tbody.appendChild(tr);
  });
}

function enviarSaldoParaSimulador() {
  if (ultimoSaldoRestanteTotal > 0) {
    document.getElementById("simSaldo").value = ultimoSaldoRestanteTotal.toFixed(2);
  }
  abrirAba("abaSimulador");
}

function calcularPrice(valor, taxaPercent, meses) {
  const i = taxaPercent / 100;
  if (i <= 0) return valor / meses;
  return (valor * (i * Math.pow(1 + i, meses))) / (Math.pow(1 + i, meses) - 1);
}

function simularCredito() {
  salvarLocal();
  const saldo = sanitizarNumero(document.getElementById("simSaldo").value);
  const prazo = Math.round(sanitizarNumero(document.getElementById("simPrazo").value, 1, 120));
  const tCartao = sanitizarNumero(document.getElementById("taxaCartao").value, 0, 50);
  const tConsig = sanitizarNumero(document.getElementById("taxaConsig").value, 0, 50);

  const pCartao = calcularPrice(saldo, tCartao, prazo);
  const totCartao = pCartao * prazo;
  const jCartao = Math.max(0, totCartao - saldo);

  const pConsig = calcularPrice(saldo, tConsig, prazo);
  const totConsig = pConsig * prazo;
  const jConsig = Math.max(0, totConsig - saldo);

  document.getElementById("resParcCartao").textContent = formatBRL(pCartao);
  document.getElementById("resTotCartao").textContent = formatBRL(totCartao);
  document.getElementById("resJurosCartao").textContent = formatBRL(jCartao);

  document.getElementById("resParcConsig").textContent = formatBRL(pConsig);
  document.getElementById("resTotConsig").textContent = formatBRL(totConsig);
  document.getElementById("resJurosConsig").textContent = formatBRL(jConsig);

  const economia = totCartao - totConsig;
  const veredito = document.getElementById("vereditoSimulador");
  if (economia > 0) {
    setAlertaSeguro(
      veredito,
      "alert-ok",
      "Troca Altamente Vantajosa:",
      `Quitar a fatura à vista usando a linha alternativa gera uma economia líquida de ${formatBRL(economia)} em juros e reduz sua parcela mensal em ${formatBRL(pCartao - pConsig)}.`
    );
  } else {
    setAlertaSeguro(
      veredito,
      "alert-warn",
      "Mantenha o Parcelamento da Fatura:",
      `Com as taxas informadas, o parcelamento direto no cartão é mais barato por ${formatBRL(Math.abs(economia))}.`
    );
  }

  const tbodyAmort = document.getElementById("tabelaAmortizacao");
  tbodyAmort.textContent = "";
  let saldoDevCartao = saldo;
  let saldoDevConsig = saldo;
  const iCartao = tCartao / 100;
  const iConsig = tConsig / 100;

  for (let m = 1; m <= prazo; m++) {
    const jurosMesCartao = saldoDevCartao * iCartao;
    const amortMesCartao = pCartao - jurosMesCartao;
    saldoDevCartao = Math.max(0, saldoDevCartao - amortMesCartao);

    const jurosMesConsig = saldoDevConsig * iConsig;
    const amortMesConsig = pConsig - jurosMesConsig;
    saldoDevConsig = Math.max(0, saldoDevConsig - amortMesConsig);

    const econAcum = (pCartao - pConsig) * m;

    const tr = document.createElement("tr");
    const valores = [
      `${m}º`,
      formatBRL(pCartao),
      formatBRL(jurosMesCartao),
      formatBRL(saldoDevCartao),
      formatBRL(pConsig),
      formatBRL(jurosMesConsig),
      formatBRL(saldoDevConsig),
      formatBRL(econAcum),
    ];

    valores.forEach((txt, idx) => {
      const td = document.createElement("td");
      if (idx === 0 || idx === 7) {
        const st = document.createElement("strong");
        st.textContent = txt;
        td.appendChild(st);
      } else {
        td.textContent = txt;
        if (idx === 2) td.className = "txt-danger";
        if (idx === 5) td.className = "txt-success";
      }
      tr.appendChild(td);
    });
    tbodyAmort.appendChild(tr);
  }
}

function sanitizarCelulaCSV(valor) {
  let s = String(valor || "").replace(/;/g, ",").replace(/[\r\n]+/g, " ").trim();
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return s;
}

function exportarCSV() {
  let csv = "Instituicao;Vencimento;Valor Total;Minimo;Juros %;Alocacao Sugerida;Saldo Restante\n";
  const rows = document.querySelectorAll("#tabelaFaturas tr");
  rows.forEach((tr, i) => {
    const tds = tr.querySelectorAll("td");
    csv +=
      [
        sanitizarCelulaCSV(faturas[i].instituicao),
        sanitizarCelulaCSV(faturas[i].vencimento),
        sanitizarCelulaCSV(faturas[i].total),
        sanitizarCelulaCSV(faturas[i].minimo),
        sanitizarCelulaCSV(faturas[i].juros),
        sanitizarCelulaCSV(tds[5].textContent),
        sanitizarCelulaCSV(tds[6].textContent),
      ].join(";") + "\n";
  });
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "plano_quitacao_faturas.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}

// Vinculação estrita de eventos (Strict CSP)
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  const btn = document.getElementById("btnInstalar");
  btn.style.display = "inline-flex";
});

window.addEventListener("DOMContentLoaded", () => {
  document.getElementById("modoPrivado").addEventListener("change", alternarModoPrivado);
  document.getElementById("btnLimpar").addEventListener("click", limparDadosLocais);
  document.getElementById("btnInstalar").addEventListener("click", async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    document.getElementById("btnInstalar").style.display = "none";
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => abrirAba(btn.dataset.target));
  });

  ["renda", "essenciais", "reserva"].forEach((id) => {
    document.getElementById(id).addEventListener("input", recalcular);
  });

  document.getElementById("fileInput").addEventListener("change", processarArquivos);
  document.getElementById("btnAddCartao").addEventListener("click", adicionarLinhaManual);
  document.getElementById("btnExportarCSV").addEventListener("click", exportarCSV);
  document.getElementById("btnEnviarSimulador").addEventListener("click", enviarSaldoParaSimulador);

  ["simSaldo", "simPrazo", "taxaCartao", "taxaConsig"].forEach((id) => {
    document.getElementById(id).addEventListener("input", simularCredito);
  });

  carregarLocal();
});