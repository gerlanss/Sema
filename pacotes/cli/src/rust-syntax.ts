// SEMA-GOVERNED: sema.produto.rust.analise_estatica
// Descrição: reconhece tokens e assinaturas de Rust sem executar o compilador.

export interface TokenRust {
  texto: string;
  literal?: string;
}

export interface ParametroRust {
  nome: string;
  tipoTexto?: string;
  obrigatorio: boolean;
}

export interface FuncaoRust {
  simbolo: string;
  escopo: string[];
  retorno?: string;
  parametros: ParametroRust[];
  corpo: [number, number];
}

const LEXEMA = /(?:(?<raw>(?:br|cr|r)(?<hash>#{0,255})")|(?<string>(?:b|c)?"(?:\\[\s\S]|[^"\\])*")|(?:b)?'(?:\\u\{[\da-fA-F_]+\}|\\x[\da-fA-F]{2}|\\.|[^'\\\r\n])'|(?:r#)?[\p{ID_Start}_][\p{ID_Continue}]*|'[\p{ID_Start}_][\p{ID_Continue}]*|::|->|=>|\S)/uy;
const IDENTIFICADOR = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;
const ABERTURAS = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const FECHAMENTOS = new Set(ABERTURAS.values());

export function identificadorRust(texto: string | undefined): texto is string {
  return texto !== undefined && IDENTIFICADOR.test(texto);
}

function lerString(literal: string): string | undefined {
  try {
    return JSON.parse(literal) as string;
  } catch {
    return undefined;
  }
}

export function tokenizarRust(codigo: string): TokenRust[] {
  const tokens: TokenRust[] = [];
  let cursor = 0;
  while (cursor < codigo.length) {
    const caractere = codigo[cursor]!;
    if (/\s/.test(caractere)) {
      cursor++;
      continue;
    }
    if (codigo.startsWith("//", cursor)) {
      const fim = codigo.indexOf("\n", cursor + 2);
      cursor = fim === -1 ? codigo.length : fim + 1;
      continue;
    }
    if (codigo.startsWith("/*", cursor)) {
      cursor += 2;
      let profundidade = 1;
      while (cursor < codigo.length && profundidade > 0) {
        if (codigo.startsWith("/*", cursor)) {
          profundidade++;
          cursor += 2;
        } else if (codigo.startsWith("*/", cursor)) {
          profundidade--;
          cursor += 2;
        } else {
          cursor++;
        }
      }
      continue;
    }
    LEXEMA.lastIndex = cursor;
    const match = LEXEMA.exec(codigo);
    if (!match) {
      cursor++;
      continue;
    }
    cursor = LEXEMA.lastIndex;
    if (match.groups?.raw) {
      const fechamento = '"' + match.groups.hash;
      const fim = codigo.indexOf(fechamento, cursor);
      if (fim === -1) break;
      tokens.push({
        texto: codigo.slice(match.index, fim + fechamento.length),
        literal: caractere === "r" ? codigo.slice(cursor, fim) : undefined,
      });
      cursor = fim + fechamento.length;
      continue;
    }
    if (caractere === '"' && !match.groups?.string) break;
    tokens.push({
      texto: match[0].replace(/^r#/, ""),
      literal: caractere === '"' ? lerString(match[0]) : undefined,
    });
  }
  return tokens;
}

export function delimitadoresRust(tokens: TokenRust[]): Map<number, number> {
  const abertos: Array<{ indice: number; fechamento: string }> = [];
  const pares = new Map<number, number>();
  for (const [indice, token] of tokens.entries()) {
    const fechamento = ABERTURAS.get(token.texto);
    if (fechamento) {
      abertos.push({ indice, fechamento });
    } else if (FECHAMENTOS.has(token.texto)) {
      const aberto = abertos.pop();
      if (aberto?.fechamento === token.texto) pares.set(aberto.indice, indice);
    }
  }
  return pares;
}

export function depoisDosGenericosRust(tokens: TokenRust[], pares: Map<number, number>, inicio: number, fim: number): number {
  let profundidade = 0;
  for (let i = inicio; i < fim; i++) {
    const token = tokens[i]?.texto;
    if (token === "<") profundidade++;
    if (token === ">" && --profundidade === 0) return i + 1;
    i = pares.get(i) ?? i;
  }
  return inicio;
}

export function separarRust(
  tokens: TokenRust[], pares: Map<number, number>, inicio: number, fim: number, tipos = false,
): Array<[number, number]> {
  const faixas: Array<[number, number]> = [];
  let anterior = inicio;
  for (let i = inicio; i < fim; i++) {
    if (tokens[i]?.texto === ",") {
      faixas.push([anterior, i]);
      anterior = i + 1;
    } else if (tipos && tokens[i]?.texto === "<") {
      i = Math.max(i, depoisDosGenericosRust(tokens, pares, i, fim) - 1);
    } else {
      i = pares.get(i) ?? i;
    }
  }
  if (anterior < fim) faixas.push([anterior, fim]);
  return faixas;
}

function textoTipo(tokens: TokenRust[], inicio: number, fim: number): string {
  return tokens.slice(inicio, fim).map((token) => token.texto).join(" ")
    .replace(/\s*::\s*/g, "::")
    .replace(/\s+([<>()\[\],])/g, "$1")
    .replace(/([<(\[&])\s+/g, "$1");
}

function lerParametroRust(tokens: TokenRust[], pares: Map<number, number>, inicio: number, fim: number): ParametroRust | undefined {
  let doisPontos = inicio;
  while (doisPontos < fim && tokens[doisPontos]?.texto !== ":") {
    doisPontos = (pares.get(doisPontos) ?? doisPontos) + 1;
  }
  if (doisPontos === fim) return undefined;
  const fechamento = doisPontos - 1;
  let abertura = inicio;
  while (abertura < fechamento && pares.get(abertura) !== fechamento) abertura++;
  const padrao = abertura > inicio && abertura < fechamento
    ? tokens.slice(abertura + 1, fechamento)
    : tokens.slice(inicio, doisPontos);
  const partes = padrao.map(({ texto }) => texto).filter((texto) => texto !== "ref" && texto !== "mut");
  const nome = partes.length === 1 && identificadorRust(partes[0]) ? partes[0] : undefined;
  if (!nome || nome === "self" || nome === "_") return undefined;
  const tipoTexto = textoTipo(tokens, doisPontos + 1, fim);
  return { nome, tipoTexto, obrigatorio: !/^(?:.*::)?Option</.test(tipoTexto) };
}

function fimCabecalho(tokens: TokenRust[], pares: Map<number, number>, inicio: number, fim: number): number {
  for (let i = inicio; i < fim; i++) {
    const texto = tokens[i]?.texto;
    if (texto === "{" || texto === ";") return i;
    if (texto === "<") {
      i = Math.max(i, depoisDosGenericosRust(tokens, pares, i, fim) - 1);
    } else {
      i = pares.get(i) ?? i;
    }
  }
  return fim;
}

function nomeTipoImpl(tokens: TokenRust[], pares: Map<number, number>, inicio: number, fim: number): string | undefined {
  let nome: string | undefined;
  for (let i = inicio; i < fim; i++) {
    const texto = tokens[i]?.texto;
    if (texto === "where") break;
    if (texto === "<") {
      i = Math.max(i, depoisDosGenericosRust(tokens, pares, i, fim) - 1);
    } else if (identificadorRust(texto) && texto !== "for") {
      nome = texto;
    }
  }
  return nome;
}

export function descobrirFuncoesRust(tokens: TokenRust[], pares: Map<number, number>): FuncaoRust[] {
  const funcoes: FuncaoRust[] = [];
  const visitar = (inicio: number, fim: number, escopo: string[]) => {
    if (escopo.length > 64) return;
    for (let i = inicio; i < fim; i++) {
      const token = tokens[i]?.texto;
      if (token === "mod" || token === "impl" || token === "trait") {
        const abertura = fimCabecalho(tokens, pares, i + 1, fim);
        const fechamento = pares.get(abertura);
        if (fechamento === undefined) {
          i = abertura;
          continue;
        }
        const nome = token === "mod" ? tokens[i + 1]?.texto : nomeTipoImpl(tokens, pares, i + 1, abertura);
        if (token !== "trait" && nome) visitar(abertura + 1, fechamento, [...escopo, nome]);
        i = fechamento;
        continue;
      }
      const nome = tokens[i + 1]?.texto;
      if (token !== "fn" || !identificadorRust(nome)) {
        i = pares.get(i) ?? i;
        continue;
      }
      let argsInicio = i + 2;
      if (tokens[argsInicio]?.texto === "<") argsInicio = depoisDosGenericosRust(tokens, pares, argsInicio, fim);
      const argsFim = tokens[argsInicio]?.texto === "(" ? pares.get(argsInicio) : undefined;
      if (argsFim === undefined) continue;
      const abertura = fimCabecalho(tokens, pares, argsFim + 1, fim);
      const fechamento = pares.get(abertura);
      if (fechamento === undefined) {
        i = abertura;
        continue;
      }
      let retorno: string | undefined;
      if (tokens[argsFim + 1]?.texto === "->") {
        let retornoFim = argsFim + 2;
        for (; retornoFim < abertura && tokens[retornoFim]?.texto !== "where"; retornoFim++) {
          if (tokens[retornoFim]?.texto === "<") {
            retornoFim = Math.max(retornoFim, depoisDosGenericosRust(tokens, pares, retornoFim, abertura) - 1);
          } else {
            retornoFim = pares.get(retornoFim) ?? retornoFim;
          }
        }
        retorno = textoTipo(tokens, argsFim + 2, retornoFim);
      }
      const parametros = separarRust(tokens, pares, argsInicio + 1, argsFim, true)
        .flatMap(([a, b]) => lerParametroRust(tokens, pares, a, b) ?? []);
      funcoes.push({ simbolo: [...escopo, nome].join("."), escopo, retorno, parametros, corpo: [abertura + 1, fechamento] });
      i = fechamento;
    }
  };
  visitar(0, tokens.length, []);
  return funcoes;
}
