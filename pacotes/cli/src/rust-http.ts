// SEMA-GOVERNED: sema.produto.rust.analise_estatica
// Descrição: extrai funções e compõe rotas literais do Axum na mesma fonte Rust.

import {
  delimitadoresRust,
  depoisDosGenericosRust,
  descobrirFuncoesRust,
  identificadorRust,
  separarRust,
  tokenizarRust,
  type FuncaoRust,
  type ParametroRust,
  type TokenRust,
} from "./rust-syntax.js";

export interface ParametroRotaRust {
  nome: string;
  tipoSema: "Texto" | "Inteiro" | "Decimal" | "Id";
}

export interface SimboloRustExtraido {
  simbolo: string;
  retorno?: string;
  parametros: ParametroRust[];
}

export interface RotaRustExtraida {
  origem: "rust";
  metodo: string;
  caminho: string;
  simbolo: string;
  parametros: ParametroRotaRust[];
  retorno?: string;
}

type Rotas = RotaRustExtraida[];
type Faixa = [number, number];
const METODOS_HTTP = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"]);
const LIMITE_COMPOSICAO = 64;

export function normalizarCaminhoRust(caminho: string): string {
  return caminho
    .replace(/\/:([A-Za-z_]\w*)(?=\/|$)/g, "/{$1}")
    .replace(/\/\*([A-Za-z_]\w*)(?=\/|$)/g, "/{*$1}");
}

function caminhoAninhado(prefixo: string, caminho: string): string {
  return caminho === "/" ? prefixo : prefixo.replace(/\/$/, "") + caminho;
}

function tipoSemaRust(tipo?: string): ParametroRotaRust["tipoSema"] {
  if (!tipo) return "Texto";
  if (/^(?:[iu](?:8|16|32|64|128|size))$/.test(tipo)) return "Inteiro";
  if (/^f(?:32|64)$/.test(tipo)) return "Decimal";
  if (/(?:^|::)Uuid$/.test(tipo)) return "Id";
  return "Texto";
}

export function mapearTipoRustParaSema(tipo?: string): string {
  const limpo = tipo?.trim().replace(/^&\s*(?:'[\p{ID_Continue}]+\s+)?(?:mut\s+)?/u, "");
  if (!limpo || limpo === "()") return "Vazio";
  if (/^(?:[iu](?:8|16|32|64|128|size))$/.test(limpo)) return "Inteiro";
  if (/^f(?:32|64)$/.test(limpo)) return "Decimal";
  if (/^(?:.*::)?(?:str|String|char)$/.test(limpo)) return "Texto";
  if (limpo === "bool") return "Booleano";
  if (/(?:^|::)Uuid$/.test(limpo)) return "Id";
  const wrapper = limpo.match(/^(?:[\w:]+::)?(?:Option|Result|Box|Json|Path)<(.+)>$/)?.[1];
  if (wrapper) {
    const tokens = tokenizarRust(wrapper);
    const primeira = separarRust(tokens, delimitadoresRust(tokens), 0, tokens.length, true)[0];
    if (primeira) {
      const [inicio, fim] = primeira;
      const tipoInterno = tokens.slice(inicio, fim).map(({ texto }) => texto).join(" ")
        .replace(/\s*::\s*/g, "::").replace(/\s+([<>)])/g, "$1").replace(/[<(]\s+/g, (match) => match[0]!);
      return mapearTipoRustParaSema(tipoInterno);
    }
  }
  return "Json";
}

export function tiparParametrosRotaRust(caminho: string, assinatura?: SimboloRustExtraido): ParametroRotaRust[] {
  const nomes = [...caminho.matchAll(/\{\*?([^}]+)\}/g)].map((match) => match[1]!);
  if (!nomes.length) return [];
  const parametros = assinatura?.parametros ?? [];
  const path = parametros
    .map((parametro) => parametro.tipoTexto?.match(/^(?:[\w:]+::)?Path<(.+)>$/)?.[1])
    .find((tipo) => tipo !== undefined);
  let tiposPath: string[] = [];
  if (path?.startsWith("(") && path.endsWith(")")) {
    const tokens = tokenizarRust(path);
    tiposPath = separarRust(tokens, delimitadoresRust(tokens), 1, tokens.length - 1, true)
      .map(([a, b]) => tokens.slice(a, b).map((token) => token.texto).join(""));
  } else if (path && nomes.length === 1) {
    tiposPath = [path];
  }
  const tiposPorNome = new Map(parametros.map((parametro) => [parametro.nome, parametro.tipoTexto]));
  return nomes.map((nome, i) => ({
    nome,
    tipoSema: tipoSemaRust(tiposPath.length === nomes.length ? tiposPath[i] : tiposPorNome.get(nome)),
  }));
}

function resolverNomeRust(partes: string[], escopo: string[], funcoes: Map<string, FuncaoRust>): string {
  const primeiro = partes[0];
  if (primeiro === "crate") {
    const candidato = partes.slice(1).join(".");
    return funcoes.has(candidato) ? candidato : partes.join(".");
  }
  if (primeiro === "self") {
    const candidato = [...escopo, ...partes.slice(1)].join(".");
    return funcoes.has(candidato) ? candidato : partes.join(".");
  }
  if (primeiro === "super") {
    const segmentos = [...escopo];
    let i = 0;
    while (partes[i] === "super") {
      segmentos.pop();
      i++;
    }
    const candidato = [...segmentos, ...partes.slice(i)].join(".");
    return funcoes.has(candidato) ? candidato : partes.join(".");
  }
  for (let n = escopo.length; n > 0; n--) {
    const candidato = [...escopo.slice(0, n), ...partes].join(".");
    if (funcoes.has(candidato)) return candidato;
  }
  return partes.join(".");
}

function descobrirRotasRust(tokens: TokenRust[], pares: Map<number, number>, definicoes: FuncaoRust[]): Rotas {
  const funcoes = new Map(definicoes.map((funcao) => [funcao.simbolo, funcao]));
  const raizes = new Set<Rotas>();
  const retornos = new Map<string, Rotas | undefined>();
  const visitando = new Set<string>();

  function lerCaminho(inicio: number, fim: number): { partes: string[]; depois: number } {
    let i = inicio;
    const partes: string[] = [];
    if (tokens[i]?.texto === "::") i++;
    while (i < fim && identificadorRust(tokens[i]?.texto)) {
      partes.push(tokens[i]!.texto);
      i++;
      if (tokens[i]?.texto !== "::") break;
      i++;
      if (tokens[i]?.texto === "<") {
        i = depoisDosGenericosRust(tokens, pares, i, fim);
        if (tokens[i]?.texto !== "::") break;
        i++;
      }
    }
    return { partes, depois: i };
  }

  function argumentos(inicio: number, fim: number): { faixas: Faixa[]; depois: number } | undefined {
    const fechado = tokens[inicio]?.texto === "(" ? pares.get(inicio) : undefined;
    if (fechado === undefined || fechado >= fim) return undefined;
    return { faixas: separarRust(tokens, pares, inicio + 1, fechado, true), depois: fechado + 1 };
  }

  function literal(faixa: Faixa | undefined): string | undefined {
    if (!faixa || faixa[1] !== faixa[0] + 1) return undefined;
    const valor = tokens[faixa[0]]?.literal;
    return valor?.startsWith("/") ? normalizarCaminhoRust(valor) : undefined;
  }

  function extrairMetodos(faixa: Faixa, caminho: string, escopo: string[]): Rotas {
    const [inicio, fim] = faixa;
    let indice = inicio;
    const rotas: Rotas = [];
    do {
      const { partes, depois } = lerCaminho(indice, fim);
      const metodo = partes.at(-1);
      const chamada = argumentos(depois, fim);
      if (!chamada) break;
      const handler = chamada.faixas[0];
      if (metodo && METODOS_HTTP.has(metodo) && handler) {
        const simbolo = lerCaminho(...handler);
        if (simbolo.partes.length && simbolo.depois === handler[1]) {
          const nome = resolverNomeRust(simbolo.partes, escopo, funcoes);
          rotas.push({
            origem: "rust",
            metodo: metodo.toUpperCase(),
            caminho,
            simbolo: nome,
            parametros: tiparParametrosRotaRust(caminho, funcoes.get(nome)),
          });
        }
      }
      indice = chamada.depois;
    } while (tokens[indice++]?.texto === ".");
    return rotas;
  }

  function analisarExpressao(
    inicio: number, fim: number, escopo: string[], locais: Map<string, Rotas>, nivel: number,
  ): { grupo?: Rotas; depois: number } {
    if (nivel >= LIMITE_COMPOSICAO) return { depois: inicio };
    const { partes, depois } = lerCaminho(inicio, fim);
    let i = depois;
    let base: Rotas | undefined;
    if (partes.length) {
      const chamada = argumentos(i, fim);
      if (chamada) {
        const nome = resolverNomeRust(partes, escopo, funcoes);
        base = resolverFuncao(nome, nivel + 1);
        i = chamada.depois;
      } else if (partes.length === 1) {
        base = locais.get(partes[0]!);
      }
    }

    let rotas: Rotas | undefined;
    while (i < fim && tokens[i]?.texto === ".") {
      const metodo = tokens[i + 1]?.texto;
      if (!identificadorRust(metodo)) break;
      let abertura = i + 2;
      if (tokens[abertura]?.texto === "::" && tokens[abertura + 1]?.texto === "<") {
        abertura = depoisDosGenericosRust(tokens, pares, abertura + 1, fim);
      }
      const chamada = argumentos(abertura, fim);
      if (!chamada) break;
      const [primeiro, segundo] = chamada.faixas;
      if (metodo === "route") {
        const caminho = literal(primeiro);
        if (caminho && segundo) {
          const novas = extrairMetodos(segundo, caminho, escopo);
          if (novas.length) (rotas ??= [...(base ?? [])]).push(...novas);
        }
      } else if (metodo === "nest" || metodo === "merge") {
        const filho = metodo === "nest" ? segundo : primeiro;
        const prefixo = metodo === "nest" ? literal(primeiro) : "";
        const aninhadas = filho ? analisarExpressao(...filho, escopo, locais, nivel + 1).grupo : undefined;
        if (aninhadas) {
          raizes.delete(aninhadas);
          if (prefixo !== undefined) {
            const destino = rotas ??= [...(base ?? [])];
            for (const rota of aninhadas) {
              const caminho = prefixo ? caminhoAninhado(prefixo, rota.caminho) : rota.caminho;
              destino.push({
                ...rota,
                caminho,
                parametros: tiparParametrosRotaRust(caminho, funcoes.get(rota.simbolo)),
              });
            }
          }
        }
      }
      i = chamada.depois;
    }
    if (rotas) {
      if (base) raizes.delete(base);
      raizes.add(rotas);
    }
    return { grupo: rotas ?? base, depois: i };
  }

  function resolverFuncao(nome: string, nivel: number): Rotas | undefined {
    const funcao = funcoes.get(nome);
    if (!funcao || nivel >= LIMITE_COMPOSICAO || visitando.has(nome)) return undefined;
    if (retornos.has(nome)) return retornos.get(nome);
    visitando.add(nome);
    const grupo = analisarCorpo(...funcao.corpo, funcao.escopo, nivel);
    visitando.delete(nome);
    retornos.set(nome, grupo);
    return grupo;
  }

  function analisarCorpo(
    inicio: number, fim: number, escopo: string[], nivel: number, locais = new Map<string, Rotas>(),
  ): Rotas | undefined {
    let retorno: Rotas | undefined;
    for (let i = inicio; i < fim; i++) {
      const atual = tokens[i]?.texto;
      if (atual === "let") {
        const nomeInicio = tokens[i + 1]?.texto === "mut" ? i + 2 : i + 1;
        const nome = tokens[nomeInicio]?.texto;
        if (identificadorRust(nome)) {
          let igual = nomeInicio + 1;
          if (tokens[igual]?.texto === ":") {
            igual++;
            while (igual < fim && !["=", ";"].includes(tokens[igual]!.texto)) igual++;
          }
          if (tokens[igual]?.texto === "=") {
            const expressao = analisarExpressao(igual + 1, fim, escopo, locais, nivel);
            if (expressao.grupo) locais.set(nome, expressao.grupo);
            else locais.delete(nome);
            i = Math.max(i, expressao.depois - 1);
            continue;
          }
        }
      }
      if (identificadorRust(atual) && tokens[i + 1]?.texto === "=" && locais.has(atual)) {
        const expressao = analisarExpressao(i + 2, fim, escopo, locais, nivel);
        if (expressao.grupo) locais.set(atual, expressao.grupo);
        else locais.delete(atual);
        i = Math.max(i, expressao.depois - 1);
        continue;
      }
      if (atual === "macro_rules" && tokens[i + 1]?.texto === "!") {
        i = pares.get(i + 3) ?? i;
        continue;
      }
      if (atual === "!" || atual === "#") {
        const final = pares.get(i + 1);
        if (final !== undefined) {
          i = final;
          continue;
        }
      }
      if (atual === "{" && nivel < LIMITE_COMPOSICAO) {
        const fechado = pares.get(i);
        if (fechado !== undefined) {
          const aninhado = analisarCorpo(i + 1, fechado, escopo, nivel + 1, new Map(locais));
          if (fechado + 1 === fim) retorno = aninhado;
          i = fechado;
          continue;
        }
      }
      if (!(identificadorRust(atual) || atual === "." || atual === "::")) continue;
      const inicioExpressao = atual === "return" ? i + 1 : i;
      const expressao = analisarExpressao(inicioExpressao, fim, escopo, locais, nivel);
      if (expressao.depois === fim || (atual === "return" && tokens[expressao.depois]?.texto === ";")) {
        retorno = expressao.grupo;
      }
      // Inspeciona os argumentos de chamadas comuns, por exemplo axum::serve(listener, Router::new()...).
      if (expressao.grupo || atual === ".") i = Math.max(i, expressao.depois - 1);
    }
    return retorno;
  }

  for (const funcao of definicoes) resolverFuncao(funcao.simbolo, 0);
  if (definicoes.length === 0) analisarCorpo(0, tokens.length, [], 0);
  const unicas = new Map<string, RotaRustExtraida>();
  for (const grupo of raizes) {
    for (const rota of grupo) unicas.set([rota.metodo, rota.caminho, rota.simbolo].join(" "), rota);
  }
  return [...unicas.values()];
}

export function analisarCodigoRust(codigo: string): { simbolos: SimboloRustExtraido[]; rotas: RotaRustExtraida[] } {
  const tokens = tokenizarRust(codigo);
  const pares = delimitadoresRust(tokens);
  const funcoes = descobrirFuncoesRust(tokens, pares);
  const simbolos = new Map(funcoes.map(({ simbolo, retorno, parametros }) => [simbolo, { simbolo, retorno, parametros }]));
  return { simbolos: [...simbolos.values()], rotas: descobrirRotasRust(tokens, pares, funcoes) };
}

export function extrairSimbolosRust(codigo: string): SimboloRustExtraido[] {
  const tokens = tokenizarRust(codigo);
  const funcoes = descobrirFuncoesRust(tokens, delimitadoresRust(tokens));
  return funcoes.map(({ simbolo, retorno, parametros }) => ({ simbolo, retorno, parametros }));
}

export function extrairRotasRust(codigo: string): RotaRustExtraida[] {
  return analisarCodigoRust(codigo).rotas;
}
