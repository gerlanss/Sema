// SEMA-GOVERNED: sema.produto.geradores_codigo_governado
// Contrato: contratos/sema/geradores_codigo_governado.sema
// Descrição: guarda comum para asserções de campos esperados em JavaScript e TypeScript.

type CampoTeste = { nome: string; tipo: string };
type BlocoTeste = {
  campos: readonly CampoTeste[];
  blocos: readonly { nome: string; conteudo: BlocoTeste }[];
};

export function gerarAssertivasExpectativasJs(
  bloco: BlocoTeste,
  saida: Map<string, string>,
  tipos: Map<string, Map<string, string>>,
): string[] {
  const linhas: string[] = [];

  function visitar(atual: BlocoTeste, prefixo: string[]): void {
    for (const campo of atual.campos) {
      const caminho = [...prefixo, ...campo.nome.split(".")];
      const nome = caminho.join(".");
      const raiz = caminho[0]!;
      const mensagem = JSON.stringify(`Expectativa divergente: ${nome}`);
      if (nome === "sucesso" && !saida.has(raiz)) {
        // Alias histórico de sucesso, não um campo do resultado.
        linhas.push(`  assert.equal(resultado != null, ${renderizarLiteralTesteJs(campo.tipo, "Booleano")}, ${mensagem});`);
        continue;
      }
      let tipo = saida.get(raiz);
      for (const chave of caminho.slice(1)) tipo = (tipo && tipos.get(tipo)?.get(chave)) || undefined;
      linhas.push(`  assert.deepEqual(semaLerExpectativa(resultado, ${JSON.stringify(caminho)}), ${renderizarLiteralTesteJs(campo.tipo, tipo)}, ${mensagem});`);
    }
    for (const filho of atual.blocos) visitar(filho.conteudo, [...prefixo, ...filho.nome.split(".")]);
  }

  visitar(bloco, []);
  return linhas.length ? linhas : ["  assert.ok(resultado !== undefined);"];
}

export function gerarLeitorExpectativaJs(typescript = false): string {
  return `
function semaLerExpectativa(resultado${typescript ? ": unknown" : ""}, caminho${typescript ? ": string[]" : ""}) {
  let atual = resultado;
  for (const campo of caminho) {
    if (atual === null || typeof atual !== "object" || !Object.prototype.hasOwnProperty.call(atual, campo)) return undefined;
    atual = Reflect.get(atual, campo);
  }
  return atual;
}
`;
}

export function removerAspasExternas(valor: string): string {
  const texto = valor.trim();
  if (
    (texto.startsWith("\"") && texto.endsWith("\""))
    || (texto.startsWith("'") && texto.endsWith("'"))
  ) {
    return texto.slice(1, -1);
  }
  return texto;
}

export function dividirLiteralNoNivelRaiz(valor: string, separador: "," | ":"): string[] {
  const partes: string[] = [];
  let atual = "";
  let profundidadeAngular = 0;
  let profundidadeLista = 0;
  let profundidadeMapa = 0;
  let aspas: "\"" | "'" | null = null;

  for (let indice = 0; indice < valor.length; indice += 1) {
    const caractere = valor[indice]!;
    const anterior = indice > 0 ? valor[indice - 1] : "";

    if (aspas) {
      atual += caractere;
      if (caractere === aspas && anterior !== "\\") {
        aspas = null;
      }
      continue;
    }

    if (caractere === "\"" || caractere === "'") {
      aspas = caractere;
      atual += caractere;
      continue;
    }
    if (caractere === "<") {
      profundidadeAngular += 1;
      atual += caractere;
      continue;
    }
    if (caractere === ">") {
      profundidadeAngular = Math.max(0, profundidadeAngular - 1);
      atual += caractere;
      continue;
    }
    if (caractere === "[") {
      profundidadeLista += 1;
      atual += caractere;
      continue;
    }
    if (caractere === "]") {
      profundidadeLista = Math.max(0, profundidadeLista - 1);
      atual += caractere;
      continue;
    }
    if (caractere === "{") {
      profundidadeMapa += 1;
      atual += caractere;
      continue;
    }
    if (caractere === "}") {
      profundidadeMapa = Math.max(0, profundidadeMapa - 1);
      atual += caractere;
      continue;
    }

    if (
      caractere === separador
      && profundidadeAngular === 0
      && profundidadeLista === 0
      && profundidadeMapa === 0
    ) {
      if (atual.trim()) {
        partes.push(atual.trim());
      }
      atual = "";
      continue;
    }

    atual += caractere;
  }

  if (atual.trim()) {
    partes.push(atual.trim());
  }

  return partes;
}

export function resolverTipoItemTeste(tipoDeclarado?: string): string | undefined {
  const tipo = (tipoDeclarado ?? "").trim();
  if (!tipo) {
    return undefined;
  }
  if (tipo.endsWith("[]")) {
    return tipo.slice(0, -2).trim();
  }
  const lista = tipo.match(/^Lista<(.+)>$/);
  if (lista?.[1]) {
    return lista[1].trim();
  }
  return undefined;
}

export function interpretarLiteralTesteJs(valor: string, tipoDeclarado?: string): unknown {
  const bruto = valor.trim();
  if (bruto.startsWith("[") && bruto.endsWith("]")) {
    const interior = bruto.slice(1, -1).trim();
    const tipoItem = resolverTipoItemTeste(tipoDeclarado);
    if (!interior) {
      return [];
    }
    return dividirLiteralNoNivelRaiz(interior, ",").map((item) => interpretarLiteralTesteJs(item, tipoItem));
  }
  if (bruto.startsWith("{") && bruto.endsWith("}")) {
    const interior = bruto.slice(1, -1).trim();
    if (!interior) {
      return {};
    }
    const literal: Record<string, unknown> = {};
    for (const par of dividirLiteralNoNivelRaiz(interior, ",")) {
      const [chaveBruta, ...valorBruto] = dividirLiteralNoNivelRaiz(par, ":");
      if (!chaveBruta || valorBruto.length === 0) {
        continue;
      }
      literal[removerAspasExternas(chaveBruta)] = interpretarLiteralTesteJs(valorBruto.join(":"));
    }
    return literal;
  }

  const texto = removerAspasExternas(bruto);
  if (["Texto", "Id", "Email", "Url"].includes(tipoDeclarado ?? "")) {
    return texto;
  }
  if (["Numero", "Inteiro", "Decimal"].includes(tipoDeclarado ?? "") && /^-?\d+(?:\.\d+)?$/.test(texto)) {
    return Number(texto);
  }
  if ((tipoDeclarado ?? "") === "Booleano") {
    if (texto === "verdadeiro") {
      return true;
    }
    if (texto === "falso") {
      return false;
    }
  }
  if (/^-?\d+(?:\.\d+)?$/.test(texto)) {
    return Number(texto);
  }
  if (texto === "verdadeiro") {
    return true;
  }
  if (texto === "falso") {
    return false;
  }
  if (texto === "nulo") {
    return null;
  }
  return texto;
}

function renderizarLiteralTesteJs(valor: string, tipo?: string): string {
  const literal = interpretarLiteralTesteJs(valor, tipo);
  const json = JSON.stringify(literal);
  return literal !== null && typeof literal === "object"
    ? `JSON.parse(${JSON.stringify(json)})`
    : json;
}
