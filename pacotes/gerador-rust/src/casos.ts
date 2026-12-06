// SEMA-GOVERNED: sema.produto.geradores_nativos
// Descrição: converte casos Sema em testes Rust com asserções sobre a execução da task.

import type { IrCampo, IrCasoTeste, IrModulo, IrTask } from "@sema/nucleo";
import {
  comentarioRust, inicializadoresRust, literalAninhado, literalRust, textoRust, tipoCampo,
  type Tipo, type TiposRust, type ValorLiteral,
} from "./tipos.js";

function linhasRust(linhas: string[]): string {
  return linhas.map((linha) => "    " + linha).join("\n");
}

function extrairTexto(valor: ValorLiteral | undefined): string | undefined {
  return valor?.forma === "texto" || valor?.forma === "atomo" ? valor.valor : undefined;
}

function assercoes(
  esperado: ValorLiteral, tipo: Tipo, acesso: string, nome: string, tipos: TiposRust, origem?: string,
): string[] | undefined {
  if (esperado.forma === "objeto" && tipo.classe === "opcao") {
    return assercoes(esperado, tipo.item, acesso + ".as_ref().expect(" + textoRust("Saída ausente: " + nome) + ")",
      nome, tipos, origem);
  }
  if (esperado.forma === "objeto" && tipo.classe === "nomeado") {
    const modelo = tipos.modelos.get(tipo.original);
    if (modelo) return assercoesCampos(esperado.valor, modelo.campos, acesso, nome + ".", tipos, modelo.nome);
  }
  const literal = literalRust(esperado, tipo, tipos, origem);
  if (literal === undefined) return undefined;
  return ["assert_eq!(" + acesso + ", " + literal + ", \"{}\", " + textoRust("Saída inesperada: " + nome) + ");"];
}

function assercoesCampos(
  campos: Map<string, ValorLiteral>, declarados: IrCampo[], raiz: string, prefixo: string, tipos: TiposRust, origem?: string,
): string[] | undefined {
  const linhas: string[] = [];
  for (const [nome, valor] of campos) {
    const campo = declarados.find((item) => item.nome === nome);
    if (!campo) return undefined;
    const acesso = raiz + "." + tipos.nomeCampo(declarados, nome);
    const itens = assercoes(valor, tipoCampo(campo), acesso, prefixo + nome, tipos, origem);
    if (!itens) return undefined;
    linhas.push(...itens);
  }
  return linhas;
}

function teste(task: IrTask, caso: IrCasoTeste, tipos: TiposRust): string[] {
  const info = tipos.tarefas.get(task)!;
  const dado = literalAninhado(caso.given);
  const esperado = literalAninhado(caso.expect);
  const erro = caso.error && literalAninhado(caso.error);
  const pendente = (motivo: string) => ["panic!(\"{}\", " + textoRust("SEMA-UNENFORCED: " + motivo) + ");"];
  if (
    dado?.forma !== "objeto" || esperado?.forma !== "objeto" || (caso.error && erro?.forma !== "objeto")
    || caso.given.linhas.length || caso.expect.linhas.length || caso.error?.linhas.length
    || (caso.when && (caso.when.campos.length || caso.when.blocos.length || caso.when.linhas.length))
  ) return pendente("fixture de execução requer adaptação para Rust.");
  const iniciais = inicializadoresRust(dado.valor, task.input, tipos);
  if (!iniciais) return pendente("given não pode construir a entrada Rust contratada.");

  const linhas = [
    "let entrada = " + info.entrada + " { " + iniciais.join(", ") + " };",
    "let resultado = executar_" + info.nome + "(&entrada);",
  ];
  const status = task.output.some((item) => item.nome === "sucesso") ? undefined : esperado.valor.get("sucesso");
  if (status) esperado.valor.delete("sucesso");
  const sucesso = extrairTexto(status);
  const falha = sucesso === "falso" || sucesso === "false";
  if (status && (!sucesso || !["verdadeiro", "true", "falso", "false"].includes(sucesso))) {
    return pendente("expect.sucesso requer um booleano.");
  }

  if (erro?.forma === "objeto") {
    const esperadoCodigo = extrairTexto(erro.valor.get("tipo") ?? erro.valor.get("codigo"));
    const esperadoMensagem = extrairTexto(erro.valor.get("mensagem"));
    if (!esperadoCodigo || esperado.valor.size || (status && !falha)
      || Array.from(erro.valor.keys()).some((chave) => !["tipo", "codigo", "mensagem"].includes(chave))) {
      return pendente("o formato de erro do caso requer adaptação para Rust.");
    }
    linhas.push("let erro = resultado.expect_err(\"o caso esperava falha de domínio\");");
    linhas.push("match erro {");
    linhas.push("    SemaErro::Dominio { codigo, mensagem: " + (esperadoMensagem === undefined ? "_" : "mensagem") + " } => {");
    linhas.push("        assert_eq!(codigo, " + textoRust(esperadoCodigo) + ");");
    if (esperadoMensagem !== undefined) linhas.push("        assert_eq!(mensagem, " + textoRust(esperadoMensagem) + ");");
    linhas.push("    }", "    outro => panic!(\"o caso esperava erro de domínio, recebeu {:?}\", outro),", "}");
    return linhas;
  }
  if (falha) {
    if (esperado.valor.size) return pendente("o caso espera saídas junto de uma falha sem saída estruturada.");
    linhas.push("assert!(matches!(resultado, Err(SemaErro::Validacao(_) | SemaErro::Dominio { .. })), \"o caso esperava falha, recebeu {:?}\", resultado);");
    return linhas;
  }

  const verificacoes = assercoesCampos(esperado.valor, task.output, "saida", "", tipos);
  if (!verificacoes) return pendente("expect contém valor ou campo incompatível com a saída Rust.");
  linhas.push((verificacoes.length ? "let saida = " : "") + "resultado.expect(\"o caso esperava sucesso\");");
  return [...linhas, ...verificacoes];
}

export function gerarCasosRust(modulo: IrModulo, tipos: TiposRust, crate: string): string {
  const casos = modulo.tasks.flatMap((task) => task.tests.map((caso, indice) => {
    const nome = tipos.tarefas.get(task)!.nome;
    return [
      "// SEMA-TEST: " + comentarioRust(task.nome) + " :: " + comentarioRust(caso.nome),
      "#[test]",
      "fn caso_" + nome + "_" + (indice + 1) + "() {",
      linhasRust(teste(task, caso, tipos)),
      "}",
    ].join("\n");
  }));
  if (!casos.length) casos.push([
    "// SEMA-TEST: smoke :: módulo sem casos declarados",
    "#[test]",
    "fn modulo_governado_disponivel() {",
    "    assert_eq!(SEMA_MODULO, " + textoRust(modulo.nome) + ");",
    "}",
  ].join("\n"));
  // Quando todos os casos exigem adaptação, o import ainda é válido em um scaffold.
  return "#[allow(unused_imports)]\nuse " + crate + "::*;\n\n" + casos.join("\n\n") + "\n";
}
