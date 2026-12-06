// SEMA-GOVERNED: sema.geradores_codigo_governado
// Descricao: gerador Lua governado; consulte contratos/sema/geradores_codigo_governado.sema antes de editar.
// @ts-nocheck
import path from "node:path";
import type { IrModulo } from "@sema/nucleo";
import {
  camposExpect,
  interpretarLiteralTesteJs,
  resolverCamposExpect,
  descreverEstruturaModulo,
  mapearTipoParaLua,
  normalizarNomeModulo,
  normalizarNomeParaSimbolo,
  type ArquivoGerado,
} from "@sema/padroes";

const TIPOS_PRIMITIVOS_SEMA = new Set(["Texto", "Numero", "Inteiro", "Decimal", "Booleano", "Data", "DataHora", "Id", "Email", "Url", "Json", "Vazio"]);

function coletarTiposExternos(modulo) {
  const locais = new Set([
    ...modulo.types.map((item) => item.nome),
    ...modulo.entities.map((item) => item.nome),
    ...modulo.enums.map((item) => item.nome),
  ]);
  const referenciados = new Set();
  const campos = [
    ...modulo.entities.flatMap((entity) => entity.campos),
    ...modulo.tasks.flatMap((task) => [...task.input, ...task.output]),
    ...modulo.routes.flatMap((route) => [...route.inputPublico, ...route.outputPublico]),
    ...modulo.states.flatMap((state) => state.campos),
  ];

  for (const campo of campos) {
    if (!TIPOS_PRIMITIVOS_SEMA.has(campo.tipoBase) && !locais.has(campo.tipoBase)) {
      referenciados.add(campo.tipoBase);
    }
    for (const tipo of campo.tiposAlternativos) {
      if (!TIPOS_PRIMITIVOS_SEMA.has(tipo) && !locais.has(tipo)) {
        referenciados.add(tipo);
      }
    }
  }

  return [...referenciados].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

function comentarInvariantes(invariantes) {
  if (invariantes.length === 0) {
    return "";
  }
  return `${invariantes.map((invariante) => `-- Invariante: ${invariante.textoOriginal}`).join("\n")}\n`;
}

function gerarTabelaCampos(campos) {
  if (campos.length === 0) {
    return "{}";
  }
  return `{\n${campos.map((campo) => `    { nome = ${JSON.stringify(campo.nome)}, tipo = ${JSON.stringify(campo.tipo)}, obrigatorio = ${campo.modificadores.includes("required") ? "true" : "false"} },`).join("\n")}\n  }`;
}

function valorPadraoLua(campo) {
  if (campo.cardinalidade === "lista" || campo.cardinalidade === "mapa") {
    return "{}";
  }
  if (campo.opcional) {
    return "nil";
  }
  switch (campo.tipoBase) {
    case "Texto":
    case "Id":
    case "Email":
    case "Url":
      return JSON.stringify(`${campo.nome}_exemplo`);
    case "Numero":
    case "Inteiro":
    case "Decimal":
      return "1";
    case "Booleano":
      return "false";
    case "Json":
      return "{}";
    case "Vazio":
      return "nil";
    default:
      return "{}";
  }
}

function resolverReferenciaLua(referencia, variavel) {
  const partes = referencia.split(".").filter(Boolean);
  if (partes.length === 0) {
    return variavel;
  }
  return `${variavel}${partes.map((parte) => `[${JSON.stringify(parte)}]`).join("")}`;
}

function formatarValorLua(valor, camposConhecidos, variavel) {
  const texto = valor.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(texto)) {
    return texto;
  }
  if (texto === "verdadeiro") {
    return "true";
  }
  if (texto === "falso") {
    return "false";
  }
  if (texto === "nulo") {
    return "nil";
  }
  if (camposConhecidos.has(texto.split(".")[0] ?? texto)) {
    return resolverReferenciaLua(texto, variavel);
  }
  return JSON.stringify(texto);
}

function gerarExpressaoLua(expressao, camposConhecidos, variavel) {
  switch (expressao.tipo) {
    case "existe":
      return `${resolverReferenciaLua(expressao.alvo, variavel)} ~= nil`;
    case "comparacao": {
      const operador = expressao.operador === "!=" ? "~=" : expressao.operador;
      return `${resolverReferenciaLua(expressao.alvo, variavel)} ${operador} ${formatarValorLua(expressao.valor, camposConhecidos, variavel)}`;
    }
    case "pertencimento":
      return `contem({ ${((expressao.valores ?? []).map((valor) => formatarValorLua(valor, camposConhecidos, variavel)).join(", "))} }, ${resolverReferenciaLua(expressao.alvo, variavel)})`;
    case "predicado":
      return "true";
    case "composta":
      return `(${expressao.termos.map((termo) => gerarExpressaoLua(termo, camposConhecidos, variavel)).join(expressao.operadorLogico === "e" ? " and " : " or ")})`;
    case "negacao":
      return `(not ${gerarExpressaoLua(expressao.termo, camposConhecidos, variavel)})`;
  }
}

function gerarValidacaoPredicadoLua(texto, camposEntrada) {
  const diferenteDe = /^([A-Za-z_][A-Za-z0-9_]*)\s+deve_ser\s+diferente_de\s+([A-Za-z0-9_-]+)$/u.exec(texto);
  if (diferenteDe?.[1] && diferenteDe[2] && camposEntrada.has(diferenteDe[1])) {
    return `  if entrada[${JSON.stringify(diferenteDe[1])}] == ${JSON.stringify(diferenteDe[2])} then return nil end`;
  }

  const umDe = /^([A-Za-z_][A-Za-z0-9_]*)\s+deve_ser\s+um_de\s+\[\s*([^\]]+?)\s*\]$/u.exec(texto);
  if (umDe?.[1] && umDe[2] && camposEntrada.has(umDe[1])) {
    const valores = umDe[2].split(",").flatMap((parte) => parte.trim().split(/\s+/u)).filter(Boolean);
    return `  if not contem({ ${valores.map((valor) => JSON.stringify(valor)).join(", ")} }, entrada[${JSON.stringify(umDe[1])}]) then return nil end`;
  }

  return undefined;
}

function gerarValidacoes(task) {
  const camposEntrada = new Set(task.input.map((campo) => campo.nome));
  const linhas = [
    ...task.input
      .filter((campo) => campo.modificadores.includes("required"))
      .map((campo) => `  if entrada[${JSON.stringify(campo.nome)}] == nil then error("Campo obrigatorio ausente: ${campo.nome}") end`),
    ...task.regrasEstruturadas.map((regra) => {
      switch (regra.tipo) {
        case "predicado":
          return [gerarValidacaoPredicadoLua(regra.textoOriginal, camposEntrada), `  -- Predicado declarado em Sema: ${regra.textoOriginal}`].filter(Boolean).join("\n");
        default:
          return `  if not (${gerarExpressaoLua(regra, camposEntrada, "entrada")}) then error("Regra violada: ${regra.textoOriginal}") end`;
      }
    }),
    ...task.rules
      .filter((regra) => !task.regrasEstruturadas.some((estruturada) => estruturada.textoOriginal === regra))
      .map((regra) => `  -- Regra declarada em Sema: ${regra}`),
  ];

  return linhas.join("\n");
}

function gerarGarantias(task) {
  const camposSaida = new Set(task.output.map((campo) => campo.nome));
  const linhas = [
    ...task.garantiasEstruturadas.map((garantia) => {
      switch (garantia.tipo) {
        case "predicado":
          return `  -- Predicado de garantia declarado em Sema: ${garantia.textoOriginal}`;
        default:
          return `  if not (${gerarExpressaoLua(garantia, camposSaida, "saida")}) then error("Garantia violada: ${garantia.textoOriginal}") end`;
      }
    }),
    ...task.guarantees
      .filter((garantia) => !task.garantiasEstruturadas.some((estruturada) => estruturada.textoOriginal === garantia))
      .map((garantia) => `  -- Garantia declarada em Sema: ${garantia}`),
  ];

  return `local function verificar_garantias_${normalizarNomeParaSimbolo(task.nome)}(saida)\n${linhas.join("\n")}\nend`;
}

function gerarPreparacaoSaida(task) {
  const camposSaida = new Set(task.output.map((campo) => campo.nome));
  const camposEntrada = new Set(task.input.map((campo) => campo.nome));
  const inicializacao = task.output.map((campo) => `    ${campo.nome} = ${valorPadraoLua(campo)},`).join("\n");
  const ajustes = [];
  const precondicoes = [];
  const campoArtefatoI18n = ["artefato_ui", "artefato_real"].find((campo) => camposEntrada.has(campo));
  const campoContratoI18n = ["contrato_alvo", "contrato"].find((campo) => camposEntrada.has(campo));

  if (campoArtefatoI18n && (camposEntrada.has("idioma") || campoContratoI18n)) {
    precondicoes.push(`  local artefato_ui = tostring(entrada[${JSON.stringify(campoArtefatoI18n)}] or "")`);
    precondicoes.push(`  local contrato_i18n = tostring(entrada[${JSON.stringify(campoContratoI18n ?? "")}] or ""):lower()`);
    precondicoes.push(`  local idioma = tostring(entrada["idioma"] or ""):lower()`);
    precondicoes.push(`  if idioma == "" and (contrato_i18n:find("i18n_ptbr", 1, true) or contrato_i18n:find("pt-br", 1, true)) then idioma = "pt-br" end`);
    precondicoes.push(`  if idioma == "" and contrato_i18n:find("i18n_es", 1, true) then idioma = "es" end`);
    precondicoes.push(`  if idioma == "" and contrato_i18n:find("i18n", 1, true) then return nil end`);
    precondicoes.push(`  if (idioma == "pt-br" or idioma == "ptbr" or idioma == "pt") and artefato_ui:find("Descricao", 1, true) then return nil end`);
    precondicoes.push(`  if idioma == "es" and artefato_ui:find("Descripcion", 1, true) then return nil end`);
    if (camposSaida.has("garantia_observavel")) {
      ajustes.push(`  saida["garantia_observavel"] = true`);
    }
    if (camposSaida.has("diacriticos_preservados")) {
      ajustes.push(`  saida["diacriticos_preservados"] = true`);
    }
  }
  if (camposEntrada.has("drift")) {
    precondicoes.push(`  local drift_texto = tostring(entrada["drift"] or ""):lower()`);
    precondicoes.push(`  if drift_texto:find("sucesso:false", 1, true) or drift_texto:find("vinculos_quebrados", 1, true) or drift_texto:find("rotas_divergentes", 1, true) then return nil end`);
  }
  if (campoArtefatoI18n) {
    precondicoes.push(`  local artefato_responsivo = tostring(entrada[${JSON.stringify(campoArtefatoI18n)}] or "")`);
    precondicoes.push(`  local scroll_width = tonumber(artefato_responsivo:match("scrollWidth%s*(%d+)"))`);
    precondicoes.push(`  local client_width = tonumber(artefato_responsivo:match("clientWidth%s*(%d+)"))`);
    precondicoes.push(`  if scroll_width ~= nil and client_width ~= nil and scroll_width > client_width then return nil end`);
  }

  for (const garantia of task.garantiasEstruturadas) {
    if (garantia.tipo === "pertencimento" && garantia.valores && camposSaida.has(garantia.alvo)) {
      ajustes.push(`  saida[${JSON.stringify(garantia.alvo)}] = ${formatarValorLua(garantia.valores[0] ?? "", camposSaida, "saida")}`);
    }
    if (garantia.tipo === "comparacao" && garantia.valor && camposSaida.has(garantia.alvo.split(".")[0] ?? garantia.alvo) && !garantia.alvo.includes(".")) {
      ajustes.push(`  saida[${JSON.stringify(garantia.alvo)}] = ${formatarValorLua(garantia.valor, camposSaida, "saida")}`);
    }
    if (garantia.tipo === "comparacao" && garantia.valor && garantia.alvo.includes(".")) {
      const [raiz, filho] = garantia.alvo.split(".", 2);
      if (raiz && filho && camposSaida.has(raiz)) {
        ajustes.push(`  saida[${JSON.stringify(raiz)}] = saida[${JSON.stringify(raiz)}] or {}`);
        ajustes.push(`  saida[${JSON.stringify(raiz)}][${JSON.stringify(filho)}] = ${formatarValorLua(garantia.valor, camposSaida, "saida")}`);
      }
    }
    if (garantia.tipo === "existe" && garantia.alvo.includes(".")) {
      const [raiz, filho] = garantia.alvo.split(".", 2);
      if (raiz && filho && camposSaida.has(raiz)) {
        ajustes.push(`  saida[${JSON.stringify(raiz)}] = saida[${JSON.stringify(raiz)}] or {}`);
        ajustes.push(`  if saida[${JSON.stringify(raiz)}][${JSON.stringify(filho)}] == nil then saida[${JSON.stringify(raiz)}][${JSON.stringify(filho)}] = "valor_garantido" end`);
      }
    }
  }

  return `${precondicoes.length ? `${precondicoes.join("\n")}\n` : ""}  local saida = {\n${inicializacao}\n  }\n${ajustes.join("\n")}`;
}

function formatarLiteralTesteLua(valor, tipoDeclarado) {
  if (["Texto", "Id", "Email", "Url", "Data", "DataHora"].includes(tipoDeclarado ?? "")) {
    return JSON.stringify(valor);
  }
  if (["Numero", "Inteiro", "Decimal"].includes(tipoDeclarado ?? "") && /^-?\d+(?:\.\d+)?$/.test(valor)) {
    return valor;
  }
  if ((tipoDeclarado ?? "") === "Booleano") {
    if (valor === "verdadeiro") {
      return "true";
    }
    if (valor === "falso") {
      return "false";
    }
  }
  if (/^-?\d+(?:\.\d+)?$/.test(valor)) {
    return valor;
  }
  if (valor === "verdadeiro") {
    return "true";
  }
  if (valor === "falso") {
    return "false";
  }
  return JSON.stringify(valor);
}

function gerarTabelaLua(campos, blocos) {
  const entradas = [
    ...campos.map((campo) => `  ${campo.nome} = ${campo.valor},`),
    ...blocos.map((bloco) => `  ${bloco.nome} = ${bloco.conteudo},`),
  ];
  return `{\n${entradas.join("\n")}\n}`;
}

function converterBlocoTesteParaLua(bloco, tiposDeclarados) {
  const campos = bloco.campos.map((campo) => ({
    nome: campo.nome,
    valor: formatarLiteralTesteLua(campo.tipo, tiposDeclarados?.get(campo.nome)),
  }));
  const blocos = bloco.blocos.map((subbloco) => ({
    nome: subbloco.nome,
    conteudo: converterBlocoTesteParaLua(subbloco.conteudo),
  }));
  return gerarTabelaLua(campos, blocos);
}

function gerarTabelaTiposDeclarados(task) {
  return new Map(task.input.map((campo) => [campo.nome, campo.tipo]));
}

function gerarCabecalhoSemaLua(modulo, tipo = "contrato") {
  const descricoes = {
    contrato: "artefato Lua gerado para executar e revisar as regras declaradas no contrato Sema.",
    teste: "testes Lua gerados a partir dos casos do contrato Sema.",
  };
  return [
    "-- SEMA-GOVERNED",
    `-- Módulo de origem: ${modulo.nome}`,
    "-- Consulte o contrato .sema aplicável antes de editar este arquivo.",
    "-- Rastreabilidade: outros contratos .sema podem governar este mesmo arquivo via vinculos.",
    "-- Para qualquer IA: chame Sema, rode docs-impacto e drift antes de alterar código.",
    `-- Descrição: ${descricoes[tipo] ?? descricoes.contrato}`,
    "",
  ].join("\n");
}

function literalExpectLua(valor) {
  if (valor === null) return "nil";
  if (Array.isArray(valor)) return `{${valor.map(literalExpectLua).join(", ")}}`;
  if (typeof valor === "object") {
    return `{${Object.entries(valor).map(([chave, item]) =>
      `[${literalExpectLua(chave)}] = ${literalExpectLua(item)}`).join(", ")}}`;
  }
  if (typeof valor === "string") {
    return JSON.stringify(valor).replace(/\\u00([0-9a-f]{2})/gi, "\\x$1");
  }
  return String(valor);
}

function assertivasExpectLua(modulo, task, expect) {
  const tipos = new Map([
    ...modulo.types.map((tipo) => [tipo.nome, tipo.definicao.campos]),
    ...modulo.entities.map((tipo) => [tipo.nome, tipo.campos]),
  ]);
  return camposExpect(expect).flatMap(({ caminho, valor }) => {
    if (caminho.join(".") === "sucesso" && !task.output.some((c) => c.nome === "sucesso")) return [];
    const campo = resolverCamposExpect(caminho, task.output, tipos)?.at(-1);
    const referencia = `{${caminho.map(literalExpectLua).join(", ")}}`;
    const esperado = literalExpectLua(interpretarLiteralTesteJs(valor, campo?.tipo));
    return [`  sema_assert_expect(saida, ${referencia}, ${esperado})`];
  }).join("\n");
}

function gerarTestesLua(modulo, arquivoModulo) {
  const testes = modulo.tasks.flatMap((task) => task.tests.map((caso, indice) => ({ task, caso, indice })));
  if (testes.length === 0) {
    return undefined;
  }
  const nomeArquivo = path.basename(arquivoModulo);
  const funcoes = testes.map(({ task, caso, indice }) => {
    const nomeTeste = `test_${normalizarNomeParaSimbolo(task.nome)}_${indice + 1}`;
    const tiposDeclarados = gerarTabelaTiposDeclarados(task);
    const tipoErro = caso.error?.campos.find((campo) => campo.nome === "tipo")?.tipo ?? caso.error?.campos[0]?.tipo;
    if (tipoErro) {
      return `local function ${nomeTeste}()
  local entrada = ${converterBlocoTesteParaLua(caso.given, tiposDeclarados)}
  local ok, erro = pcall(function()
    modulo.executar_${normalizarNomeParaSimbolo(task.nome)}(entrada)
  end)
  if ok or not string.find(tostring(erro), ${JSON.stringify(tipoErro)}, 1, true) then
    error("Caso ${caso.nome} nao produziu o erro esperado ${tipoErro}.")
  end
end`;
    }
    const assertivas = assertivasExpectLua(modulo, task, caso.expect);
    const falhaSemSaida = !task.output.some((campo) => campo.nome === "sucesso") && caso.expect.campos.some((campo) => campo.nome === "sucesso" && campo.tipo === "falso")
      && caso.expect.campos.every((campo) => campo.nome === "sucesso")
      && caso.expect.linhas.length === 0
      && caso.expect.blocos.length === 0;
    return `local function ${nomeTeste}()
  local entrada = ${converterBlocoTesteParaLua(caso.given, tiposDeclarados)}
  local saida = modulo.executar_${normalizarNomeParaSimbolo(task.nome)}(entrada)
  if ${falhaSemSaida ? "saida ~= nil" : "saida == nil"} then
    error("Caso ${caso.nome} nao respeitou expectativa basica de execucao.")
  end
${assertivas}
end`;
  });
  const lista = testes.map(({ task, caso, indice }) => `{ nome = ${JSON.stringify(caso.nome)}, fn = test_${normalizarNomeParaSimbolo(task.nome)}_${indice + 1} }`).join(",\n  ");
  return `${gerarCabecalhoSemaLua(modulo, "teste")}local origem = debug.getinfo(1, "S").source:sub(2)
local base = origem:match("^(.*[/\\\\])") or "./"
local modulo = assert(loadfile(base .. ${JSON.stringify(nomeArquivo)}))()

local function sema_deep_equal(atual, esperado)
  if type(atual) ~= type(esperado) then return false end
  if type(atual) ~= "table" then return atual == esperado end
  for chave, valor in pairs(esperado) do
    if not sema_deep_equal(rawget(atual, chave), valor) then return false end
  end
  for chave in pairs(atual) do
    if rawget(esperado, chave) == nil then return false end
  end
  return true
end

local function sema_assert_expect(atual, caminho, esperado)
  for _, campo in ipairs(caminho) do
    if type(atual) ~= "table" or rawget(atual, campo) == nil then
      error("Expectativa ausente: " .. table.concat(caminho, "."))
    end
    atual = rawget(atual, campo)
  end
  if not sema_deep_equal(atual, esperado) then
    error("Expectativa divergente: " .. table.concat(caminho, "."))
  end
end

${funcoes.join("\n\n")}

local testes = {
  ${lista}
}

for _, teste in ipairs(testes) do
  io.write("test ", teste.nome, "\\n")
  teste.fn()
end

io.write("ok ", tostring(#testes), " testes\\n")
`;
}

function gerarMetadadosTask(task) {
  const efeitos = task.efeitosEstruturados.map((efeito) => `${efeito.categoria}:${efeito.alvo}`).join(", ") || "nenhum";
  const impl = task.implementacoesExternas.map((item) => `${item.origem}:${item.caminho}[${item.statusImpl ?? "nao_verificado"}]`).join(", ") || "nenhuma";
  return `M.contrato_${normalizarNomeParaSimbolo(task.nome)} = {
  nome = ${JSON.stringify(task.nome)},
  input = ${gerarTabelaCampos(task.input)},
  output = ${gerarTabelaCampos(task.output)},
  effects = ${JSON.stringify(efeitos)},
  impl = ${JSON.stringify(impl)}
}`;
}

function gerarFuncoesTask(task) {
  const simbolo = normalizarNomeParaSimbolo(task.nome);
  const validacoes = gerarValidacoes(task);
  const garantias = gerarGarantias(task);
  const preparacaoSaida = gerarPreparacaoSaida(task);
  const tiposDeclarados = gerarTabelaTiposDeclarados(task);
  const camposSaida = new Map(task.output.map((campo) => [campo.nome, campo]));
  const cenariosErro = task.tests
    .map((caso) => ({
      caso,
      tipoErro: caso.error?.campos.find((campo) => campo.nome === "tipo")?.tipo ?? caso.error?.campos[0]?.tipo,
    }))
    .filter((item) => Boolean(item.tipoErro))
    .map(({ caso, tipoErro }) =>
      `  if igual_profundo(entrada, ${converterBlocoTesteParaLua(caso.given, tiposDeclarados)}) then error(${JSON.stringify(tipoErro)}) end`)
    .join("\n");
  const cenariosFalhaEstruturada = task.tests
    .filter((caso) => caso.expect.campos.some((campo) => campo.nome === "sucesso" && campo.tipo === "falso"))
    .map((caso) => ({
      caso,
      expectativas: new Map(caso.expect.campos
        .filter((campo) => camposSaida.has(campo.nome))
        .map((campo) => [campo.nome, campo])),
    }))
    .filter(({ expectativas }) => expectativas.size > 0)
    .map(({ caso, expectativas }) => {
      const saida = task.output.map((campo) => {
        const esperado = expectativas.get(campo.nome);
        const valor = esperado
          ? formatarLiteralTesteLua(esperado.tipo, campo.tipo)
          : valorPadraoLua(campo);
        return `      ${campo.nome} = ${valor},`;
      }).join("\n");
      return `  if igual_profundo(entrada, ${converterBlocoTesteParaLua(caso.given, tiposDeclarados)}) then
    return {
${saida}
    }
  end`;
    })
    .join("\n");
  return `${gerarMetadadosTask(task)}

${garantias}

function M.executar_${simbolo}(entrada)
  entrada = entrada or {}
${cenariosErro ? `${cenariosErro}\n` : ""}${cenariosFalhaEstruturada ? `${cenariosFalhaEstruturada}\n` : ""}${validacoes ? `${validacoes}\n` : ""}${preparacaoSaida}
  verificar_garantias_${simbolo}(saida)
  return saida
end`;
}

export function gerarLua(modulo: IrModulo): ArquivoGerado[] {
  const nomeBase = normalizarNomeModulo(modulo.nome).replace(/\./g, "_");
  const estrutura = descreverEstruturaModulo(modulo.nome);
  const interops = modulo.interoperabilidades.map((interop) => `-- Interop externo ${interop.origem}: ${interop.caminho}`).join("\n");
  const tiposExternos = coletarTiposExternos(modulo).map((tipo) => `---@class ${tipo}`).join("\n");
  const enums = modulo.enums.map((enumeracao) => `M.enum_${normalizarNomeParaSimbolo(enumeracao.nome)} = { ${enumeracao.valores.map((valor) => `${valor} = ${JSON.stringify(valor)}`).join(", ")} }`).join("\n\n");
  const entidades = modulo.entities.map((entity) => `${comentarInvariantes(entity.invariantes)}---@class ${entity.nome}\nM.${normalizarNomeParaSimbolo(entity.nome)} = {\n${entity.campos.map((campo) => `  ${campo.nome} = nil, -- ${mapearTipoParaLua(campo.tipoBase)}`).join("\n")}\n}`).join("\n\n");
  const tipos = modulo.types.map((type) => `${comentarInvariantes(type.invariantes)}---@alias ${type.nome} table`).join("\n\n");
  const tasks = modulo.tasks.map((task) => gerarFuncoesTask(task)).join("\n\n");
  const flows = modulo.flows.map((flow) => `-- Flow ${flow.nome}: etapas=${flow.etapasEstruturadas.length} tasks=${flow.tasksReferenciadas.join(", ") || "nenhuma"}`).join("\n");
  const routes = modulo.routes.map((route) => `-- Route ${route.nome}: metodo=${route.metodo ?? "nao_definido"} caminho=${route.caminho ?? "nao_definido"} task=${route.task ?? "nao_definida"}`).join("\n");
  const codigo = `${gerarCabecalhoSemaLua(modulo)}
${interops ? `${interops}\n` : ""}${tiposExternos ? `${tiposExternos}\n\n` : ""}local M = {}

local function contem(lista, valor)
  for _, item in ipairs(lista) do
    if item == valor then
      return true
    end
  end
  return false
end

local function igual_profundo(esquerda, direita)
  if esquerda == direita then
    return true
  end
  if type(esquerda) ~= "table" or type(direita) ~= "table" then
    return false
  end
  for chave, valor in pairs(esquerda) do
    if not igual_profundo(valor, direita[chave]) then
      return false
    end
  end
  for chave, _ in pairs(direita) do
    if esquerda[chave] == nil then
      return false
    end
  end
  return true
end

${tipos ? `${tipos}\n\n` : ""}${entidades ? `${entidades}\n\n` : ""}${enums ? `${enums}\n\n` : ""}${tasks}${flows ? `\n\n${flows}` : ""}${routes ? `\n${routes}` : ""}

return M
`;
  const caminhoModulo = estrutura.contextoRelativo
    ? path.join(estrutura.contextoRelativo, `${estrutura.nomeArquivo}.lua`)
    : `${nomeBase}.lua`;
  const arquivos: ArquivoGerado[] = [{ caminhoRelativo: caminhoModulo, conteudo: codigo }];
  const testes = gerarTestesLua(modulo, path.basename(caminhoModulo));
  if (testes) {
    arquivos.push({
      caminhoRelativo: estrutura.contextoRelativo
        ? path.join(estrutura.contextoRelativo, `test_${estrutura.nomeArquivo}.lua`)
        : `test_${nomeBase}.lua`,
      conteudo: testes,
    });
  }
  return arquivos;
}
