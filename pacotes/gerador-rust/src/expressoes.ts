// SEMA-GOVERNED: sema.produto.geradores_nativos
// Descrição: traduz somente regras e garantias Sema que podem ser verificadas sobre valores Rust.

import type { ExpressaoSemantica, IrCampo, IrTask } from "@sema/nucleo";
import {
  comentarioRust, ehNulo, lerLiteral, literalRust, textoRust, tipoCampo,
  type Tipo, type TiposRust,
} from "./tipos.js";

type Escopo = { variavel: "entrada" | "saida"; campos: IrCampo[] };
type Referencia = { codigo: string; tipo: Tipo; campo: IrCampo; origem?: string };

function resolverReferencia(nome: string, escopos: Escopo[], tipos: TiposRust): Referencia | undefined {
  const partes = nome.split(".");
  const prefixo = partes[0]!;
  const explicito = partes.length > 1
    ? escopos.find(({ variavel }) => [variavel, variavel === "entrada" ? "input" : "output"].includes(prefixo))
    : undefined;
  if (explicito) partes.shift();
  const escopo = explicito ?? escopos.find(({ campos }) => campos.some((campo) => campo.nome === partes[0]));
  if (!escopo) return undefined;

  let campos = escopo.campos;
  let codigo = "";
  let origem: string | undefined;
  let ultima: Referencia | undefined;
  for (const [indice, parte] of partes.entries()) {
    const campo = campos.find((item) => item.nome === parte);
    if (!campo) return undefined;
    const declarado = tipoCampo(campo);
    const opcional = declarado.classe === "opcao";
    const tipo = opcional ? declarado.item : declarado;
    const acesso = (indice === 0 ? escopo.variavel : "valor") + "." + tipos.nomeCampo(campos, parte);
    const box = tipo.classe === "nomeado" && tipos.precisaBox(tipo, origem);
    const extrair = opcional ? acesso + (box ? ".as_deref()" : ".as_ref()") : "Some(&" + (box ? "*" : "") + acesso + ")";
    codigo = indice === 0 ? extrair : codigo + ".and_then(|valor| " + extrair + ")";
    ultima = { codigo, tipo, campo, origem };
    if (indice < partes.length - 1) {
      if (tipo.classe !== "nomeado") return undefined;
      const modelo = tipos.modelos.get(tipo.original);
      if (!modelo) return undefined;
      campos = modelo.campos;
      origem = modelo.nome;
    }
  }
  return ultima;
}

function literalReferencia(valor: string, alvo: Referencia, tipos: TiposRust): string | undefined {
  const literal = lerLiteral(valor);
  if (!literal) return undefined;
  // O acesso já removeu Box e Option antes de comparar.
  return literalRust(literal, alvo.tipo, tipos, alvo.tipo.classe === "uniao" ? alvo.origem : undefined);
}

function comValor(alvo: Referencia, expressao: string): string {
  return alvo.codigo + ".map_or(false, |valor| " + expressao + ")";
}

function preenchido(alvo: Referencia): string | undefined {
  switch (alvo.tipo.classe) {
    case "texto": return comValor(alvo, "!valor.trim().is_empty()");
    case "lista":
    case "mapa": return comValor(alvo, "!valor.is_empty()");
    case "json": return comValor(alvo, "!matches!(valor, SemaJson::Nulo)");
    case "vazio": return undefined;
    default: return alvo.codigo + ".is_some()";
  }
}

function pertencimento(alvo: Referencia, valores: string[], tipos: TiposRust): string | undefined {
  const literais = valores.map((valor) => literalReferencia(valor, alvo, tipos));
  if (!literais.length || literais.some((item) => item === undefined)) return undefined;
  return comValor(alvo, literais.map((item) => "valor == &(" + item + ")").join(" || "));
}

function predicado(
  expressao: Extract<ExpressaoSemantica, { tipo: "predicado" }>, alvo: Referencia, tipos: TiposRust,
): string | undefined {
  const pred = expressao.predicadoCanonico ?? expressao.predicado;
  const classe = alvo.tipo.classe;
  if (pred === "preenchido" || pred === "nao_vazio" || (pred === "valido" && alvo.campo.tipoBase === "Id")) {
    return preenchido(alvo);
  }
  if (pred === "em" || pred === "um_de") {
    const opcoes = lerLiteral(expressao.argumentos ?? "");
    if (opcoes?.forma !== "lista") return undefined;
    const textos = opcoes.valor.map((item) => item.forma === "texto" ? JSON.stringify(item.valor) : item.forma === "atomo" ? item.valor : undefined);
    return textos.every((item) => item !== undefined) ? pertencimento(alvo, textos, tipos) : undefined;
  }
  if (pred === "positivo" || pred === "diferente_de_zero") {
    if (classe !== "inteiro" && classe !== "decimal") return undefined;
    const op = pred === "positivo" ? " > " : " != ";
    return comValor(alvo, "*valor" + op + (classe === "inteiro" ? "0" : "0.0"));
  }
  if (pred === "numero_valido" && classe === "decimal") return comValor(alvo, "valor.is_finite()");
  if (pred === "numero_valido" && classe === "inteiro") return alvo.codigo + ".is_some()";
  if (pred === "booleano" && classe === "booleano") return alvo.codigo + ".is_some()";
  if (pred === "verdadeiro" && classe === "booleano") return comValor(alvo, "*valor");
  if (pred === "falso" && classe === "booleano") return comValor(alvo, "!*valor");
  return undefined;
}

function comparacao(
  expressao: Extract<ExpressaoSemantica, { tipo: "comparacao" }>,
  alvo: Referencia, escopos: Escopo[], tipos: TiposRust,
): string | undefined {
  const op = expressao.operador;
  const igualdade = op === "==" || op === "!=";
  if (!igualdade && !["inteiro", "decimal", "texto"].includes(alvo.tipo.classe)
    && !(alvo.tipo.classe === "nomeado" && tipos.enums.has(alvo.tipo.original))) return undefined;
  const literal = lerLiteral(expressao.valor);
  if (literal && ehNulo(literal)) return igualdade ? alvo.codigo + (op === "==" ? ".is_none()" : ".is_some()") : undefined;

  const outra = expressao.valorLiteral === true ? undefined : resolverReferencia(expressao.valor, escopos, tipos);
  if (outra) {
    if (tipos.renderizar(alvo.tipo, alvo.origem) !== tipos.renderizar(outra.tipo, outra.origem)) return undefined;
    // Comparar opções preserva a igualdade de dois valores ausentes.
    if (igualdade) return alvo.codigo + " " + op + " " + outra.codigo;
    return "(" + alvo.codigo + ").zip(" + outra.codigo + ").map_or(false, |(a, b)| a " + op + " b)";
  }
  if (expressao.valorLiteral === false) return undefined;
  const codigo = literalReferencia(expressao.valor, alvo, tipos);
  return codigo === undefined ? undefined : comValor(alvo, "valor " + op + " &(" + codigo + ")");
}

function condicao(expressao: ExpressaoSemantica, escopos: Escopo[], tipos: TiposRust): string | undefined {
  if (expressao.tipo === "composta") {
    const termos = expressao.termos.map((termo) => condicao(termo, escopos, tipos));
    if (!termos.length || termos.some((termo) => termo === undefined)) return undefined;
    return "(" + termos.join(expressao.operadorLogico === "e" ? " && " : " || ") + ")";
  }
  if (expressao.tipo === "negacao") {
    const termo = condicao(expressao.termo, escopos, tipos);
    return termo === undefined ? undefined : "!(" + termo + ")";
  }

  const alvo = resolverReferencia(expressao.alvo, escopos, tipos);
  if (!alvo) return undefined;
  switch (expressao.tipo) {
    case "existe": return alvo.tipo.classe === "json" ? preenchido(alvo) : alvo.codigo + ".is_some()";
    case "predicado": return predicado(expressao, alvo, tipos);
    case "pertencimento": return pertencimento(alvo, expressao.valores, tipos);
    case "comparacao": return comparacao(expressao, alvo, escopos, tipos);
  }
}

export function verificacoes(task: IrTask, tipos: TiposRust, garantia: boolean): { linhas: string[]; pendentes: string[] } {
  const entrada: Escopo = { variavel: "entrada", campos: task.input };
  const escopos: Escopo[] = garantia ? [{ variavel: "saida", campos: task.output }, entrada] : [entrada];
  const estruturadas = garantia ? task.garantiasEstruturadas : task.regrasEstruturadas;
  const originais = garantia ? task.guarantees : task.rules;
  const erro = garantia ? "Garantia" : "Validacao";
  const pendentes: string[] = [];
  const linhas = originais.map((texto) => {
    const estrutura = estruturadas.find((item) => item.textoOriginal === texto);
    const teste = estrutura && condicao(estrutura, escopos, tipos);
    if (teste) return "    if !(" + teste + ") { return Err(SemaErro::" + erro + "(" + textoRust(texto) + ")); }";
    pendentes.push(texto);
    return "    // SEMA-UNENFORCED: requer implementação de domínio: " + comentarioRust(texto);
  });
  if (!garantia) {
    for (const campo of task.input.filter((item) => item.modificadores.includes("required"))) {
      const alvo = resolverReferencia(campo.nome, escopos, tipos)!;
      const teste = preenchido(alvo);
      if (teste) {
        linhas.unshift("    if !(" + teste + ") { return Err(SemaErro::Validacao("
          + textoRust("Campo obrigatório: " + campo.nome) + ")); }");
      }
    }
  }
  return { linhas, pendentes };
}

function igualdades(expressao: ExpressaoSemantica): Extract<ExpressaoSemantica, { tipo: "comparacao" }>[] {
  if (expressao.tipo === "composta" && expressao.operadorLogico === "e") return expressao.termos.flatMap(igualdades);
  return expressao.tipo === "comparacao" && expressao.operador === "==" ? [expressao] : [];
}

export function saidaDeterminada(task: IrTask, tipos: TiposRust): string[] | undefined {
  const garantias = task.garantiasEstruturadas.flatMap(igualdades);
  const campos = task.output.map((campo) => {
    const garantia = garantias.find((item) => [campo.nome, "saida." + campo.nome, "output." + campo.nome].includes(item.alvo));
    if (!garantia) return undefined;
    const tipo = tipoCampo(campo);
    const valor = lerLiteral(garantia.valor);
    let codigo = garantia.valorLiteral !== false && valor ? literalRust(valor, tipo, tipos) : undefined;
    if (codigo === undefined && garantia.valorLiteral !== true) {
      const explicito = /^(?:entrada|input)\./u.test(garantia.valor);
      const nome = garantia.valor.replace(/^(?:entrada|input)\./u, "");
      const entrada = task.input.find((item) => item.nome === nome);
      const ambiguidade = !explicito && task.output.some((item) => item.nome === nome);
      if (entrada && !ambiguidade && tipos.renderizar(tipoCampo(entrada)) === tipos.renderizar(tipo)) {
        codigo = "entrada." + tipos.nomeCampo(task.input, nome) + ".clone()";
      }
    }
    return codigo !== undefined ? "        " + tipos.nomeCampo(task.output, campo.nome) + ": " + codigo + "," : undefined;
  });
  return campos.every((campo) => campo !== undefined) ? campos : undefined;
}
